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
  const explicit = (env.ANKI_CONNECT_URL ?? "").trim();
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
  const port = settings.webBindPort;
  if (typeof port !== "number" || !Number.isInteger(port)) return null;
  if (!(port > 0 && port < 65536)) return null;
  const raw = settings.webBindAddress ?? "localhost";
  let host = String(raw).trim();
  host = WILDCARD_HOSTS.has(host) ? "localhost" : host;
  return `http://${host}:${port}`;
}

function isPlainObject(value: unknown): value is Settings {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Parsed JSON, or null for a missing or unreadable file. */
function readJson(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, "utf-8"));
  } catch {
    return null;
  }
}
