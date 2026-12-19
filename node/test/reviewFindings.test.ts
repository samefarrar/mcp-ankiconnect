/**
 * Regression tests for the Python/Node differences the parity review found.
 * Each describe block names the finding; expected values were taken from the
 * Python server (CPython 3.11) where they are Python built-in behaviour.
 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { homedir, tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_URL, resolveAnkiConnectUrl } from "../src/ankiconnectUrl.js";
import {
  AnkiConnectClient,
  cardValueError,
  classifyFetchError,
  type FetchLike,
  nodeHttpFetch,
  postUrl,
} from "../src/client.js";
import { ankiDayRolloverHour } from "../src/config.js";
import { AnkiConnectionError, ValueError } from "../src/exceptions.js";
import { cleanFieldHtml, formatNoteClean, frontPreview } from "../src/format.js";
import { hostAllowed, originAllowed, transportSecurity, transportSecurityMiddleware } from "../src/httpSecurity.js";
import { AnkiLauncher, captureNotes, launchSettings, parseSeconds } from "../src/launcher.js";
import { pyFloatParse, pyFormat0f, pyInt, pyRepr } from "../src/pyfmt.js";
import { pyJsonDumps } from "../src/pyjson.js";
import { pyExpandUser, pyPathStr } from "../src/pypath.js";
import { decisionsPath } from "../src/tools/app.js";
import { resetSyncCooldown } from "../src/tools/collection.js";
import { formatCardsForLlm } from "../src/tools/core.js";
import { toolMode } from "../src/toolMode.js";
import { ankiError, connectServer, fakeAnki, noSleep, refused, timedOut, URL } from "./helpers.js";

const UNEXPECTED = (tool: string) =>
  `SYSTEM_ERROR: An unexpected error occurred while executing the Anki tool '${tool}'. Details: `;

/** A local HTTP server for transport tests; closed after each test. */
const servers: http.Server[] = [];
async function serve(handler: http.RequestListener): Promise<string> {
  const server = http.createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  vi.unstubAllEnvs();
});

describe("client timeouts are per phase, like httpx (finding: one 120 s deadline)", () => {
  const FAST = { connect: 0.2, read: 0.3, write: 1 };

  it("a connect phase that never completes fails after the connect timeout", async () => {
    const neverResolves = (() => {}) as never; // DNS lookup that never answers
    const started = Date.now();
    const error = await nodeHttpFetch(FAST, neverResolves)("http://anki.test:8765/", {
      method: "POST",
      body: "{}",
    }).catch((e: unknown) => e);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(classifyFetchError(error)).toBe("timeout");
    expect((error as Error).message).toBe("timed out");
  });

  it("a server that accepts and never answers fails after the read timeout", async () => {
    const url = await serve(() => {}); // holds every request open
    const error = await nodeHttpFetch(FAST)(url, { method: "POST", body: "{}" }).catch((e: unknown) => e);
    expect(classifyFetchError(error)).toBe("timeout");
  });

  it("the read timeout is an inactivity timeout, not a total deadline", async () => {
    const url = await serve((_req, res) => {
      res.writeHead(200);
      let sent = 0;
      const tick = setInterval(() => {
        res.write(sent === 0 ? '{"result": ' : " ");
        if (++sent === 4) {
          clearInterval(tick);
          res.end('5, "error": null}');
        }
      }, 150); // 600 ms in all, never 300 ms of silence
    });
    const response = await nodeHttpFetch(FAST)(url, { method: "POST", body: "{}" });
    expect(JSON.parse(await response.text())).toEqual({ result: 5, error: null });
  });

  it("the real client posts JSON and reads the reply", async () => {
    let seen = "";
    const url = await serve((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        seen = `${req.url} ${req.headers["content-type"]} ${body}`;
        res.end('{"result": ["Default"], "error": null}');
      });
    });
    const client = new AnkiConnectClient({ baseUrl: url, sleep: noSleep });
    expect(await client.deckNames()).toEqual(["Default"]);
    expect(seen).toBe('/ application/json {"action":"deckNames","version":6,"params":{}}');
  });
});

