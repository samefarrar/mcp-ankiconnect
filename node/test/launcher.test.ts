/**
 * Port of tests/test_launcher.py. The spawn and the `version` probe are
 * faked, so these tests need no Anki and never start it.
 */
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { describe, expect, it, vi } from "vitest";
import * as z from "zod";

import { READ_ONLY } from "../src/annotations.js";
import { AnkiAction, AnkiConnectClient } from "../src/client.js";
import { handleAnkiConnectionError, withNotes } from "../src/errors.js";
import { AnkiConnectionError, ValueError } from "../src/exceptions.js";
import {
  AnkiLauncher,
  captureNotes,
  launchCommand,
  launchSettings,
  launchSettingsFromEnv,
  parseBool,
  recordNote,
  type LaunchedProcess,
  type LaunchSettings,
} from "../src/launcher.js";
import { defineTool } from "../src/tool.js";
import { connectServer, fakeAnki, refused, timedOut, URL } from "./helpers.js";

/** Monotonic clock that only moves when the fake sleep is awaited. */
class FakeClock {
  now = 1000.0;
  clock = () => this.now;
  sleep = async (seconds: number) => {
    this.now += seconds;
    await Promise.resolve();
  };
}

/** Answers `version` once `readyAfter` probes have been refused. */
class FakeAnkiApp {
  probes = 0;
  spawned: string[][] = [];
  constructor(public readyAfter: number | null) {}
  probe = async () => {
    this.probes += 1;
    if (this.spawned.length === 0 || this.readyAfter === null) return false;
    return this.probes > this.readyAfter;
  };
  spawn = (command: string[]): LaunchedProcess | Promise<LaunchedProcess> => {
    this.spawned.push(command);
    return { poll: () => null };
  };
}

function makeLauncher(
  app: FakeAnkiApp,
  clock: FakeClock,
  overrides: Partial<LaunchSettings> = {},
  addonProblem: () => string | null = () => null,
) {
  return new AnkiLauncher(launchSettings({ timeout: 30.0, platform: "darwin", ...overrides }), {
    spawn: (c) => app.spawn(c),
    probe: app.probe,
    clock: clock.clock,
    sleep: clock.sleep,
    addonProblem,
  });
}

describe("env parsing", () => {
  it.each([
    [undefined, true], ["", true], ["true", true], ["True", true], ["1", true],
    ["yes", true], ["false", false], ["FALSE", false], [" 0 ", false], ["no", false],
    ["off", false],
    // A plugin host that leaves the placeholder unexpanded keeps the default.
    ["${user_config.auto_launch_anki}", true],
  ])("parseBool(%j) is %s", (raw, expected) => {
    expect(parseBool(raw, true)).toBe(expected);
  });

  it("reads settings from env", () => {
    vi.stubEnv("ANKI_AUTO_LAUNCH", "false");
    vi.stubEnv("ANKI_APP_PATH", "/Applications/Anki.app");
    vi.stubEnv("ANKI_LAUNCH_TIMEOUT", "45");
    const s = launchSettingsFromEnv();
    expect([s.enabled, s.app, s.timeout]).toEqual([false, "/Applications/Anki.app", 45]);
  });

  it("defaults: on, no app, 30 s; bad timeout keeps the default", () => {
    vi.stubEnv("ANKI_AUTO_LAUNCH", "");
    vi.stubEnv("ANKI_APP_PATH", "");
    vi.stubEnv("ANKI_LAUNCH_TIMEOUT", "soon");
    const s = launchSettingsFromEnv();
    expect([s.enabled, s.app, s.timeout]).toEqual([true, null, 30]);
  });

  it("launch commands per platform", () => {
    expect(launchCommand(launchSettings({ platform: "darwin" }))).toEqual(["open", "-g", "-a", "Anki"]);
    expect(launchCommand(launchSettings({ platform: "darwin", app: "/Apps/Anki.app" }))).toEqual([
      "open", "-g", "-a", "/Apps/Anki.app",
    ]);
    expect(launchCommand(launchSettings({ platform: "linux" }))).toEqual(["anki"]);
    expect(launchCommand(launchSettings({ platform: "win32" }))[0]).toMatch(/anki\.exe$/);
  });
});

