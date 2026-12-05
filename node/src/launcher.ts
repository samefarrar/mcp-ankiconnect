/**
 * Open Anki in the background when nothing is listening on AnkiConnect's port.
 * Port of launcher.py.
 *
 * The interface is one call, `AnkiLauncher.recover(baseUrl)`, which the
 * client makes after a *refused* connection (never after a timeout: a busy
 * Anki is running and must not be launched again). It resolves true once
 * AnkiConnect answers, false when launching cannot help (a remote
 * AnkiConnect), or throws `AnkiLaunchError` with a message ready for the
 * user. Platform commands, polling, the single-flight lock and the backoff
 * after a failure are hidden here.
 *
 * A successful launch is recorded as a NOTE line through `captureNotes`,
 * which the tool wrapper in errors.ts prepends to the tool's result.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { spawn as nodeSpawn } from "node:child_process";
import path from "node:path";

import { ankiConnectProblem } from "./ankiconnectUrl.js";
import { realSleep, type Sleep } from "./client.js";
import { AnkiLaunchError } from "./exceptions.js";
import { pyFloatParse, pyFormat0f, pyRepr, pyStrip } from "./pyfmt.js";

const FALSE_STRINGS = new Set(["0", "false", "no", "off"]);
const TRUE_STRINGS = new Set(["1", "true", "yes", "on"]);
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "0.0.0.0"]);
export const DEFAULT_TIMEOUT = 30.0;
export const POLL_INTERVAL = 0.5;
export const PROBE_TIMEOUT = 2.0;
export const FAILURE_BACKOFF = 60.0;
export const ENABLE_HINT =
  "To let me open Anki for you, remove ANKI_AUTO_LAUNCH=false from the " +
  "server's environment (auto-launch is on by default).";

/** The part of a child process the launcher needs (Python: Popen.poll). */
export interface LaunchedProcess {
  /** Exit code once exited, else null. */
  poll(): number | null;
}

/** Start a command; reject (like Python's OSError) when it cannot start. */
export type Spawn = (command: string[]) => LaunchedProcess | Promise<LaunchedProcess>;
export type Probe = (baseUrl: string) => Promise<boolean>;
/** Monotonic seconds. */
export type Clock = () => number;

/**
 * Read an on/off env var ("true"/"false", "1"/"0", "yes"/"no", "on"/"off").
 * An unset, empty or unexpanded `${...}` value keeps the default, so a client
 * config that passes a placeholder through does not disable the feature.
 */
export function parseBool(raw: string | undefined | null, defaultValue: boolean): boolean {
  if (raw === undefined || raw === null) return defaultValue;
  const value = pyStrip(raw).toLowerCase();
  if (FALSE_STRINGS.has(value)) return false;
  if (TRUE_STRINGS.has(value)) return true;
  return defaultValue;
}

/** A positive number of seconds, else the default. */
export function parseSeconds(raw: string | undefined | null, defaultValue: number): number {
  if (raw === undefined || raw === null) return defaultValue;
  let seconds: number;
  try {
    seconds = pyFloatParse(raw); // Python's float(): '1_0' and 'inf' parse
  } catch {
    return defaultValue;
  }
  return seconds > 0 ? seconds : defaultValue; // NaN is not > 0
}

export interface LaunchSettings {
  enabled: boolean;
  /** ANKI_APP_PATH: app name/path or executable. */
  app: string | null;
  timeout: number;
  platform: string;
}

export function launchSettings(overrides: Partial<LaunchSettings> = {}): LaunchSettings {
  return {
    enabled: true,
    app: null,
    timeout: DEFAULT_TIMEOUT,
    platform: process.platform,
    ...overrides,
  };
}

export function launchSettingsFromEnv(env = process.env): LaunchSettings {
  return launchSettings({
    enabled: parseBool(env.ANKI_AUTO_LAUNCH, true),
    app: env.ANKI_APP_PATH || null,
    timeout: parseSeconds(env.ANKI_LAUNCH_TIMEOUT, DEFAULT_TIMEOUT),
  });
}