describe("a failure while reading the body is retried as a lost connection", () => {
  it("a reset mid-body ends as AnkiConnectionError after 3 attempts", async () => {
    let attempts = 0;
    const url = await serve((_req, res) => {
      attempts++;
      res.writeHead(200, { "Content-Length": "100" });
      res.write('{"result": ');
      setTimeout(() => res.socket?.destroy(), 20);
    });
    const client = new AnkiConnectClient({ baseUrl: url, sleep: noSleep });
    const error = await client.deckNames().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AnkiConnectionError);
    expect((error as Error).message).toMatch(/^Unable to connect to AnkiConnect at .* after 3 attempts/);
    expect(attempts).toBe(3);
  });

  it("an injected fetch whose body read times out is retried too", async () => {
    let attempts = 0;
    const fetch: FetchLike = async () => {
      attempts++;
      const body = new ReadableStream({ pull: (c) => c.error(timedOut()) });
      return new Response(body, { status: 200 });
    };
    const client = new AnkiConnectClient({ baseUrl: URL, fetch, sleep: noSleep });
    const error = await client.deckNames().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AnkiConnectionError);
    expect(attempts).toBe(3);
  });
});

describe("POST goes to the base URL with a trailing slash, as httpx's post('/')", () => {
  it.each([
    ["http://localhost:8765", "http://localhost:8765/"],
    ["http://h:1/anki", "http://h:1/anki/"],
    ["http://h:1/anki/", "http://h:1/anki/"],
  ])("%s posts to %s", (base, expected) => {
    expect(postUrl(base)).toBe(expected);
  });

  it("the client uses it", async () => {
    const urls: string[] = [];
    const fetch: FetchLike = async (url) => {
      urls.push(url);
      return new Response('{"result": [], "error": null}');
    };
    await new AnkiConnectClient({ baseUrl: "http://h:1/anki", fetch }).deckNames();
    expect(urls).toEqual(["http://h:1/anki/"]);
  });
});

describe("a recovery on the last attempt keeps 'Last error' in the message", () => {
  it("reports the error that preceded the recovery", async () => {
    const failures = [timedOut(), timedOut(), refused()];
    const fetch: FetchLike = async () => {
      throw failures.shift() ?? refused();
    };
    const client = new AnkiConnectClient({
      baseUrl: URL,
      fetch,
      sleep: noSleep,
      launcher: { recover: async () => true },
    });
    const error = await client.deckNames().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AnkiConnectionError);
    expect((error as Error).message).toBe(
      "AnkiConnect action deckNames failed after 3 retries. " +
        "Last error: connect ECONNREFUSED 127.0.0.1:8765",
    );
  });
});

describe("setSpecificValueOfCard replies and int() coercion", () => {
  it("shows odd entries with Python's str()", () => {
    expect(cardValueError([true, [false], { a: 1 }, [false, null]], null)).toBe(
      "[False]; {'a': 1}; None",
    );
  });

  it("a non-numeric value raises ValueError instead of sending null", async () => {
    const anki = fakeAnki({ cardsInfo: [] });
    const client = new AnkiConnectClient({ baseUrl: URL, fetch: anki.fetch });
    const error = await client
      .setCardValues(new Map([[1, { ivl: "abc" }]]))
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ValueError);
    expect((error as Error).message).toBe("invalid literal for int() with base 10: 'abc'");
    expect(anki.callsOf("multi")).toHaveLength(0);
  });

  it("int() accepts what Python's does", () => {
    expect([pyInt(" 12 "), pyInt("1_0"), pyInt(7.9), pyInt(true)]).toEqual([12, 10, 7, 1]);
    expect(() => pyInt("4.5")).toThrow(ValueError);
  });
});

describe("whitespace is Python's (\\s and strip())", () => {
  it("collapses \\x85 and \\x1c, keeps U+FEFF", () => {
    expect(cleanFieldHtml("a\x85b\x1cc")).toBe("a b c");
    expect(cleanFieldHtml("\ufeffe\ufefff ")).toBe("\ufeffe\ufefff");
    expect(cleanFieldHtml("x<br\x85/>y")).toBe("x y");
  });

  it("rstrip in the preview is Python's", () => {
    const value = `${"x".repeat(79)}\x1c${"y".repeat(10)}`;
    expect(frontPreview({ fields: { Front: { value, order: 0 } } })).toBe(`${"x".repeat(79)}…`);
  });
});

