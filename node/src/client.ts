/**
 * AnkiConnect HTTP client: one typed method per AnkiConnect action, with
 * retry and the auto-launch hook. Port of ankiconnect_client.py.
 *
 * Tests inject `fetch` (see test/helpers.ts) instead of touching the network,
 * the way the Python tests mock `AnkiConnectClient.invoke`.
 */
import { appendFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";

import { ANKI_CONNECT_URL, TIMEOUTS, type TimeoutConfig } from "./config.js";
import { AnkiConnectionError, RuntimeError, ValueError } from "./exceptions.js";
import { pyInt, pyStr } from "./pyfmt.js";
import { pyFloat, pyJsonDumps } from "./pyjson.js";

export const AnkiAction = {
  DECK_NAMES: "deckNames",
  FIND_CARDS: "findCards",
  CARDS_INFO: "cardsInfo",
  ANSWER_CARDS: "answerCards",
  MODEL_NAMES: "modelNames",
  MODEL_FIELD_NAMES: "modelFieldNames",
  ADD_NOTE: "addNote",
  FIND_NOTES: "findNotes",
  NOTES_INFO: "notesInfo",
  STORE_MEDIA_FILE: "storeMediaFile",
  // --- edit / inspect additions ---
  UPDATE_NOTE_FIELDS: "updateNoteFields",
  ADD_TAGS: "addTags",
  REMOVE_TAGS: "removeTags",
  SUSPEND: "suspend",
  UNSUSPEND: "unsuspend",
  ARE_SUSPENDED: "areSuspended",
  CHANGE_DECK: "changeDeck",
  SET_DUE_DATE: "setDueDate",
  FORGET_CARDS: "forgetCards",
  RELEARN_CARDS: "relearnCards",
  GET_REVIEWS_OF_CARDS: "getReviewsOfCards",
  CARD_REVIEWS: "cardReviews",
  // --- feature-parity additions ---
  MULTI: "multi",
  SET_SPECIFIC_VALUE_OF_CARD: "setSpecificValueOfCard",
  DELETE_NOTES: "deleteNotes",
  GET_TAGS: "getTags",
  CREATE_DECK: "createDeck",
  SYNC: "sync",
  GET_NUM_CARDS_REVIEWED_BY_DAY: "getNumCardsReviewedByDay",
  RETRIEVE_MEDIA_FILE: "retrieveMediaFile",
  GUI_CURRENT_CARD: "guiCurrentCard",
  GUI_SELECTED_NOTES: "guiSelectedNotes",
} as const;
export type AnkiAction = (typeof AnkiAction)[keyof typeof AnkiAction];

/** A row from AnkiConnect (cardsInfo, notesInfo...): loosely typed JSON. */
// AnkiConnect rows are untyped JSON, like Python's dicts.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnkiRow = Record<string, any>;

/** Something that can bring a refused AnkiConnect back (see launcher.ts). */
export interface Recoverer {
  recover(baseUrl: string): Promise<boolean>;
}

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;
export type Sleep = (seconds: number) => Promise<void>;

export interface ClientOptions {
  baseUrl?: string;
  /** Asked once per invoke when the connection is refused; omit for plain retries. */
  launcher?: Recoverer | null;
  fetch?: FetchLike;
  sleep?: Sleep;
}

export const realSleep: Sleep = (seconds) =>
  new Promise((resolve) => setTimeout(resolve, seconds * 1000));

/** fetch failure kinds, mirroring httpx's ConnectError / TimeoutException / NetworkError. */
export type FetchFailure = "connect" | "timeout" | "network" | "other";

const CONNECT_CODES = new Set([
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EADDRNOTAVAIL",
]);
const TIMEOUT_CODES = new Set([
  "ETIMEDOUT",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
]);

/**
 * Classify a fetch rejection. Only "connect" (nothing listening, or no such
 * host) may trigger a launch: a timeout means Anki is running but busy.
 */
export function classifyFetchError(error: unknown): FetchFailure {
  if (!(error instanceof Error)) return "other";
  if (error.name === "TimeoutError" || error.name === "AbortError") return "timeout";
  const code = errorCode(error);
  if (code !== undefined && CONNECT_CODES.has(code)) return "connect";
  if (code !== undefined && TIMEOUT_CODES.has(code)) return "timeout";
  if (code !== undefined || error.message === "fetch failed") return "network";
  return "other";
}

function errorCode(error: Error): string | undefined {
  const cause = (error as { cause?: unknown }).cause;
  for (const candidate of [cause, error]) {
    if (candidate && typeof candidate === "object" && "code" in candidate) {
      const code = (candidate as { code: unknown }).code;
      if (typeof code === "string") return code;
    }
  }
  return undefined;
}

/** The useful text of a fetch error: undici hides it in `cause`. */
export function describeError(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const cause = (error as { cause?: unknown }).cause;
  if (cause instanceof Error && cause.message) return cause.message;
  return error.message;
}

/**
 * Read setSpecificValueOfCard's reply: one `true` or `[false, msg]` per key.
 * Every key is checked, so a failure on a later key (factor after ivl) is
 * not lost.
 */
export function cardValueError(result: unknown, error: string | null): string | null {
  if (error !== null && error !== undefined) return error;
  if (result === false) return "invalid request";
  if (!Array.isArray(result)) return null;
  const failures = result
    .filter((r) => r !== true)
    .map((r) => (Array.isArray(r) && r.length > 1 ? pyStr(r[1]) : pyStr(r)));
  return failures.join("; ") || null;
}

/** An httpx-style timeout ("timed out"), classified as a timeout, never a refusal. */
function timedOutError(): Error {
  return Object.assign(new Error("timed out"), { name: "TimeoutError" });
}

/**
 * The URL httpx posts to for `client.post("/")` under `base_url`: the base
 * with a trailing slash, so "http://h:1/anki" posts to "/anki/".
 */
export function postUrl(baseUrl: string): string {
  try {
    const url = new URL(baseUrl);
    if (!url.pathname.endsWith("/")) url.pathname += "/";
    return url.toString();
  } catch {
    return baseUrl;
  }
}

/**
 * The real transport: node:http with httpx's per-phase timeouts, where
 * fetch() only offers one deadline for the whole request. Connect (DNS, TCP
 * and TLS) gets `connect` seconds, sending the body `write`, and the reply
 * `read` seconds of silence (an inactivity timeout, like httpx's per-read
 * one). The whole body is read before it resolves, so a reset or timeout
 * mid-body is a transport error the retry loop sees, as in httpx.
 */
export function nodeHttpFetch(
  timeouts: TimeoutConfig = TIMEOUTS,
  /** Tests only: a DNS lookup that never answers holds the connect phase open. */
  lookup?: http.RequestOptions["lookup"],
): FetchLike {
  return (url, init) =>
    new Promise<Response>((resolve, reject) => {
      const target = new URL(url);
      const body = Buffer.from(typeof init.body === "string" ? init.body : "");
      const headers = {
        ...(init.headers as Record<string, string> | undefined),
        "Content-Length": String(body.length),
      };
      const mod = target.protocol === "https:" ? https : http;
      const req = mod.request(target, {
        method: init.method ?? "POST",
        headers,
        agent: false,
        ...(lookup ? { lookup } : {}),
      });
      const fail = (error: Error) => req.destroy(error);
      req.on("error", reject);
      req.on("socket", (socket) => {
        const connectEvent = target.protocol === "https:" ? "secureConnect" : "connect";
        const timer = setTimeout(() => fail(timedOutError()), timeouts.connect * 1000);
        socket.once(connectEvent, () => clearTimeout(timer));
        socket.once("close", () => clearTimeout(timer));
      });
      const writeTimer = setTimeout(
        () => fail(timedOutError()),
        (timeouts.connect + timeouts.write) * 1000,
      );
      req.on("finish", () => {
        clearTimeout(writeTimer);
        req.setTimeout(timeouts.read * 1000, () => fail(timedOutError()));
      });
      req.on("close", () => clearTimeout(writeTimer));
      req.on("response", (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("error", reject);
        res.on("aborted", () =>
          reject(Object.assign(new Error("socket hang up"), { code: "ECONNRESET" })),
        );
        res.on("end", () => {
          const status = res.statusCode ?? 0;
          const nullBody = status === 204 || status === 205 || status === 304;
          try {
            resolve(
              new Response(nullBody ? null : Buffer.concat(chunks), {
                status,
                statusText: res.statusMessage ?? "",
              }),
            );
          } catch (error) {
            reject(error); // a status Response cannot carry (e.g. 1xx)
          }
        });
      });
      req.end(body);
    });
}

export interface StoreMediaParams {
  filename: string;
  data?: string | null;
  url?: string | null;
  path?: string | null;
}

export class AnkiConnectClient {
  readonly baseUrl: string;
  private readonly launcher: Recoverer | null;
  private readonly fetchImpl: FetchLike;
  private readonly sleep: Sleep;

  constructor(options: ClientOptions = {}) {
    this.baseUrl = options.baseUrl ?? ANKI_CONNECT_URL;
    this.launcher = options.launcher ?? null;
    this.fetchImpl = options.fetch ?? nodeHttpFetch();
    this.sleep = options.sleep ?? realSleep;
  }

  /**
   * Run one AnkiConnect action. Retries connection failures three times
   * (1 s, 2 s backoff), letting the launcher open Anki once on a refused
   * connection. Throws AnkiConnectionError when Anki stays unreachable,
   * ValueError when AnkiConnect reports an error, Error otherwise.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped JSON
  async invoke(action: AnkiAction, params: Record<string, unknown> = {}): Promise<any> {
    // version 6 is sent explicitly: the Python request model drops its
    // default (exclude_unset), which only works because of the raw-result
    // fallback in parseReply.
    const body: Record<string, unknown> = { action, version: 6, params };
    const key = process.env.ANKI_CONNECT_API_KEY;
    if (key) body.key = key; // AnkiConnect's apiKey, for a remote Anki
    const text = await this.postWithRetry(action, JSON.stringify(body));
    return this.parseReply(text);
  }

  /**
   * POST and read the whole reply body, retrying transport failures. The
   * body read is inside the retry, as in httpx, where `post()` reads it: a
   * reset or timeout mid-body is retried, then reported as a lost connection.
   */
  private async postWithRetry(action: AnkiAction, body: string): Promise<string> {
    const retries = 3;
    let recovered = false;
    let lastError: unknown = null;
    for (let attempt = 0; attempt < retries; attempt++) {
      let response: Response;
      let text: string;
      try {
        response = await this.fetchImpl(postUrl(this.baseUrl), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body,
        });
        text = await response.text();
      } catch (error) {
        lastError = error;
        const kind = classifyFetchError(error);
        if (kind === "other") {
          throw new RuntimeError(
            `An unexpected error occurred during the AnkiConnect request: ${describeError(error)}`,
          );
        }
        if (!recovered && kind === "connect" && (await this.recoverRefused())) {
          recovered = true;
          continue; // Anki answers now: resend at once
        }
        if (attempt === retries - 1) {
          throw new AnkiConnectionError(
            `Unable to connect to AnkiConnect at ${this.baseUrl} after ${retries} attempts. ` +
              "Please ensure Anki is running and the AnkiConnect add-on is installed and enabled. " +
              `Last error: ${describeError(error)}`,
          );
        }
        await this.sleep(2 ** attempt); // 1, 2 seconds
        continue;
      }
      if (!response.ok) {
        throw new RuntimeError(
          `AnkiConnect request failed with status ${response.status}: ${text}`,
        );
      }
      return text;
    }
    // Only reached when the last attempt was a successful recovery.
    throw new AnkiConnectionError(
      `AnkiConnect action ${action} failed after ${retries} retries. ` +
        `Last error: ${describeError(lastError)}`,
    );
  }

  /** Recover only after a refused connection; launcher errors propagate. */
  private async recoverRefused(): Promise<boolean> {
    if (this.launcher === null) return false;
    return this.launcher.recover(this.baseUrl);
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped JSON
  private parseReply(text: string): any {
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch (error) {
      throw new ValueError(`${(error as Error).message}`);
    }
    // AnkiConnect v6 wraps every reply as {result, error}; older replies are bare.
    const wrapped =
      typeof data === "object" && data !== null && !Array.isArray(data) &&
      "result" in data && "error" in data;
    if (!wrapped) return data;
    const { result, error } = data as { result: unknown; error: unknown };
    if (error) throw new ValueError(`AnkiConnect error: ${String(error)}`);
    return result;
  }

  // --- Typed wrappers -----------------------------------------------------

  cardsInfo(cardIds: number[]): Promise<AnkiRow[]> {
    return this.invoke(AnkiAction.CARDS_INFO, { cards: cardIds });
  }

  deckNames(): Promise<string[]> {
    return this.invoke(AnkiAction.DECK_NAMES);
  }

  findCards(query: string): Promise<number[]> {
    return this.invoke(AnkiAction.FIND_CARDS, { query });
  }

  /** answers: [{cardId, ease}]. Journals the cards first under ANKI_WRITE_LOG. */
  async answerCards(answers: { cardId: number; ease: number }[]): Promise<boolean[]> {
    if (process.env.ANKI_WRITE_LOG) {
      const before = await this.invoke(AnkiAction.CARDS_INFO, {
        cards: answers.map((a) => a.cardId),
      });
      this.journal("answer_cards", before);
    }
    return this.invoke(AnkiAction.ANSWER_CARDS, { answers });
  }

  modelFieldNames(modelName: string): Promise<string[]> {
    return this.invoke(AnkiAction.MODEL_FIELD_NAMES, { modelName });
  }

  modelNames(): Promise<string[]> {
    return this.invoke(AnkiAction.MODEL_NAMES);
  }

  findNotes(query: string): Promise<number[]> {
    return this.invoke(AnkiAction.FIND_NOTES, { query });
  }

  /** note: {deckName, modelName, fields, tags, options, picture?}. */
  addNote(note: AnkiRow): Promise<number> {
    return this.invoke(AnkiAction.ADD_NOTE, { note });
  }

  notesInfo(noteIds: number[]): Promise<AnkiRow[]> {
    return this.invoke(AnkiAction.NOTES_INFO, { notes: noteIds });
  }

  /**
   * Store a media file. Give one of data, url or path; AnkiConnect prefers
   * data > path > url. Returns the filename as stored by Anki.
   */
  storeMediaFile(p: StoreMediaParams): Promise<string> {
    const params: Record<string, unknown> = { filename: p.filename };
    if (p.data !== undefined && p.data !== null) params.data = p.data;
    if (p.url !== undefined && p.url !== null) params.url = p.url;
    if (p.path !== undefined && p.path !== null) params.path = p.path;
    return this.invoke(AnkiAction.STORE_MEDIA_FILE, params);
  }

  // --- Edit / inspect wrappers ---------------------------------------------

  /**
   * Append the state a write is about to replace to ANKI_WRITE_LOG (JSONL),
   * so it can be put back. Why: agents may edit cards unattended; snapshots
   * restore the whole collection, this restores one note. A failed journal
   * must never block the write.
   */
  private journal(tool: string, before: unknown): void {
    const file = process.env.ANKI_WRITE_LOG;
    if (!file) return;
    const line = pyJsonDumps({ t: pyFloat(Date.now() / 1000), tool, before });
    try {
      appendFileSync(file, line + "\n", "utf-8");
    } catch (error) {
      console.error(`write journal failed: ${describeError(error)}`);
    }
  }

  /** Journal the cards' current state (deck, due, interval, ease, flags). */
  private async journalCards(tool: string, cards: number[]): Promise<void> {
    if (process.env.ANKI_WRITE_LOG && cards.length > 0) {
      this.journal(tool, await this.invoke(AnkiAction.CARDS_INFO, { cards }));
    }
  }

  private async journalNotes(tool: string, notes: number[]): Promise<void> {
    if (process.env.ANKI_WRITE_LOG) {
      this.journal(tool, await this.invoke(AnkiAction.NOTES_INFO, { notes }));
    }
  }

  /** note must be {id, fields: {name: value}}. */
  async updateNoteFields(note: { id: number; fields: Record<string, string> }): Promise<null> {
    await this.journalNotes("update_note_fields", [note.id]);
    return this.invoke(AnkiAction.UPDATE_NOTE_FIELDS, { note });
  }

  /** `tags` is a space-separated string (AnkiConnect's format). */
  async addTags(notes: number[], tags: string): Promise<null> {
    await this.journalNotes("add_tags", notes);
    return this.invoke(AnkiAction.ADD_TAGS, { notes, tags });
  }

  async removeTags(notes: number[], tags: string): Promise<null> {
    await this.journalNotes("remove_tags", notes);
    return this.invoke(AnkiAction.REMOVE_TAGS, { notes, tags });
  }

  suspend(cards: number[]): Promise<boolean> {
    return this.invoke(AnkiAction.SUSPEND, { cards });
  }

  unsuspend(cards: number[]): Promise<boolean> {
    return this.invoke(AnkiAction.UNSUSPEND, { cards });
  }

  areSuspended(cards: number[]): Promise<(boolean | null)[]> {
    return this.invoke(AnkiAction.ARE_SUSPENDED, { cards });
  }

  async changeDeck(cards: number[], deck: string): Promise<null> {
    await this.journalCards("change_deck", cards);
    return this.invoke(AnkiAction.CHANGE_DECK, { cards, deck });
  }

  /** `days`: "1" (1 day from now), "1-7" (random in range), "3!" (reset interval). */
  async setDueDate(cards: number[], days: string): Promise<boolean> {
    await this.journalCards("set_due_date", cards);
    return this.invoke(AnkiAction.SET_DUE_DATE, { cards, days });
  }

  async forgetCards(cards: number[]): Promise<null> {
    await this.journalCards("forget_cards", cards);
    return this.invoke(AnkiAction.FORGET_CARDS, { cards });
  }

  async relearnCards(cards: number[]): Promise<null> {
    await this.journalCards("relearn_cards", cards);
    return this.invoke(AnkiAction.RELEARN_CARDS, { cards });
  }

  /** Returns {card_id_str: [review_entry, ...]}. */
  getReviewsOfCards(cards: number[]): Promise<Record<string, AnkiRow[]>> {
    return this.invoke(AnkiAction.GET_REVIEWS_OF_CARDS, { cards });
  }

  /** Review-log rows [id_ms, cid, usn, ease, ivl, lastIvl, factor, time_ms, type] of one deck since startID. */
  cardReviews(deck: string, startID: number): Promise<number[][]> {
    return this.invoke(AnkiAction.CARD_REVIEWS, { deck, startID });
  }

  // --- Feature-parity wrappers ---------------------------------------------

  /**
   * Run one action per params object in a single `multi` request. Returns
   * one [result, error] pair per call, in order. Why: a batch action such as
   * `addNotes` fails as a whole, while `multi` keeps each call's own outcome.
   */
  private async multi(
    action: AnkiAction,
    paramsList: Record<string, unknown>[],
  ): Promise<[unknown, string | null][]> {
    const key = process.env.ANKI_CONNECT_API_KEY;
    const actions = paramsList.map((params) => ({
      action,
      version: 6,
      params,
      ...(key ? { key } : {}),
    }));
    const replies: AnkiRow[] = await this.invoke(AnkiAction.MULTI, { actions });
    return replies.map((r) => [r?.result ?? null, r?.error ?? null]);
  }

  /**
   * Add notes in one HTTP request, each succeeding or failing alone. Returns
   * one [noteId, error] pair per note. `addNotes` is avoided because one bad
   * note rejects the whole batch; a `canAddNotes...` pre-check is avoided
   * because it ignores pictures.
   */
  async addNotesEach(notes: AnkiRow[]): Promise<[number | null, string | null][]> {
    const replies = await this.multi(
      AnkiAction.ADD_NOTE,
      notes.map((note) => ({ note })),
    );
    return replies as [number | null, string | null][];
  }

  /**
   * Write per-card values (flags, ivl, factor) and return errors by card.
   * Values are coerced to integers. Why: some AnkiConnect builds accept
   * string values, report success, and change nothing. Callers should still
   * re-read the cards, because success here is not proof of a change.
   * A Map keeps the caller's card order (JS objects reorder numeric keys).
   */
  async setCardValues(
    values: Map<number, Record<string, number | string>>,
    warningCheck = false,
  ): Promise<Map<number, string | null>> {
    const ids = [...values.keys()];
    const params = [...values.entries()].map(([card, kv]) => ({
      card,
      keys: Object.keys(kv),
      newValues: Object.values(kv).map(pyInt),
      warning_check: warningCheck,
    }));
    await this.journalCards("set_card_values", ids);
    const replies = await this.multi(AnkiAction.SET_SPECIFIC_VALUE_OF_CARD, params);
    if (replies.length !== ids.length) {
      // Python: zip(strict=True) raises ValueError.
      throw new ValueError("zip() argument 2 is shorter than argument 1");
    }
    return new Map(ids.map((id, i) => [id, cardValueError(replies[i][0], replies[i][1])]));
  }

  deleteNotes(notes: number[]): Promise<null> {
    return this.invoke(AnkiAction.DELETE_NOTES, { notes });
  }

  getTags(): Promise<string[]> {
    return this.invoke(AnkiAction.GET_TAGS);
  }

  createDeck(deck: string): Promise<number> {
    return this.invoke(AnkiAction.CREATE_DECK, { deck });
  }

  sync(): Promise<null> {
    return this.invoke(AnkiAction.SYNC);
  }

  /** Returns [["YYYY-MM-DD", count], ...] for days with reviews. */
  getNumCardsReviewedByDay(): Promise<[string, number][]> {
    return this.invoke(AnkiAction.GET_NUM_CARDS_REVIEWED_BY_DAY);
  }

  /** Returns base64 content, or false when the file does not exist. */
  retrieveMediaFile(filename: string): Promise<string | false> {
    return this.invoke(AnkiAction.RETRIEVE_MEDIA_FILE, { filename });
  }

  /** Card shown in the reviewer; null when not reviewing. */
  guiCurrentCard(): Promise<AnkiRow | null> {
    return this.invoke(AnkiAction.GUI_CURRENT_CARD);
  }

  /** Note IDs selected in the Browse window; [] when it is not open. */
  guiSelectedNotes(): Promise<number[]> {
    return this.invoke(AnkiAction.GUI_SELECTED_NOTES);
  }
}
