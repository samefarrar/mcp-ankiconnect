/** Port of tests/test_ankiconnect_url.py: real files in a temporary Anki folder. */
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { beforeEach, describe, expect, it } from "vitest";

import {
  ankiBaseDir,
  ankiConnectProblem,
  DEFAULT_URL,
  resolveAnkiConnectUrl,
} from "../src/ankiconnectUrl.js";

const ADDON_ID = "2055492159";
let tmp: string;
let base: string;

/** Write an add-on folder the way Anki stores it: defaults + meta.json. */
function addon(folder: string, defaults: object, user?: object) {
  const dir = path.join(base, "addons21", folder);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "config.json"), JSON.stringify(defaults));
  if (user !== undefined) {
    writeFileSync(path.join(dir, "meta.json"), JSON.stringify({ config: user, mod: 1 }));
  }
}

beforeEach(() => {
  tmp = mkdtempSync(path.join(tmpdir(), "anki-url-"));
  base = path.join(tmp, "Anki2");
});

describe("resolveAnkiConnectUrl", () => {
  it("explicit URL wins", () => {
    addon(ADDON_ID, { webBindPort: 8765 }, { webBindPort: 8999 });
    expect(resolveAnkiConnectUrl({ ANKI_CONNECT_URL: "http://example.lan:1234" }, base)).toBe(
      "http://example.lan:1234",
    );
  });

  it.each(["", "   ", "${user_config.ankiconnect_url}"])("blank or unexpanded %j means detect", (unset) => {
    addon(ADDON_ID, { webBindPort: 8765 }, { webBindPort: 8999 });
    expect(resolveAnkiConnectUrl({ ANKI_CONNECT_URL: unset }, base)).toBe("http://localhost:8999");
  });

  it("user port in meta.json overrides the default", () => {
    addon(ADDON_ID, { webBindPort: 8765 }, { webBindPort: 8999 });
    expect(resolveAnkiConnectUrl({}, base)).toBe("http://localhost:8999");
  });

  it("default port from config.json when the user never changed it", () => {
    addon(ADDON_ID, { webBindAddress: "127.0.0.1", webBindPort: 8770 });
    expect(resolveAnkiConnectUrl({}, base)).toBe("http://127.0.0.1:8770");
  });

  it("wildcard bind address is reached on localhost", () => {
    addon(ADDON_ID, { webBindPort: 8765 }, { webBindAddress: "0.0.0.0" });
    expect(resolveAnkiConnectUrl({}, base)).toBe("http://localhost:8765");
  });

  it("finds the add-on under another folder name", () => {
    addon("some-other-addon", { colour: "blue" });
    addon("AnkiConnect", { webBindPort: 8765 }, { webBindPort: 9001 });
    expect(resolveAnkiConnectUrl({}, base)).toBe("http://localhost:9001");
  });

  it("falls back to the default without Anki", () => {
    expect(resolveAnkiConnectUrl({}, base)).toBe(DEFAULT_URL);
  });

  it("corrupt settings fall back to the default", () => {
    const dir = path.join(base, "addons21", ADDON_ID);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "config.json"), "{not json");
    writeFileSync(path.join(dir, "meta.json"), JSON.stringify({ config: { webBindPort: "x" } }));
    expect(resolveAnkiConnectUrl({}, base)).toBe(DEFAULT_URL);
  });

  it("a non-integer or out-of-range port falls back to the default", () => {
    addon(ADDON_ID, { webBindPort: 70000 });
    expect(resolveAnkiConnectUrl({}, base)).toBe(DEFAULT_URL);
  });
});

describe("ankiBaseDir", () => {
  it("respects ANKI_BASE", () => {
    const custom = path.join(tmp, "custom");
    expect(ankiBaseDir({ ANKI_BASE: custom }, "darwin", tmp)).toBe(custom);
  });

  it.each([
    ["darwin", {}, "Library/Application Support/Anki2"],
    ["linux", {}, ".local/share/Anki2"],
    ["linux", { XDG_DATA_HOME: "/xdg" }, "/xdg/Anki2"],
    ["win32", { APPDATA: "/appdata" }, "/appdata/Anki2"],
  ])("per platform: %s %j", (platform, env, expected) => {
    expect(ankiBaseDir(env, platform, tmp)).toBe(path.resolve(tmp, expected));
  });
});

// A refused connection looks the same whether Anki is closed or the add-on is
// missing; Anki's own add-on folder settles which (mirrors the Python tests).
describe("ankiConnectProblem", () => {
  it("claims nothing when there is no addons21 folder", () => {
    expect(ankiConnectProblem(base)).toBeNull();
  });

  it("names the missing add-on and its code", () => {
    addon("1234567", { some: "other add-on" });
    const problem = ankiConnectProblem(base);
    expect(problem).toContain("not installed");
    expect(problem).toContain("Tools > Add-ons > Get Add-ons");
    expect(problem).toContain("2055492159");
  });

  it("is null when AnkiConnect is installed, under any folder name", () => {
    addon("AnkiConnectDev", { webBindPort: 8765 });
    expect(ankiConnectProblem(base)).toBeNull();
  });

  it("says how to turn on a disabled AnkiConnect", () => {
    addon("2055492159", { webBindPort: 8765 });
    writeFileSync(path.join(base, "addons21", "2055492159", "meta.json"), JSON.stringify({ disabled: true }));
    const problem = ankiConnectProblem(base);
    expect(problem).toContain("turned off");
    expect(problem).toContain("Toggle Enabled");
  });
});
