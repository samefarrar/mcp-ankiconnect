/**
 * Python-compatible JSON text, so tool results match the Python server's
 * byte for byte (the model and the skills read these strings).
 *
 * `json.dumps(x)` uses ", " and ": " separators and escapes every non-ASCII
 * character; `JSON.stringify` does neither. Two more differences need help
 * from the caller:
 * - Floats: Python prints 2.0 where JS prints 2. Wrap a value that is a float
 *   in Python with `pyFloat(x)`.
 * - Key order: JS objects list integer-like keys ("123") first. Where Python
 *   builds a dict keyed by IDs, pass a `Map` to keep insertion order.
 * `undefined` prints as null, like a Python `dict.get()` of a missing key.
 */

export interface PyDumpsOptions {
  /** Python's `indent`; omitted means one line with ", " / ": ". */
  indent?: number;
  /** Python's `ensure_ascii` (default true, like Python). */
  ensureAscii?: boolean;
}

/** Marks a number that is a float in Python (printed as 2.0, not 2). */
export class PyFloat {
  constructor(readonly value: number) {}
}

export function pyFloat(value: number): PyFloat {
  return new PyFloat(value);
}

/** Python's `repr(float)`: 2.0, 0.1, 1e-05, 1e+16. */
export function pyFloatRepr(value: number): string {
  if (Number.isNaN(value)) return "NaN";
  if (!Number.isFinite(value)) return value > 0 ? "Infinity" : "-Infinity";
  if (Number.isInteger(value) && Math.abs(value) < 1e16) return `${value}.0`;
  const text = String(value);
  // JS: 1e-7 / 1e+21; Python: 1e-07 / 1e+21 (exponent at least two digits).
  return text.replace(/e([+-])(\d)$/, "e$10$2");
}

/** Python's `json.dumps(value, indent=..., ensure_ascii=...)`. */
export function pyJsonDumps(value: unknown, options: PyDumpsOptions = {}): string {
  const ensureAscii = options.ensureAscii ?? true;
  return dump(value, options.indent, ensureAscii, 0);
}

function dump(
  value: unknown,
  indent: number | undefined,
  ascii: boolean,
  depth: number,
): string {
  if (value === null || value === undefined) return "null";
  if (value instanceof PyFloat) return pyFloatRepr(value.value);
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : pyFloatRepr(value);
  }
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "string") return quote(value, ascii);
  if (Array.isArray(value)) {
    const items = value.map((v) => dump(v, indent, ascii, depth + 1));
    return wrap("[", "]", items, indent, depth);
  }
  const entries =
    value instanceof Map
      ? [...value.entries()]
      : Object.entries(value as Record<string, unknown>);
  const items = entries.map(
    ([k, v]) => `${quote(String(k), ascii)}: ${dump(v, indent, ascii, depth + 1)}`,
  );
  return wrap("{", "}", items, indent, depth);
}

function wrap(
  open: string,
  close: string,
  items: string[],
  indent: number | undefined,
  depth: number,
): string {
  if (items.length === 0) return open + close;
  if (indent === undefined) return open + items.join(", ") + close;
  const inner = "\n" + " ".repeat(indent * (depth + 1));
  const outer = "\n" + " ".repeat(indent * depth);
  return open + inner + items.join("," + inner) + outer + close;
}

const SHORT_ESCAPES: Record<string, string> = {
  '"': '\\"',
  "\\": "\\\\",
  "\n": "\\n",
  "\r": "\\r",
  "\t": "\\t",
  "\b": "\\b",
  "\f": "\\f",
};

function quote(text: string, ascii: boolean): string {
  // Python escapes everything outside ' '..'~' with ensure_ascii, else only
  // controls, quote and backslash. Iterating code units matches Python's
  // surrogate-pair escapes for astral characters.
  let out = '"';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const code = text.charCodeAt(i);
    if (ch in SHORT_ESCAPES) out += SHORT_ESCAPES[ch];
    else if (code < 0x20 || (ascii && code > 0x7e)) {
      out += "\\u" + code.toString(16).padStart(4, "0");
    } else out += ch;
  }
  return out + '"';
}
