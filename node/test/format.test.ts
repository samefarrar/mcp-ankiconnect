/**
 * Port of tests/test_formatting.py and the shared-helper tests in
 * tests/test_server.py (_process_field_content, _build_note_payload).
 */
import { describe, expect, it } from "vitest";

import {
  buildNotePayload,
  cardHeader,
  cleanFieldHtml,
  deckClause,
  ease,
  formatNoteClean,
  frontPreview,
  processFieldContent,
} from "../src/format.js";

describe("cleanFieldHtml", () => {
  it.each<[unknown, unknown]>([
    ["", ""],
    ["plain text", "plain text"],
    ["<div>Uveitis</div>", "Uveitis"],
    ["<div><br></div>", ""],
    ["line1<br>line2", "line1 line2"],
    ["line1<br/>line2", "line1 line2"],
    ["line1<br />line2", "line1 line2"],
    ["<b>red eye</b>", "<b>red eye</b>"],
    ["<i>italic</i>", "<i>italic</i>"],
    ["<u>underline</u>", "<u>underline</u>"],
    [
      "A {{c1::<b>cherry red spot</b>::fundoscopic finding}} is characteristic",
      "A {{c1::<b>cherry red spot</b>::fundoscopic finding}} is characteristic",
    ],
    ['<font color="#8b8787">Antipsychotics</font>', "Antipsychotics"],
    [
      '<span style="background-color: rgb(251, 250, 248); color: rgb(14, 14, 14);">Ketoconazole 2% shampoo</span>',
      "Ketoconazole 2% shampoo",
    ],
    ["foo&nbsp;bar", "foo bar"],
    ["a&amp;b", "a&b"],
    ["&lt;tag&gt;", "<tag>"],
    ["she said &quot;hi&quot;", 'she said "hi"'],
    ['<img src="paste-13769665151563.jpg">', "[image: paste-13769665151563.jpg]"],
    ['<img alt="Red Eye Roundup" src="064_ro0319_f4-4.jpg">', "[image: 064_ro0319_f4-4.jpg]"],
    ['<img src="https://example.com/assets/img.png">', "[image: img.png]"],
    ['<img src="diagram.png" />', "[image: diagram.png]"],
    ['<img src="a.jpg"><img src="b.jpg">', "[image: a.jpg] [image: b.jpg]"],
    ["<pre><code>def f(): pass</code></pre>", "<code>def f(): pass</code>"],
    ["foo   bar\n\nbaz", "foo bar baz"],
    [
      "Uveitis<div><br></div><div>Acute closed-angle glaucoma</div>" +
        "<div><br></div><div>Corneal ulcer</div><div><br></div>" +
        '<div><br></div><div><img src="paste-13769665151563.jpg"></div>',
      "Uveitis Acute closed-angle glaucoma Corneal ulcer [image: paste-13769665151563.jpg]",
    ],
    [null, null],
    [123, 123],
  ])("%j", (raw, expected) => {
    expect(cleanFieldHtml(raw)).toEqual(expected);
  });
});

describe("formatNoteClean", () => {
  it("strips HTML and drops empty fields", () => {
    const out = formatNoteClean({
      noteId: 101,
      modelName: "Basic (with source and explanation)",
      tags: ["Year5::GEMDeck"],
      fields: {
        Front: { value: "What are three causes of a <u>red eye</u>?", order: 0 },
        Back: { value: "Uveitis<div><br></div><div>Glaucoma</div>", order: 1 },
        Explanation: { value: "", order: 2 },
        Source: { value: "", order: 3 },
      },
    });
    expect(out).toEqual({
      noteId: 101,
      modelName: "Basic (with source and explanation)",
      tags: ["Year5::GEMDeck"],
      fields: new Map([
        ["Front", "What are three causes of a <u>red eye</u>?"],
        ["Back", "Uveitis Glaucoma"],
      ]),
    });
  });

  it("collapses Image Occlusion to a placeholder", () => {
    const out = formatNoteClean({
      noteId: 1772043786412,
      modelName: "Image Occlusion Enhanced",
      tags: [],
      fields: { Image: { value: '<img src="x.jpg" />', order: 2 } },
    });
    expect(out.fields).toEqual(new Map([["Image", "[image-occlusion]"]]));
  });

  it("defaults a missing model and fields", () => {
    expect(formatNoteClean({ noteId: 103, tags: ["minimal"] })).toEqual({
      noteId: 103,
      modelName: "UnknownModel",
      fields: new Map(),
      tags: ["minimal"],
    });
  });
});

describe("frontPreview", () => {
  it("uses Front, else the order-0 field, and truncates by code point", () => {
    expect(frontPreview({ fields: { Front: { value: "<b>Q</b>", order: 1 } } })).toBe("<b>Q</b>");
    expect(frontPreview({ fields: { Text: { value: "cloze", order: 0 } } })).toBe("cloze");
    expect(frontPreview({ fields: { Front: { value: "x".repeat(100), order: 0 } } })).toBe(
      "x".repeat(80) + "…",
    );
    expect(frontPreview({ modelName: "Image Occlusion", fields: {} })).toBe("[image-occlusion]");
    expect(frontPreview({})).toBe("");
  });
});

describe("small helpers", () => {
  it("deckClause, ease, cardHeader", () => {
    expect(deckClause("My Deck")).toBe('"deck:My Deck"');
    expect(ease({ factor: 2500 })).toBe(2.5);
    expect(ease({})).toBe(0);
    expect(cardHeader({ cardId: 1, note: 2, deckName: "D" })).toEqual({ cardId: 1, noteId: 2, deck: "D" });
    expect(cardHeader({})).toEqual({ cardId: null, noteId: null, deck: null });
  });
});

describe("processFieldContent", () => {
  it.each<[unknown, unknown]>([
    ["Hello world", "Hello world"],
    ["Equation: <math>e=mc^2</math>", "Equation: \\(e=mc^2\\)"],
    ["Use `variable_name` here.", "Use <code>variable_name</code> here."],
    ["```\ncode line 1\ncode line 2\n```", "<pre><code>code line 1\ncode line 2\n</code></pre>"],
    [
      "```python\ndef test():\n  pass\n```",
      '<pre><code class="language-python">def test():\n  pass\n</code></pre>',
    ],
    [
      "Text `code` and <math>math</math> and ```js\nconsole.log('hi');\n```",
      "Text <code>code</code> and \\(math\\) and <pre><code class=\"language-js\">console.log('hi');\n</code></pre>",
    ],
    [123, 123],
    [null, null],
    [["list"], ["list"]],
  ])("%j", (input, expected) => {
    expect(processFieldContent(input)).toEqual(expected);
  });
});

describe("buildNotePayload", () => {
  it("converts fields, defaults tags and adds pictures only when given", () => {
    expect(buildNotePayload("D", "Basic", { Front: "`x`" })).toEqual({
      deckName: "D",
      modelName: "Basic",
      fields: { Front: "<code>x</code>" },
      tags: [],
      options: { allowDuplicate: false, duplicateScope: "deck" },
    });
    const picture = [{ url: "https://x/a.png", filename: "a.png", fields: ["Back"] }];
    expect(buildNotePayload("D", "Basic", {}, ["t"], picture)).toMatchObject({ tags: ["t"], picture });
    expect(buildNotePayload("D", "Basic", {}, null, [])).not.toHaveProperty("picture");
  });
});
