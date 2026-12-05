/**
 * Work out where AnkiConnect listens, from the add-on's own settings.
 *
 * Why: the plugin can't ask for settings (the Claude desktop app refuses to
 * start a plugin server that needs them), so a user who moved AnkiConnect off
 * port 8765 would get no connection at all. Anki keeps every add-on's settings
 * on disk, readable even while Anki is closed: defaults in
 * `addons21/<addon>/config.json`, the user's changes merged over them from
 * `meta.json` under "config". An explicit ANKI_CONNECT_URL still wins; a blank
 * or unexpanded one means "detect". Port of ankiconnect_url.py.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

import { pyStr, pyStrip } from "./pyfmt.js";

export const DEFAULT_URL = "http://localhost:8765";
export const ANKIWEB_ADDON_ID = "2055492159";
const WILDCARD_HOSTS = new Set(["0.0.0.0", "::", ""]);

export type Env = Record<string, string | undefined>;
type Settings = Record<string, unknown>;

/** The AnkiConnect URL: explicit setting, else detected, else default. */
export function resolveAnkiConnectUrl(
  env: Env = process.env,
  base?: string,
): string {
  const explicit = pyStrip(env.ANKI_CONNECT_URL ?? "");
  if (explicit && !explicit.startsWith("${")) return explicit;
  const settings = ankiConnectSettings(base ?? ankiBaseDir(env));
  if (settings === null) return DEFAULT_URL;
  return urlFromSettings(settings) ?? DEFAULT_URL;
}

/** Anki's data folder (holds profiles and addons21), per platform. */
export function ankiBaseDir(
  env: Env = process.env,
  platform: string = process.platform,
  home: string = homedir(),
): string {
  if (env.ANKI_BASE) return env.ANKI_BASE;
  if (platform === "darwin") {
    return path.join(home, "Library", "Application Support", "Anki2");
  }
  // path.resolve, like Python's `/`, lets an absolute APPDATA replace home.
  if (platform === "win32") {
    return path.resolve(home, env.APPDATA ?? "AppData/Roaming", "Anki2");
  }
  return path.resolve(home, env.XDG_DATA_HOME ?? ".local/share", "Anki2");
}

/** AnkiConnect's effective settings: AnkiWeb folder first, then any match. */
function ankiConnectSettings(base: string): Settings | null {
  const addons = path.join(base, "addons21");
  const preferred = path.join(addons, ANKIWEB_ADDON_ID);
  for (const folder of [preferred, ...otherFolders(addons, preferred)]) {
    const settings = mergedConfig(folder);
    if (settings !== null && "webBindPort" in settings) return settings;
  }
  return null;
}

function otherFolders(addons: string, preferred: string): string[] {
  let names: string[];
  try {
    names = readdirSync(addons);
  } catch {
    return [];
  }
  return names
    .map((name) => path.join(addons, name))
    .filter((p) => p !== preferred && isDir(p))
    .sort();
}

function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

export const MISSING_ADDON =
  "AnkiConnect, the Anki add-on this needs, is not installed. Ask the user " +
  "to install it: in Anki, choose Tools > Add-ons > Get Add-ons..., enter " +
  `the code ${ANKIWEB_ADDON_ID}, press OK, then restart Anki.`;
export const DISABLED_ADDON =
  "The AnkiConnect add-on is installed but turned off. Ask the user to turn " +
  "it on: in Anki, choose Tools > Add-ons, select AnkiConnect, press Toggle " +
  "Enabled, then restart Anki.";

/**
 * Why AnkiConnect cannot answer, when Anki's own files say so; else null.
 *
 * Why: a refused connection looks the same whether Anki is closed or the
 * add-on is missing, so the user used to be told to check several things.
 * Anki's add-on folder settles it, even while Anki is closed. Null also means
 * "cannot tell" (no addons21 here), so callers carry on as before.
 */
export function ankiConnectProblem(base: string = ankiBaseDir()): string | null {
  const addons = path.join(base, "addons21");
  if (!isDir(addons)) return null;
  const folder = ankiConnectFolder(addons);
  if (folder === null) return MISSING_ADDON;
  const meta = readJson(path.join(folder, "meta.json"));
  return isPlainObject(meta) && meta.disabled === true ? DISABLED_ADDON : null;
}

/** The AnkiWeb install, else any add-on whose settings are AnkiConnect's. */
function ankiConnectFolder(addons: string): string | null {
  const preferred = path.join(addons, ANKIWEB_ADDON_ID);
  if (isDir(preferred)) return preferred;
  for (const folder of otherFolders(addons, preferred)) {
    const settings = mergedConfig(folder);
    if (settings !== null && "webBindPort" in settings) return folder;
  }
  return null;
}

/** Defaults from config.json with the user's meta.json changes on top. */
function mergedConfig(folder: string): Settings | null {
  const defaults = readJson(path.join(folder, "config.json"));
  if (!isPlainObject(defaults)) return null;
  const meta = readJson(path.join(folder, "meta.json"));
  const user = isPlainObject(meta) ? meta.config : undefined;
  return isPlainObject(user) ? { ...defaults, ...user } : defaults;
}

/** Build the URL; null if the port is unusable (corrupt settings). */
function urlFromSettings(settings: Settings): string | null {
  const port = pyIntPort(settings.webBindPort);
  if (port === null) return null;
  // settings.get("webBindAddress", "localhost"): a JSON null is str(None).
  const raw = "webBindAddress" in settings ? settings.webBindAddress : "localhost";
  let host = pyStrip(pyStr(raw));
  host = WILDCARD_HOSTS.has(host) ? "localhost" : host;
  return `http://${host}:${port}`;
}

/**
 * The port as Python's `isinstance(port, int) and 0 < port < 65536` sees
 * it, formatted as an f-string would: a JSON float (8765.0, a JsonFloat
 * here) is not an int, while a bool is (true is the port "True").
 */
function pyIntPort(port: unknown): string | null {
  if (typeof port === "boolean") return port ? "True" : null;
  if (typeof port !== "number" || !Number.isInteger(port)) return null;
  return port > 0 && port < 65536 ? String(port) : null;
}

/** A JSON number written with a fraction or exponent: a float to Python. */
class JsonFloat {
  constructor(readonly value: number) {}
}

/**
 * Keep webBindPort's int/float distinction, which JSON.parse drops (8765.0
 * parses to 8765). Uses the reviver's source text where the runtime gives it
 * (Node 21+); older runtimes accept a float port.
 */
function markFloatPort(key: string, value: unknown, context?: { source?: string }): unknown {
  if (key === "webBindPort" && typeof value === "number" && /[.eE]/.test(context?.source ?? "")) {
    return new JsonFloat(value);
  }
  return value;
}

function isPlainObject(value: unknown): value is Settings {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Parsed JSON, or null for a missing or unreadable file. Like Python's
 * read_text(encoding="utf-8") + json.loads, invalid UTF-8 and a leading BOM
 * are errors, not replaced or skipped.
 */
function readJson(file: string): unknown {
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      readFileSync(file),
    );
    return JSON.parse(text, markFloatPort as (key: string, value: unknown) => unknown);
  } catch {
    return null;
  }
}