describe("note fields keep the note type's order", () => {
  const note = {
    noteId: 1,
    modelName: "Numbered",
    tags: [],
    fields: {
      "2": { value: "two", order: 0 },
      Front: { value: "front", order: 1 },
      "1": { value: "one", order: 2 },
    },
  };

  it("formatNoteClean lists integer-like names in field order", () => {
    expect(pyJsonDumps(formatNoteClean(note).fields)).toBe('{"2": "two", "Front": "front", "1": "one"}');
  });

  it("search_notes with return_card_content shows them in that order", async () => {
    const { text } = await connectServer(fakeAnki({ findNotes: [1], notesInfo: [note] }));
    const out = await text("search_notes", { query: "x", return_card_content: true });
    expect(out).toContain('"fields": {"2": "two", "Front": "front", "1": "one"}');
  });

  it("a field named __proto__ is kept as a field", () => {
    const odd = { ...note, fields: JSON.parse('{"__proto__": {"value": "p", "order": 0}}') };
    expect(pyJsonDumps(formatNoteClean(odd).fields)).toBe('{"__proto__": "p"}');
  });
});

describe("an explicit null cardId prints as None", () => {
  it("formatCardsForLlm", () => {
    const fields = { Front: { value: "Q", order: 0 }, Back: { value: "A", order: 1 } };
    expect(formatCardsForLlm([{ cardId: null, fields }])).toMatch(/^<card id="None">/);
    expect(formatCardsForLlm([{ fields }])).toMatch(/^<card id="UNKNOWN_ID">/);
  });
});

describe("submit_reviews with an odd answerCards reply fails as Python does", () => {
  const reviews = [{ card_id: 1, rating: "good" }];

  it.each([
    [null, "object of type 'NoneType' has no len()"],
    [5, "object of type 'int' has no len()"],
    [{ x: true }, "0"], // dict[0] -> KeyError(0)
  ])("reply %j", async (reply, details) => {
    const { text } = await connectServer(fakeAnki({ answerCards: () => reply, cardsInfo: [] }));
    expect(await text("submit_reviews", { reviews })).toBe(UNEXPECTED("submit_reviews") + details);
  });

  it("an empty list in the reply is a failure (Python truthiness)", async () => {
    const { text } = await connectServer(fakeAnki({ answerCards: () => [[]] }));
    expect(await text("submit_reviews", { reviews })).toBe(
      "Review submission summary: 0 successful, 1 failed.\nCard 1: Failed to mark as 'good'.",
    );
  });
});

describe("launcher messages and env parsing", () => {
  it("repr() of the command escapes backslashes and picks quotes", () => {
    expect(pyRepr(["C:\\Anki\\anki.exe", "it's"])).toBe(`['C:\\\\Anki\\\\anki.exe', "it's"]`);
  });

  it("the spawn-failure message uses that repr", async () => {
    const launcher = new AnkiLauncher(launchSettings({ app: "C:\\Anki\\anki.exe", platform: "linux" }), {
      spawn: () => {
        throw new Error("not found");
      },
      probe: async () => false,
      clock: () => 0,
      sleep: noSleep,
    });
    const error = await captureNotes(() => launcher.recover(URL)).catch((e: unknown) => e);
    expect((error as Error).message).toContain(`with ['C:\\\\Anki\\\\anki.exe']: not found`);
  });

  it(".0f rounds half to even", () => {
    expect([pyFormat0f(2.5), pyFormat0f(3.5), pyFormat0f(-0.4), pyFormat0f(Infinity)]).toEqual([
      "2", "4", "-0", "inf",
    ]);
  });

  it.each([
    ["1_0", 10],
    ["inf", Infinity],
    ["nan", 30],
    [" 2.5 ", 2.5],
    ["-3", 30],
    ["soon", 30],
  ])("ANKI_LAUNCH_TIMEOUT %j is %s", (raw, expected) => {
    expect(parseSeconds(raw, 30)).toBe(expected);
  });
});

describe("ANKI_DAY_ROLLOVER_HOUR is int(): bad values raise", () => {
  it.each(["", "abc", "4.5", "5abc"])("%j raises ValueError", (raw) => {
    vi.stubEnv("ANKI_DAY_ROLLOVER_HOUR", raw);
    expect(() => ankiDayRolloverHour()).toThrow(ValueError);
  });

  it("' 5 ' and '1_0' parse", () => {
    expect(ankiDayRolloverHour({ ANKI_DAY_ROLLOVER_HOUR: " 5 " })).toBe(5);
    expect(ankiDayRolloverHour({ ANKI_DAY_ROLLOVER_HOUR: "1_0" })).toBe(10);
  });
});

