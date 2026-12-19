/**
 * Sam's time zone, for "today" and for timestamps in tool results.
 *
 * Anki's day follows the zone he is in (the server patches Anki to follow it), which is
 * not the container's. ANKI_ZONE_FILE (default /zone) holds an IANA name; if it is
 * missing the TZ environment variable, then the system zone, is used.
 */
import { readFileSync } from "node:fs";

export function zoneName(): string {
  const file = process.env.ANKI_ZONE_FILE ?? "/zone";
  try {
    const name = readFileSync(file, "utf8").trim();
    if (name) {
      new Intl.DateTimeFormat("en-GB", { timeZone: name }); // throws on a bad name
      return name;
    }
  } catch {
    /* fall through */
  }
  return process.env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone;
}

function parts(ms: number, tz: string): Record<string, number> {
  const fmt = new Intl.DateTimeFormat("en-GB", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const out: Record<string, number> = {};
  for (const p of fmt.formatToParts(new Date(ms))) {
    if (p.type !== "literal") out[p.type] = Number(p.value);
  }
  return out;
}

/** Minutes east of UTC at an instant. */
export function offsetMinutes(ms: number, tz: string): number {
  const p = parts(ms, tz);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return Math.round((asUtc - Math.floor(ms / 1000) * 1000) / 60000);
}

/** "2026-12-20T09:15:00+11:00" in the given zone. */
export function isoIn(ms: number, tz: string): string {
  const p = parts(ms, tz);
  const off = offsetMinutes(ms, tz);
  const pad = (n: number) => String(Math.abs(n)).padStart(2, "0");
  const sign = off < 0 ? "-" : "+";
  return (
    `${String(p.year).padStart(4, "0")}-${pad(p.month)}-${pad(p.day)}T` +
    `${pad(p.hour)}:${pad(p.minute)}:${pad(p.second)}` +
    `${sign}${pad(Math.trunc(off / 60))}:${pad(off % 60)}`
  );
}

/** Epoch ms of the start of Anki's current day (rollover hour) in the zone. */
export function ankiDayStartMs(nowMs: number, tz: string, rolloverHour: number): number {
  const shifted = parts(nowMs - rolloverHour * 3_600_000, tz);
  const guess = Date.UTC(shifted.year, shifted.month - 1, shifted.day, rolloverHour);
  // `guess` reads the wall clock as UTC; subtract the zone's offset at that wall time.
  return guess - offsetMinutes(guess - offsetMinutes(guess, tz) * 60000, tz) * 60000;
}

/** Local calendar date (YYYY-MM-DD) of an instant after removing the rollover hour. */
export function ankiDay(ms: number, tz: string, rolloverHour: number): string {
  const p = parts(ms - rolloverHour * 3_600_000, tz);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}