/**
 * The command that starts Anki without stealing focus. macOS `open -g`
 * launches in the background and exits at once; elsewhere the Anki
 * executable itself is started detached.
 */
export function launchCommand(settings: LaunchSettings): string[] {
  if (settings.platform === "darwin") {
    return ["open", "-g", "-a", settings.app ?? "Anki"];
  }
  if (settings.platform === "win32") {
    const local = process.env.LOCALAPPDATA ?? "C:\\Users\\Default\\AppData\\Local";
    return [settings.app ?? path.win32.join(local, "Programs", "Anki", "anki.exe")];
  }
  return [settings.app ?? "anki"];
}

/**
 * Start the command detached with no stdio, so Anki outlives this server and
 * cannot write into the MCP stdio stream. Resolves once the process exists;
 * rejects when it could not start (missing executable).
 */
export const spawnDetached: Spawn = (command) => {
  if (process.env.VITEST) {
    // Safety net: tests must inject a fake launcher, never open real Anki.
    throw new Error("tests must not launch Anki: inject a fake launcher");
  }
  return new Promise<LaunchedProcess>((resolve, reject) => {
    const child = nodeSpawn(command[0], command.slice(1), {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    let exitCode: number | null = null;
    child.on("exit", (code) => {
      exitCode = code ?? 1;
    });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve({ poll: () => exitCode });
    });
  });
};

/** True when AnkiConnect answers its `version` action. */
export async function probeVersion(baseUrl: string): Promise<boolean> {
  try {
    const response = await fetch(baseUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "version", version: 6 }),
      signal: AbortSignal.timeout(PROBE_TIMEOUT * 1000),
    });
    await response.body?.cancel();
    return response.status === 200;
  } catch {
    return false;
  }
}

/** Only an AnkiConnect on this machine can be fixed by opening Anki. */
export function isLocal(baseUrl: string): boolean {
  let host: string;
  try {
    host = new URL(baseUrl).hostname;
  } catch {
    return false;
  }
  host = host.replace(/^\[(.*)\]$/, "$1").toLowerCase();
  return host !== "" && LOCAL_HOSTS.has(host);
}

// --- Telling the user ------------------------------------------------------

const notesStore = new AsyncLocalStorage<string[]>();

/**
 * Run `fn`, collecting NOTE lines recorded during it (and in anything it
 * awaits). Returns the result and the notes. Python: `capture_notes()`.
 */
export async function captureNotes<T>(fn: () => Promise<T>): Promise<[T, string[]]> {
  const notes: string[] = [];
  const result = await notesStore.run(notes, fn);
  return [result, notes];
}

/** Attach a note to the current tool call, if one is capturing. */
export function recordNote(note: string): void {
  notesStore.getStore()?.push(note);
}

/** Python's repr() of the launch command, for messages (`{command!r}`). */
function reprList(items: string[]): string {
  return pyRepr(items);
}

// --- The launcher ----------------------------------------------------------

export interface LauncherDeps {
  spawn?: Spawn;
  probe?: Probe;
  clock?: Clock;
  sleep?: Sleep;
  /** Why AnkiConnect cannot answer, from Anki's files; null if unknown. */
  addonProblem?: () => string | null;
}

const monotonic: Clock = () => performance.now() / 1000;

export class AnkiLauncher {
  readonly settings: LaunchSettings;
  private readonly spawn: Spawn;
  private readonly probe: Probe;
  private readonly clock: Clock;
  private readonly sleep: Sleep;
  private readonly addonProblem: () => string | null;
  /** Tail of the single-flight queue (Python: asyncio.Lock). */
  private lock: Promise<void> = Promise.resolve();
  private failedAt: number | null = null;
  private failure = "";

  constructor(settings: LaunchSettings, deps: LauncherDeps = {}) {
    this.settings = settings;
    this.spawn = deps.spawn ?? spawnDetached;
    this.probe = deps.probe ?? probeVersion;
    this.clock = deps.clock ?? monotonic;
    this.sleep = deps.sleep ?? realSleep;
    this.addonProblem = deps.addonProblem ?? (() => ankiConnectProblem());
  }