describe("port detection edge cases match Python", () => {
  function base(config: string, meta?: string): string {
    const root = path.join(mkdtempSync(path.join(tmpdir(), "anki-url-")), "Anki2");
    const dir = path.join(root, "addons21", "2055492159");
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "config.json"), config);
    if (meta !== undefined) writeFileSync(path.join(dir, "meta.json"), meta);
    return root;
  }

  it("a float port is not an int", () => {
    expect(resolveAnkiConnectUrl({}, base('{"webBindPort": 8999.0}'))).toBe(DEFAULT_URL);
    expect(resolveAnkiConnectUrl({}, base('{"webBindPort": 8765}', '{"config": {"webBindPort": 9e3}}'))).toBe(
      DEFAULT_URL,
    );
  });

  it("a null address is str(None); true is the port True", () => {
    expect(resolveAnkiConnectUrl({}, base('{"webBindPort": 8999, "webBindAddress": null}'))).toBe(
      "http://None:8999",
    );
    expect(resolveAnkiConnectUrl({}, base('{"webBindPort": true}'))).toBe("http://localhost:True");
  });

  it("invalid UTF-8 or a BOM makes the file unreadable", () => {
    const root = base("{}");
    const file = path.join(root, "addons21", "2055492159", "config.json");
    writeFileSync(file, Buffer.concat([Buffer.from('{"webBindPort": 8999, "x": "'), Buffer.from([0xff]), Buffer.from('"}')]));
    expect(resolveAnkiConnectUrl({}, root)).toBe(DEFAULT_URL);
    writeFileSync(file, '\ufeff{"webBindPort": 8999}');
    expect(resolveAnkiConnectUrl({}, root)).toBe(DEFAULT_URL);
  });
});

describe("startup validation (ANKI_TOOLS, ANKI_MCP_PORT)", () => {
  it("a bad ANKI_TOOLS raises ValueError with Python's repr", () => {
    expect(() => toolMode("bogus")).toThrow(new ValueError("ANKI_TOOLS must be all, safe or read, not 'bogus'"));
    expect(toolMode("safe")).toBe("safe");
  });

  it.each(["abc", "80x", ""])("ANKI_MCP_PORT %j raises", (raw) => {
    expect(() => pyInt(raw)).toThrow(ValueError);
  });
});

describe("ANKI_MCP_ALLOWED_HOSTS entries are host:port patterns", () => {
  const allowed = transportSecurity({ ANKI_MCP_ALLOWED_HOSTS: "agent:8000,other:*,[::1]:9000" }).allowedHosts;

  it.each([
    ["agent:8000", true],
    ["agent:9000", false],
    ["agent", false],
    ["other:1", true],
    ["[::1]:9000", true],
    ["localhost:3001", true],
    ["localhost", false],
    ["evil.com:3001", false],
    [undefined, false],
  ])("Host %j allowed: %s", (host, expected) => {
    expect(hostAllowed(host, allowed)).toBe(expected);
  });

  it("origins: absent or localhost only", () => {
    const origins = transportSecurity({}).allowedOrigins;
    expect(originAllowed(undefined, origins)).toBe(true);
    expect(originAllowed("http://localhost:5173", origins)).toBe(true);
    expect(originAllowed("http://evil.com", origins)).toBe(false);
  });

  it("the middleware answers with Python's status codes", async () => {
    const mw = transportSecurityMiddleware(transportSecurity({}));
    const run = (method: string, headers: Record<string, string>) => {
      let status = 200;
      let body = "";
      let passed = false;
      const res = {
        status(code: number) {
          status = code;
          return this;
        },
        end(text: string) {
          body = text;
        },
      };
      mw({ method, headers } as never, res as never, () => (passed = true));
      return [status, body, passed];
    };
    expect(run("POST", { host: "localhost:1" })).toEqual([400, "Invalid Content-Type header", false]);
    expect(run("POST", { host: "evil:1", "content-type": "application/json" })).toEqual([
      421, "Invalid Host header", false,
    ]);
    expect(run("GET", { host: "localhost:1", origin: "http://evil" })).toEqual([403, "Invalid Origin header", false]);
    expect(run("GET", { host: "127.0.0.1:8000" })).toEqual([200, "", true]);
  });
});

