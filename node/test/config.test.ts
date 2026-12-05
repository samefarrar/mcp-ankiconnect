/** Port of config.py's constants. */
import { describe, expect, it, vi } from "vitest";

import {
  ANKI_CONNECT_VERSION,
  ankiDayRolloverHour,
  DEFAULT_REVIEW_LIMIT,
  EXCLUDE_STRINGS,
  MAX_BATCH_NOTES,
  MAX_FUTURE_DAYS,
  MAX_STRUGGLING_SCAN,
  RATING_TO_EASE,
  TIMEOUTS,
} from "../src/config.js";

describe("config", () => {
  it("matches config.py", () => {
    expect(ANKI_CONNECT_VERSION).toBe(6);
    expect(DEFAULT_REVIEW_LIMIT).toBe(5);
    expect(MAX_FUTURE_DAYS).toBe(5);
    expect(MAX_BATCH_NOTES).toBe(100);
    expect(MAX_STRUGGLING_SCAN).toBe(500);
    expect(TIMEOUTS).toEqual({ connect: 5.0, read: 120.0, write: 30.0 });
    expect(RATING_TO_EASE).toEqual({ wrong: 1, hard: 2, good: 3, easy: 4 });
    expect(EXCLUDE_STRINGS).toEqual(["AnKing", "#AK_", "!AK_"]);
  });

  it("day rollover hour defaults to 4 and reads ANKI_DAY_ROLLOVER_HOUR", () => {
    vi.stubEnv("ANKI_DAY_ROLLOVER_HOUR", undefined);
    expect(ankiDayRolloverHour()).toBe(4);
    vi.stubEnv("ANKI_DAY_ROLLOVER_HOUR", "2");
    expect(ankiDayRolloverHour()).toBe(2);
  });
});