  static fromEnv(): AnkiLauncher {
    return new AnkiLauncher(launchSettingsFromEnv());
  }

  /**
   * Make AnkiConnect at `baseUrl` answer after a refused connection.
   * Resolves true when it now answers (launched here or by a concurrent
   * call), false when launching cannot help, and throws AnkiLaunchError
   * when Anki stays unreachable.
   */
  async recover(baseUrl: string): Promise<boolean> {
    if (!isLocal(baseUrl)) return false;
    const problem = this.addonProblem();
    if (problem !== null) throw new AnkiLaunchError(problem); // launching won't help
    if (!this.settings.enabled) {
      throw new AnkiLaunchError(
        `Anki is closed (nothing is listening at ${baseUrl}). ` +
          `Ask the user to open Anki. ${ENABLE_HINT}`,
      );
    }
    const elapsed = await this.locked(async () => {
      if (await this.probe(baseUrl)) return null; // a concurrent call opened it
      this.checkBackoff();
      try {
        const seconds = await this.launchAndWait(baseUrl);
        this.failedAt = null;
        return seconds;
      } catch (error) {
        if (error instanceof AnkiLaunchError) {
          this.failedAt = this.clock();
          this.failure = error.message;
        }
        throw error;
      }
    });
    if (elapsed !== null) {
      recordNote(
        "NOTE: Anki was closed, so I opened it in the background " +
          `(took ${pyFormat0f(elapsed)} s).`,
      );
    }
    return true;
  }

  private async locked<T>(fn: () => Promise<T>): Promise<T> {
    const previous = this.lock;
    let release!: () => void;
    this.lock = new Promise<void>((resolve) => (release = resolve));
    await previous;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  /**
   * Refuse to relaunch soon after a failed launch, so a stuck profile picker
   * does not cost every tool call another full timeout.
   */
  private checkBackoff(): void {
    if (this.failedAt === null) return;
    const remaining = FAILURE_BACKOFF - (this.clock() - this.failedAt);
    if (remaining > 0) {
      throw new AnkiLaunchError(
        `${this.failure} I will not try to open Anki again for ` +
          `${pyFormat0f(remaining)} s; once the user has fixed this, retry.`,
      );
    }
  }

  /** Start Anki and poll `version`; return the seconds it took. */
  private async launchAndWait(baseUrl: string): Promise<number> {
    const command = launchCommand(this.settings);
    const started = this.clock();
    console.error(`AnkiConnect refused; launching Anki with ${reprList(command)}`);
    let child: LaunchedProcess;
    try {
      child = await this.spawn(command);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new AnkiLaunchError(
        `Anki is closed and I could not open it with ${reprList(command)}: ${reason}. ` +
          "Set ANKI_APP_PATH to Anki's app name, .app path or executable.",
      );
    }
    while (this.clock() - started < this.settings.timeout) {
      await this.sleep(POLL_INTERVAL);
      if (await this.probe(baseUrl)) return this.clock() - started;
      checkExit(child, command);
    }
    throw new AnkiLaunchError(this.timeoutMessage(baseUrl));
  }

  private timeoutMessage(baseUrl: string): string {
    return (
      `I opened Anki, but AnkiConnect at ${baseUrl} did not answer ` +
      `within ${pyFormat0f(this.settings.timeout)} s. Ask the user to check Anki: ` +
      "it is probably waiting at the profile picker (choose a profile), " +
      "or the AnkiConnect add-on (code 2055492159) is missing or " +
      "disabled, or AnkiConnect listens on a different port than " +
      "ANKI_CONNECT_URL."
    );
  }
}

/**
 * Fail fast when the launch command itself failed (`open` exits 0 once the
 * app starts, so only a non-zero code means trouble).
 */
function checkExit(child: LaunchedProcess, command: string[]): void {
  const code = child.poll();
  if (code !== null && code !== 0) {
    throw new AnkiLaunchError(
      `Anki is closed and opening it failed: ${reprList(command)} exited ` +
        `with code ${code}. Is Anki installed? Set ANKI_APP_PATH if it ` +
        "lives somewhere unusual.",
    );
  }
}