describe("ANKI_SYNC_COOLDOWN is float()", () => {
  it("'inf' syncs once, then skips", async () => {
    resetSyncCooldown();
    vi.stubEnv("ANKI_SYNC_COOLDOWN", "inf");
    const { text } = await connectServer(fakeAnki({ sync: null, deckNames: [], cardReviews: [] }));
    expect(JSON.parse(await text("sync")).sync).toBe("done");
    expect(JSON.parse(await text("sync")).sync).toBe("skipped: synced moments ago");
    resetSyncCooldown();
  });

  it("'1_0' parses, 'abc' is a ValueError", async () => {
    expect(pyFloatParse("1_0")).toBe(10);
    resetSyncCooldown();
    vi.stubEnv("ANKI_SYNC_COOLDOWN", "abc");
    const { text } = await connectServer(fakeAnki({ sync: null }));
    expect(await text("sync")).toBe(
      "SYSTEM_ERROR: An error occurred communicating with Anki: could not convert string to float: 'abc'. " +
        "Please inform the user about the error.",
    );
  });
});

describe("ANKI_DECISIONS_FILE: Path(x).expanduser() and str(Path)", () => {
  it("normalises like pathlib", () => {
    expect(pyPathStr("./a//b/")).toBe("a/b");
    expect(pyPathStr("//srv/x")).toBe("//srv/x");
    expect(pyPathStr("///srv/x")).toBe("/srv/x");
    expect(pyExpandUser("~/x/./y//z.jsonl")).toBe(path.join(homedir(), "x/y/z.jsonl"));
  });

  it("~name is that user's home; an unknown user raises", () => {
    expect(() => pyExpandUser("~nosuchuserxyz/x")).toThrow("Could not determine home directory.");
    const passwd = (() => {
      try {
        return readFileSync("/etc/passwd", "utf-8");
      } catch {
        return "";
      }
    })();
    const root = passwd.split("\n").find((l) => l.startsWith("root:"));
    if (root !== undefined) expect(pyExpandUser("~root/x")).toBe(`${root.split(":")[5].replace(/\/$/, "")}/x`);
  });

  it("record_card_decisions prints the normalised path", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "decisions-"));
    vi.stubEnv("ANKI_DECISIONS_FILE", `${dir}//sub/./log.jsonl`);
    expect(decisionsPath()).toBe(`${dir}/sub/log.jsonl`);
    const { text } = await connectServer(fakeAnki());
    const out = await text("record_card_decisions", {
      decisions: [{ note_id: 1, decision: "ok" }],
    });
    expect(out).toMatch(new RegExp(`in ${dir}/sub/log\\.jsonl\\.$`));
  });
});

describe("copy_scheduling turns only ValueError/RuntimeError into per-card errors", () => {
  const SOURCE = { cardId: 100, note: 1000, interval: 34, factor: 2300, reps: 12 };
  const target = { cardId: 1, note: 10, interval: 0, factor: 0, reps: 0 };

  it("an unrelated failure surfaces as an unexpected error", async () => {
    const replies = [[SOURCE], [target], [target]];
    const anki = fakeAnki({
      cardsInfo: () => replies.shift(),
      setDueDate: true,
      multi: null, // `multi` answering null: not iterable in Python either
    });
    const { text } = await connectServer(anki);
    const out = await text("copy_scheduling", { target_card_ids: [1], source_card_id: 100 });
    expect(out.startsWith(UNEXPECTED("copy_scheduling"))).toBe(true);
  });

  it("an AnkiConnect error is still reported per card", async () => {
    const replies = [[SOURCE], [target], [target]];
    const anki = fakeAnki({
      cardsInfo: () => replies.shift(),
      setDueDate: true,
      multi: () => {
        throw ankiError("boom");
      },
    });
    const { text } = await connectServer(anki);
    const out = await text("copy_scheduling", { target_card_ids: [1], source_card_id: 100 });
    expect(out).toContain("interval/ease write failed:");
  });
});