describe("launcher", () => {
  it("launches and records a note", async () => {
    // Probe 1 (before launching) and 2 are refused, probe 3 answers: 2 polls.
    const app = new FakeAnkiApp(2);
    const launcher = makeLauncher(app, new FakeClock());
    const [ok, notes] = await captureNotes(() => launcher.recover(URL));
    expect(ok).toBe(true);
    expect(app.spawned).toEqual([["open", "-g", "-a", "Anki"]]);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatch(/^NOTE: Anki was closed, so I opened it/);
    expect(notes[0]).toContain("took 1 s");
  });

  it("disabled: says how to enable", async () => {
    const app = new FakeAnkiApp(0);
    const error = await makeLauncher(app, new FakeClock(), { enabled: false }).recover(URL).catch((e) => e);
    expect(error).toBeInstanceOf(AnkiConnectionError);
    expect(error.message).toContain("closed");
    expect(error.message).toContain("ANKI_AUTO_LAUNCH");
    expect(app.spawned).toEqual([]);
  });

  // Regression: with AnkiConnect missing, the server opened Anki, waited the
  // full timeout, then guessed between the profile picker and the add-on.
  it("reports a missing add-on at once, without launching", async () => {
    const app = new FakeAnkiApp(0);
    const clock = new FakeClock();
    const launcher = makeLauncher(app, clock, {}, () => "AnkiConnect is not installed.");
    const error = await launcher.recover(URL).catch((e) => e);
    expect(error).toBeInstanceOf(AnkiConnectionError);
    expect(error.message).toBe("AnkiConnect is not installed.");
    expect(app.spawned).toEqual([]);
    expect(clock.now).toBe(1000.0);
  });

  it("skips remote hosts", async () => {
    const app = new FakeAnkiApp(0);
    expect(await makeLauncher(app, new FakeClock()).recover("http://192.168.1.20:8765")).toBe(false);
    expect(app.spawned).toEqual([]);
  });

  it("timeout mentions the profile picker", async () => {
    const launcher = makeLauncher(new FakeAnkiApp(null), new FakeClock(), { timeout: 5.0 });
    const error = await launcher.recover(URL).catch((e) => e);
    expect(error).toBeInstanceOf(AnkiConnectionError);
    expect(error.message).toContain("profile");
    expect(error.message).toContain("AnkiConnect");
    expect(error.message).toContain("5 s");
  });

  it("backs off after a failed launch", async () => {
    const app = new FakeAnkiApp(null);
    const clock = new FakeClock();
    const launcher = makeLauncher(app, clock, { timeout: 5.0 });
    await expect(launcher.recover(URL)).rejects.toBeInstanceOf(AnkiConnectionError);
    clock.now += 10;
    const error = await launcher.recover(URL).catch((e) => e);
    expect(app.spawned).toHaveLength(1); // no second launch inside the window
    expect(error.message).toContain("again");
    clock.now += 60;
    await expect(launcher.recover(URL)).rejects.toBeInstanceOf(AnkiConnectionError);
    expect(app.spawned).toHaveLength(2); // window over: one more try
  });

  it("reports a failing launch command fast", async () => {
    const app = new FakeAnkiApp(null);
    app.spawn = () => ({ poll: () => 1 });
    const clock = new FakeClock();
    const error = await makeLauncher(app, clock).recover(URL).catch((e) => e);
    expect(error.message).toContain("exited with code 1");
    expect(clock.now - 1000.0).toBeLessThan(2);
  });

  it("reports a missing executable", async () => {
    const app = new FakeAnkiApp(null);
    app.spawn = () => Promise.reject(new Error("spawn anki ENOENT"));
    const error = await makeLauncher(app, new FakeClock(), { platform: "linux" }).recover(URL).catch((e) => e);
    expect(error).toBeInstanceOf(AnkiConnectionError);
    expect(error.message).toContain("ANKI_APP_PATH");
  });

  it("launches once for concurrent recoveries", async () => {
    const app = new FakeAnkiApp(4);
    const launcher = makeLauncher(app, new FakeClock());
    const results = await Promise.all(Array.from({ length: 5 }, () => launcher.recover(URL)));
    expect(results).toEqual([true, true, true, true, true]);
    expect(app.spawned).toHaveLength(1);
  });
});

