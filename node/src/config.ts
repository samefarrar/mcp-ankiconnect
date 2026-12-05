/** Constants shared by the client and the tools. Port of config.py. */
import { resolveAnkiConnectUrl } from "./ankiconnectUrl.js";
import { pyInt } from "./pyfmt.js";

export interface TimeoutConfig {
  /** Connection establishment timeout, seconds. */
  connect: number;
  /** Read timeout, seconds (the whole request, under fetch). */
  read: number;
  /** Write timeout, seconds. */
  write: number;
}

/**
 * Explicit ANKI_CONNECT_URL, else read from the AnkiConnect add-on's settings
 * on disk, else http://localhost:8765. Resolved once at import, like Python.
 */
export const ANKI_CONNECT_URL: string = resolveAnkiConnectUrl();
export const ANKI_CONNECT_VERSION = 6;

// Review configuration
export const DEFAULT_REVIEW_LIMIT = 5;
/** Maximum number of days to look ahead for due cards. */
export const MAX_FUTURE_DAYS = 5;
/** add_notes batch ceiling (one AnkiConnect call). */
export const MAX_BATCH_NOTES = 100;
/** find_struggling_cards: most cardsInfo rows fetched to rank in code. */
export const MAX_STRUGGLING_SCAN = 500;

/**
 * Hour at which Anki starts a new day (Preferences > Review > "Next day
 * starts at"). Reviews are bucketed by this day, not the calendar date.
 * A function, not a constant, so tests can stub the env var.
 */
export function ankiDayRolloverHour(env = process.env): number {
  // Python's int(): '', 'abc', '4.5' and '5abc' raise ValueError rather than
  // silently becoming 4 or 5; index.ts reads it at startup so a bad value
  // stops the server, as Python's import-time read does.
  return pyInt(env.ANKI_DAY_ROLLOVER_HOUR ?? "4");
}

export const TIMEOUTS: TimeoutConfig = { connect: 5.0, read: 120.0, write: 30.0 };

/** Review rating -> Anki ease button. */
export const RATING_TO_EASE: Readonly<Record<string, number>> = {
  wrong: 1, // Again
  hard: 2, // Hard
  good: 3, // Good
  easy: 4, // Easy
};

export const EXCLUDE_STRINGS: readonly string[] = ["AnKing", "#AK_", "!AK_"];
