/**
 * Python built-ins the port has to reproduce exactly: repr()/str() for
 * messages, len(), int(), float(), `{x:.0f}` and str.strip()'s idea of
 * whitespace. Why one module: each was re-implemented per tool module before,
 * and the copies drifted (lists, dicts and backslashes were handled in some
 * and not others).
 */
import { ValueError } from "./exceptions.js";

/**
 * Characters Python's `str.isspace()`, `str.strip()` and regex `\s` treat as
 * whitespace. JS `\s` differs: it adds U+FEFF and misses \x1c-\x1f and \x85.
 */
export const PY_WS = "\\t\\n\\v\\f\\r\\x1c-\\x1f \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
const WS_RUN = new RegExp(`[${PY_WS}]+`, "g");
const LEADING_WS = new RegExp(`^[${PY_WS}]+`);
const TRAILING_WS = new RegExp(`[${PY_WS}]+$`);

/** Python's `re.sub(r"\s+", " ", text)`. */
export function pyCollapseWs(text: string): string {
  return text.replace(WS_RUN, " ");
}

/** Python's `str.strip()`. */
export function pyStrip(text: string): string {
  return pyRstrip(text.replace(LEADING_WS, ""));
}

/** Python's `str.rstrip()`. */
export function pyRstrip(text: string): string {
  return text.replace(TRAILING_WS, "");
}

/** Python's `type(x).__name__` for a JSON value. */
export function pyTypeName(value: unknown): string {
  if (value === null || value === undefined) return "NoneType";
  if (typeof value === "boolean") return "bool";
  if (typeof value === "number") return Number.isInteger(value) ? "int" : "float";
  if (typeof value === "string") return "str";
  if (Array.isArray(value)) return "list";
  return "dict";
}

/** Python's repr() of a str: quote choice and escapes as CPython does them. */
function reprString(value: string): string {
  const quote = value.includes("'") && !value.includes('"') ? '"' : "'";
  let out = "";
  for (const ch of value) {
    const code = ch.codePointAt(0)!;
    if (ch === "\\") out += "\\\\";
    else if (ch === quote) out += `\\${quote}`;
    else if (ch === "\n") out += "\\n";
    else if (ch === "\r") out += "\\r";
    else if (ch === "\t") out += "\\t";
    else if (code < 0x20 || (code >= 0x7f && code <= 0xa0)) {
      out += `\\x${code.toString(16).padStart(2, "0")}`;
    } else out += ch;
  }
  return `${quote}${out}${quote}`;
}

/** Python's repr() of a JSON-like value (str, number, bool, None, list, dict, Map). */
export function pyRepr(value: unknown): string {
  if (value === null || value === undefined) return "None";
  if (value === true) return "True";
  if (value === false) return "False";
  if (typeof value === "string") return reprString(value);
  if (typeof value === "number") {
    if (Number.isNaN(value)) return "nan";
    if (!Number.isFinite(value)) return value > 0 ? "inf" : "-inf";
    return String(value);
  }
  if (Array.isArray(value)) return `[${value.map(pyRepr).join(", ")}]`;
  const entries =
    value instanceof Map ? [...value.entries()] : Object.entries(value as object);
  return `{${entries.map(([k, v]) => `${pyRepr(k)}: ${pyRepr(v)}`).join(", ")}}`;
}

/** Python's str(): a str as is, anything else as its repr. */
export function pyStr(value: unknown): string {
  return typeof value === "string" ? value : pyRepr(value);
}

/** Python's len(); throws Python's TypeError text for values without one. */
export function pyLen(value: unknown): number {
  if (typeof value === "string") return Array.from(value).length;
  if (Array.isArray(value)) return value.length;
  if (value instanceof Map) return value.size;
  if (typeof value === "object" && value !== null) return Object.keys(value).length;
  throw new TypeError(`object of type '${pyTypeName(value)}' has no len()`);
}

/** Digits with single underscores between them, as int() and float() accept. */
const DIGITS = "\\d(?:_?\\d)*";
const INT_RE = new RegExp(`^[+-]?${DIGITS}$`);
const FLOAT_RE = new RegExp(
  `^[+-]?(?:(?:${DIGITS}(?:\\.(?:${DIGITS})?)?|\\.${DIGITS})(?:[eE][+-]?${DIGITS})?` +
    "|inf|infinity|nan)$",
  "i",
);

/**
 * Python's int(): truncates floats, parses base-10 strings (with
 * underscores and surrounding whitespace), rejects the rest with Python's
 * ValueError / TypeError text.
 */
export function pyInt(value: unknown): number {
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "number") {
    if (Number.isNaN(value)) throw new ValueError("cannot convert float NaN to integer");
    if (!Number.isFinite(value)) {
      throw new RangeError("cannot convert float infinity to integer");
    }
    return Math.trunc(value);
  }
  if (typeof value === "string") {
    const text = pyStrip(value);
    if (!INT_RE.test(text)) {
      throw new ValueError(`invalid literal for int() with base 10: ${pyRepr(value)}`);
    }
    return Number.parseInt(text.replaceAll("_", ""), 10);
  }
  throw new TypeError(
    "int() argument must be a string, a bytes-like object or a real number, " +
      `not '${pyTypeName(value)}'`,
  );
}

/** Python's float() of a string: accepts '1_0', ' 2.5 ', 'inf', 'nan', '1e3'. */
export function pyFloatParse(raw: string): number {
  const text = pyStrip(raw);
  if (!FLOAT_RE.test(text)) {
    throw new ValueError(`could not convert string to float: ${pyRepr(raw)}`);
  }
  const lower = text.toLowerCase().replaceAll("_", "");
  const sign = lower.startsWith("-") ? -1 : 1;
  const bare = lower.replace(/^[+-]/, "");
  if (bare === "nan") return Number.NaN;
  if (bare === "inf" || bare === "infinity") return sign * Number.POSITIVE_INFINITY;
  return Number(lower);
}

/** Python's `f"{x:.0f}"`: round half to even, 'inf' / 'nan' spelled out. */
export function pyFormat0f(value: number): string {
  if (Number.isNaN(value)) return "nan";
  if (!Number.isFinite(value)) return value > 0 ? "inf" : "-inf";
  const floor = Math.floor(value);
  const diff = value - floor;
  let rounded: number;
  if (diff > 0.5) rounded = floor + 1;
  else if (diff < 0.5) rounded = floor;
  else rounded = floor % 2 === 0 ? floor : floor + 1;
  // Python keeps the sign of a negative value that rounds to zero.
  if (rounded === 0 && (value < 0 || Object.is(value, -0))) return "-0";
  return String(rounded);
}

/** Python truthiness: empty lists and dicts are false, unlike in JS. */
export function pyTruthy(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0;
  if (value instanceof Map) return value.size > 0;
  if (typeof value === "object" && value !== null) return Object.keys(value).length > 0;
  return Boolean(value);
}

/**
 * Python's `x[i]` for a JSON value: lists and strings index (by code point
 * for strings), a dict from JSON has only str keys so an int raises KeyError
 * (whose message is the key), and anything else is not subscriptable.
 */
export function pyIndex(value: unknown, i: number): unknown {
  if (Array.isArray(value)) return value[i];
  if (typeof value === "string") return Array.from(value)[i];
  if (typeof value === "object" && value !== null) throw new Error(String(i));
  throw new TypeError(`'${pyTypeName(value)}' object is not subscriptable`);
}