describe("client seam", () => {
  it("recovers from a refused connection and resends at once", async () => {
    let n = 0;
    const anki = fakeAnki({ deckNames: () => { if (n++ === 0) throw refused(); return 6; } });
    const recover = vi.fn(async () => true);
    const sleep = vi.fn(async () => {});
    const client = new AnkiConnectClient({ baseUrl: URL, launcher: { recover }, fetch: anki.fetch, sleep });
    expect(await client.invoke(AnkiAction.DECK_NAMES)).toBe(6);
    expect(recover).toHaveBeenCalledExactlyOnceWith(URL);
    expect(sleep).not.toHaveBeenCalled();
  });

  it("does not launch on a timeout", async () => {
    const anki = fakeAnki({ deckNames: () => { throw timedOut(); } });
    const recover = vi.fn(async () => true);
    const client = new AnkiConnectClient({ baseUrl: URL, launcher: { recover }, fetch: anki.fetch, sleep: async () => {} });
    await expect(client.invoke(AnkiAction.DECK_NAMES)).rejects.toBeInstanceOf(AnkiConnectionError);
    expect(recover).not.toHaveBeenCalled();
  });

  it("propagates a launch failure without pointless retries", async () => {
    const anki = fakeAnki({ deckNames: () => { throw refused(); } });
    const recover = vi.fn(async () => { throw new AnkiConnectionError("Anki is closed"); });
    const client = new AnkiConnectClient({ baseUrl: URL, launcher: { recover }, fetch: anki.fetch, sleep: async () => {} });
    await expect(client.invoke(AnkiAction.DECK_NAMES)).rejects.toThrow("Anki is closed");
    expect(anki.calls).toHaveLength(1);
  });
});

describe("telling the user", () => {
  /** A tool on the real server that makes one AnkiConnect call. */
  async function serverWithProbeTool(launcher: AnkiLauncher, anki = fakeAnki()) {
    return connectServer(anki, {
      launcher,
      setup: (ctx) =>
        defineTool(ctx, "probe_tool", {
          description: "test", annotations: READ_ONLY, inputSchema: { x: z.number().optional() },
        }, async () => `decks: ${(await ctx.anki().deckNames()).length}`),
    });
  }

  it("puts the launch NOTE before the tool result", async () => {
    const app = new FakeAnkiApp(2);
    let n = 0;
    const anki = fakeAnki({ deckNames: () => { if (n++ === 0) throw refused(); return []; } });
    const { text } = await serverWithProbeTool(makeLauncher(app, new FakeClock()), anki);
    const [first, rest] = (await text("probe_tool")).split("\n");
    expect(first).toMatch(/^NOTE: Anki was closed, so I opened it in the background/);
    expect(rest).toBe("decks: 0");
    expect(app.spawned).toHaveLength(1);
  });

  it("disabled launch error reaches the tool result", async () => {
    const anki = fakeAnki({ deckNames: () => { throw refused(); } });
    const app = new FakeAnkiApp(0);
    const { text } = await serverWithProbeTool(makeLauncher(app, new FakeClock(), { enabled: false }), anki);
    const result = await text("probe_tool");
    expect(result).toMatch(/^SYSTEM_ERROR:/);
    expect(result).toContain("closed");
    expect(result).toContain("ANKI_AUTO_LAUNCH");
  });

  it("no note without a launch", async () => {
    expect(await handleAnkiConnectionError("t", async () => "plain")()).toBe("plain");
  });

  it("note goes into dict results and skips images", async () => {
    const dictTool = handleAnkiConnectionError("d", async () => {
      recordNote("NOTE: opened");
      return { ok: true };
    });
    const image = { type: "image" as const, data: "QUJD", mimeType: "image/png" };
    const imageTool = handleAnkiConnectionError("i", async () => {
      recordNote("NOTE: opened");
      return image;
    });
    expect(await dictTool()).toEqual({ ok: true, note: "NOTE: opened" });
    expect(await imageTool()).toBe(image);
  });

  it("an error result after a launch keeps the note", async () => {
    const tool = handleAnkiConnectionError("t", async (): Promise<string> => {
      recordNote("NOTE: opened");
      throw new ValueError("AnkiConnect error: deck not found");
    });
    expect(await tool()).toMatch(/^NOTE: opened\nSYSTEM_ERROR:/);
  });

  it("withNotes reaches both audiences of a full result", () => {
    const result: CallToolResult = {
      content: [{ type: "text", text: "Opened the review page." }],
      structuredContent: { notes: [] },
    };
    const out = withNotes(result, ["NOTE: Anki was closed, so I opened it."]);
    const first = out.content[0] as { text: string };
    expect(first.text).toMatch(/^NOTE: Anki was closed/);
    expect(first.text).toMatch(/Opened the review page\.$/);
    expect(out.structuredContent?.note).toBe("NOTE: Anki was closed, so I opened it.");
  });
});
