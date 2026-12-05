/** pyJsonDumps must print what Python's json.dumps prints. */
import { describe, expect, it } from "vitest";

import { pyFloat, pyFloatRepr, pyJsonDumps } from "../src/pyjson.js";

describe("pyJsonDumps", () => {
  it("uses Python's separators and ensure_ascii by default", () => {
    expect(pyJsonDumps({ a: [1, 2], b: "é" })).toBe('{"a": [1, 2], "b": "\\u00e9"}');
  });

  it("keeps non-ASCII with ensureAscii false and indents like Python", () => {
    expect(pyJsonDumps({ a: [1], b: {}, c: "é" }, { indent: 2, ensureAscii: false })).toBe(
      '{\n  "a": [\n    1\n  ],\n  "b": {},\n  "c": "é"\n}',
    );
  });

  it("prints floats, null, booleans and escapes like Python", () => {
    expect(pyJsonDumps([pyFloat(2), pyFloat(2.5), null, undefined, true, "a\"b\n"])).toBe(
      '[2.0, 2.5, null, null, true, "a\\"b\\n"]',
    );
    expect(pyFloatRepr(1e-7)).toBe("1e-07");
  });

  it("keeps Map insertion order for numeric keys", () => {
    expect(pyJsonDumps(new Map([["2", 1], ["1", 2]]))).toBe('{"2": 1, "1": 2}');
    expect(pyJsonDumps({ "2": 1, "1": 2 })).toBe('{"1": 2, "2": 1}');
  });

  it("escapes astral characters as surrogate pairs", () => {
    expect(pyJsonDumps("😀")).toBe('"\\ud83d\\ude00"');
  });
});
