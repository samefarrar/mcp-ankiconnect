/** Port of tests/test_server.py (tools and private helpers of server.py). */
import { describe, expect, it, vi } from "vitest";

import {
  buildExampleQuery,
  formatCardsForLlm,
  formatExampleNotes,
  formatSearchResults,
} from "../src/tools/core.js";
import { ankiError, connectServer, fakeAnki, refused } from "./helpers.js";

const BASIC_NOTES = [
  {
    noteId: 101,
    modelName: "Basic",
    tags: ["tag1"],
    fields: {
      Front: { value: "Q1 <pre><code>code</code></pre>", order: 0 },
      Back: { value: "A1", order: 1 },
    },
  },
  {
    noteId: 102,
    modelName: "Cloze",
    tags: ["tag2"],
    fields: {
      Text: { value: "Cloze {{c1::text}}", order: 0 },
      Extra: { value: "Extra info", order: 1 },
    },
  },
];

function expectConnectionError(text: string, detail?: string): void {
  expect(text).toContain("SYSTEM_ERROR: Cannot connect to Anki.");
  if (detail) expect(text).toContain(detail);
}

describe("num_cards_due_today", () => {
  it("counts with and without a deck", async () => {
    const anki = fakeAnki({ findCards: [101, 102, 103] });
    const { text } = await connectServer(anki);
    expect(await text("num_cards_due_today")).toBe(
      "There are 3 cards due today across all decks.",
    );
    expect(anki.callsOf("findCards")[0].params).toEqual({ query: "is:due -is:suspended" });

    anki.handlers.findCards = [101];
    expect(await text("num_cards_due_today", { deck: "TestDeck" })).toBe(
      "There are 1 cards due today in deck 'TestDeck'.",
    );
    expect(anki.callsOf("findCards")[1].params).toEqual({
      query: 'is:due -is:suspended "deck:TestDeck"',
    });
  });

  it("reports a connection error", async () => {
    const anki = fakeAnki({
      findCards: () => {
        throw refused();
      },
    });
    const { text } = await connectServer(anki);
    const result = await text("num_cards_due_today", { deck: "TestDeck" });
    expectConnectionError(result);
    expect(result).toContain("Please inform the user");
  });

  it("returns structuredContent {result}", async () => {
    const { call } = await connectServer(fakeAnki({ findCards: [1] }));
    const result = await call("num_cards_due_today");
    expect(result.structuredContent).toEqual({
      result: "There are 1 cards due today across all decks.",
    });
  });
});

describe("list_decks_and_notes", () => {
  it("lists filtered decks and note types", async () => {
    const anki = fakeAnki({
      deckNames: ["Default", "Test Deck", "AnKing::Step1"],
      modelNames: ["Basic", "Cloze", "#AK_Step1_v12"],
      modelFieldNames: ({ modelName }: { modelName: string }) =>
        modelName === "Basic" ? ["Front", "Back"] : ["Text", "Back Extra"],
    });
    const { text } = await connectServer(anki);
    const result = await text("list_decks_and_notes");
    expect(result).toContain("You have 2 filtered decks: Default, Test Deck");
    expect(result).toContain("Your filtered note types and their fields are:");
    expect(result).toContain('- Basic: { "Front": "string", "Back": "string" }');
    expect(result).toContain('- Cloze: { "Text": "string", "Back Extra": "string" }');
    expect(result).not.toContain("#AK_Step1_v12");
    expect(anki.callsOf("modelFieldNames").map((c) => c.params.modelName)).toEqual([
      "Basic",
      "Cloze",
    ]);
  });

  it("skips a model whose fields cannot be read", async () => {
    const anki = fakeAnki({
      deckNames: ["Default"],
      modelNames: ["Basic", "Broken"],
      modelFieldNames: ({ modelName }: { modelName: string }) => {
        if (modelName === "Broken") throw ankiError("model not found");
        return ["Front"];
      },
    });
    const { text } = await connectServer(anki);
    const result = await text("list_decks_and_notes");
    expect(result).toContain("- Basic:");
    expect(result).not.toContain("Broken");
  });

  it("says so when nothing is left after filtering", async () => {
    const anki = fakeAnki({ deckNames: ["AnKing"], modelNames: [] });
    const { text } = await connectServer(anki);
    expect(await text("list_decks_and_notes")).toBe(
      "No filtered decks found.\n\nNo filtered note types found.",
    );
  });

  it("reports a connection error and stops", async () => {
    const anki = fakeAnki({
      deckNames: () => {
        throw refused();
      },
    });
    const { text } = await connectServer(anki);
    expectConnectionError(await text("list_decks_and_notes"));
    expect(anki.callsOf("modelNames")).toHaveLength(0);
  });
});

describe("get_examples", () => {
  it("builds the query, formats notes and prefixes the guidelines", async () => {
    const anki = fakeAnki({ findNotes: [101, 102], notesInfo: BASIC_NOTES });
    const { text } = await connectServer(anki);
    const result = await text("get_examples", { limit: 2, sample: "recent", deck: "MyDeck" });

    // sort: directives are not valid in AnkiConnect findNotes
    expect(anki.callsOf("findNotes")).toHaveLength(1);
    expect(anki.callsOf("findNotes")[0].params).toEqual({
      query: '-is:suspended -note:*AnKing* -note:*#AK_* -note:*!AK_* "deck:MyDeck" added:7',
    });
    expect(anki.callsOf("notesInfo")[0].params).toEqual({ notes: [101, 102] });
    expect(result).toContain("Here are some examples based on your criteria:\n[");
    expect(result).toContain('"modelName": "Basic"');
    expect(result).toContain('"Front": "Q1 <code>code</code>"');
    expect(result).toContain('"Back": "A1"');
    expect(result).toContain('"Text": "Cloze {{c1::text}}"');
    // compact JSON: tags on the same line
    expect(result).toContain('"tags": ["tag1"]');
    expect(result).toContain('"tags": ["tag2"]');
  });

  it("samples at random when there are more notes than the limit", async () => {
    const spy = vi.spyOn(Math, "random").mockReturnValue(0);
    const anki = fakeAnki({ findNotes: [1, 2, 3, 4], notesInfo: [] });
    const { text } = await connectServer(anki);
    await text("get_examples", { limit: 2 });
    expect(anki.callsOf("notesInfo")[0].params.notes).toHaveLength(2);
    spy.mockRestore();
  });

  it("takes the first notes for non-random samples", async () => {
    const anki = fakeAnki({ findNotes: [1, 2, 3, 4], notesInfo: [] });
    const { text } = await connectServer(anki);
    await text("get_examples", { limit: 2, sample: "mature" });
    expect(anki.callsOf("notesInfo")[0].params.notes).toEqual([1, 2]);
  });

  it("says when nothing matches", async () => {
    const { text } = await connectServer(fakeAnki({ findNotes: [] }));
    expect(await text("get_examples")).toBe(
      "No example notes found matching criteria (Sample: random, Deck: Any).",
    );
  });

  it("rejects a bad sample and a zero limit", async () => {
    const { call } = await connectServer(fakeAnki({ findNotes: [] }));
    expect((await call("get_examples", { sample: "bogus" })).isError).toBe(true);
    expect((await call("get_examples", { limit: 0 })).isError).toBe(true);
  });

  it("reports a connection error", async () => {
    const anki = fakeAnki({
      findNotes: () => {
        throw refused();
      },
    });
    const { text } = await connectServer(anki);
    expectConnectionError(await text("get_examples", { limit: 1 }));
    expect(anki.callsOf("notesInfo")).toHaveLength(0);
  });
});

describe("fetch_due_cards_for_review", () => {
  it("formats the first cards into the review prompt", async () => {
    const anki = fakeAnki({
      findCards: [201, 202],
      cardsInfo: [
        {
          cardId: 201,
          note: 101,
          deckName: "Default",
          fieldOrder: 0,
          fields: {
            Front: { value: "Question 1", order: 0 },
            Back: { value: "Answer 1", order: 1 },
            Source: { value: "Book A", order: 2 },
          },
        },
      ],
    });
    const { text } = await connectServer(anki);
    const result = await text("fetch_due_cards_for_review", { limit: 1, today_only: true });
    expect(anki.callsOf("findCards")[0].params).toEqual({ query: "is:due -is:suspended" });
    expect(anki.callsOf("cardsInfo")[0].params).toEqual({ cards: [201] });
    expect(result).toContain('<card id="201">');
    expect(result).toContain("<question><front>Question 1</front></question>");
    expect(result).toContain("<answer><back>Answer 1</back> <source>Book A</source></answer>");
    expect(result).not.toContain("{{flashcards}}");
  });

  it("does not treat $ in card text as a replacement pattern", async () => {
    const anki = fakeAnki({
      findCards: [1],
      cardsInfo: [
        { cardId: 1, fieldOrder: 0, fields: { Front: { value: "costs $& and $1", order: 0 } } },
      ],
    });
    const { text } = await connectServer(anki);
    expect(await text("fetch_due_cards_for_review")).toContain("costs $& and $1");
  });

  it("looks ahead when today_only is false", async () => {
    const anki = fakeAnki({ findCards: [] });
    const { text } = await connectServer(anki);
    expect(
      await text("fetch_due_cards_for_review", { deck: "D", today_only: false }),
    ).toBe("No cards found due within the next 5 days in deck 'D'.");
    expect(anki.callsOf("findCards")[0].params).toEqual({
      query: 'is:due -is:suspended prop:due<=5 "deck:D"',
    });
    expect(anki.callsOf("cardsInfo")).toHaveLength(0);
  });

  it("says when nothing is due today", async () => {
    const { text } = await connectServer(fakeAnki({ findCards: [] }));
    expect(await text("fetch_due_cards_for_review")).toBe("No cards found due today.");
  });

  it("reports a connection error", async () => {
    const anki = fakeAnki({
      findCards: () => {
        throw refused();
      },
    });
    const { text } = await connectServer(anki);
    expectConnectionError(await text("fetch_due_cards_for_review", { limit: 1 }));
    expect(anki.callsOf("cardsInfo")).toHaveLength(0);
  });
});

describe("submit_reviews", () => {
  it("maps ratings to ease and reports success", async () => {
    const anki = fakeAnki({ answerCards: [true, true] });
    const { text } = await connectServer(anki);
    const result = await text("submit_reviews", {
      reviews: [
        { card_id: 301, rating: "good" },
        { card_id: 302, rating: "wrong" },
      ],
    });
    expect(anki.callsOf("answerCards")[0].params).toEqual({
      answers: [
        { cardId: 301, ease: 3 },
        { cardId: 302, ease: 1 },
      ],
    });
    expect(result).toContain("Review submission summary: 2 successful, 0 failed.");
    expect(result).toContain("Card 301: Marked as 'good' successfully.");
    expect(result).toContain("Card 302: Marked as 'wrong' successfully.");
  });

  it("reports a partial failure", async () => {
    const anki = fakeAnki({ answerCards: [true, false] });
    const { text } = await connectServer(anki);
    const result = await text("submit_reviews", {
      reviews: [
        { card_id: 301, rating: "easy" },
        { card_id: 302, rating: "hard" },
      ],
    });
    expect(anki.callsOf("answerCards")[0].params.answers).toEqual([
      { cardId: 301, ease: 4 },
      { cardId: 302, ease: 2 },
    ]);
    expect(result).toContain("Review submission summary: 1 successful, 1 failed.");
    expect(result).toContain("Card 302: Failed to mark as 'hard'.");
  });

  it("counts a short reply as failures", async () => {
    const { text } = await connectServer(fakeAnki({ answerCards: [true] }));
    const result = await text("submit_reviews", {
      reviews: [
        { card_id: 1, rating: "good" },
        { card_id: 2, rating: "good" },
      ],
    });
    expect(result).toContain("1 successful, 1 failed.");
  });

  it("returns a message for an empty list", async () => {
    const anki = fakeAnki();
    const { text } = await connectServer(anki);
    expect(await text("submit_reviews", { reviews: [] })).toBe("No reviews provided to submit.");
    expect(anki.calls).toHaveLength(0);
  });

  it("rejects an invalid rating without calling Anki", async () => {
    const anki = fakeAnki({ answerCards: [] });
    const { call } = await connectServer(anki);
    // 'okay' fails the schema before the tool runs, as with pydantic.
    expect((await call("submit_reviews", { reviews: [{ card_id: 301, rating: "okay" }] })).isError)
      .toBe(true);
    expect(anki.callsOf("answerCards")).toHaveLength(0);
  });

  it("reports an invalid rating and card id in the tool's own words", async () => {
    // A rating sent where the card id belongs passes the schema's union.
    const anki = fakeAnki({ answerCards: [] });
    const { text } = await connectServer(anki);
    const result = await text("submit_reviews", {
      reviews: [{ card_id: "good", rating: 3 }, { card_id: 5, rating: 9 }],
    });
    expect(result).toContain("SYSTEM_ERROR: Could not submit reviews due to validation errors:");
    expect(result).toContain(
      "Invalid card_id 'good' in review: {'card_id': 'good', 'rating': 3}. Must be an integer.",
    );
    expect(result).toContain(
      "Invalid rating '9' for card_id 5. Must be one of: ['wrong', 'hard', 'good', 'easy'].",
    );
    expect(anki.callsOf("answerCards")).toHaveLength(0);
  });

  it("accepts the reviews list sent as a JSON string", async () => {
    const anki = fakeAnki({ answerCards: [true] });
    const { text } = await connectServer(anki);
    const result = await text("submit_reviews", {
      reviews: JSON.stringify([{ card_id: 1, rating: "good" }]),
    });
    expect(result).toContain("1 successful, 0 failed.");
  });

  it("reports a connection error", async () => {
    const anki = fakeAnki({
      answerCards: () => {
        throw refused();
      },
    });
    const { text } = await connectServer(anki);
    expectConnectionError(
      await text("submit_reviews", { reviews: [{ card_id: 301, rating: "good" }] }),
    );
  });
});

describe("add_note", () => {
  it("converts fields and sends the payload", async () => {
    const anki = fakeAnki({ addNote: 1234567890 });
    const { text } = await connectServer(anki);
    const result = await text("add_note", {
      deckName: "MyDeck",
      modelName: "Basic",
      fields: {
        Front: "Question `code` here",
        Back: "Answer <math>e=mc^2</math>",
        Code: "```python\ndef hello():\n  print('hi')\n```",
      },
      tags: ["test", "math", "code"],
    });
    expect(anki.callsOf("addNote")[0].params).toEqual({
      note: {
        deckName: "MyDeck",
        modelName: "Basic",
        fields: {
          Front: "Question <code>code</code> here",
          Back: "Answer \\(e=mc^2\\)",
          Code: "<pre><code class=\"language-python\">def hello():\n  print('hi')\n</code></pre>",
        },
        tags: ["test", "math", "code"],
        options: { allowDuplicate: false, duplicateScope: "deck" },
      },
    });
    expect(result).toBe("Successfully created note with ID: 1234567890 in deck 'MyDeck'.");
  });

  it("reports a connection error", async () => {
    const anki = fakeAnki({
      addNote: () => {
        throw refused();
      },
    });
    const { text } = await connectServer(anki);
    expectConnectionError(
      await text("add_note", { deckName: "D", modelName: "Basic", fields: { Front: "Q" } }),
    );
  });

  it("reports an Anki API error", async () => {
    const anki = fakeAnki({
      addNote: () => {
        throw ankiError("Model not found");
      },
    });
    const { text } = await connectServer(anki);
    const result = await text("add_note", {
      deckName: "D",
      modelName: "Nope",
      fields: { Front: "Q" },
    });
    expect(result).toContain("SYSTEM_ERROR: An error occurred communicating with Anki:");
    expect(result).toContain("Model not found");
  });

  it("attaches pictures by url, data and path", async () => {
    const anki = fakeAnki({ addNote: 9876543210 });
    const { text } = await connectServer(anki);
    const pictures = [
      { url: "https://example.com/cat.jpg", filename: "cat.jpg", fields: ["Back"] },
      { data: "iVBORw0KGgo=", filename: "d.png", fields: ["Front"] },
      { path: "/home/user/screenshots/diagram.png", filename: "diagram.png", fields: ["Back"] },
    ];
    const result = await text("add_note", {
      deckName: "MyDeck",
      modelName: "Basic",
      fields: { Front: "What animal is this?", Back: "A cat" },
      tags: ["animals"],
      picture: pictures,
    });
    const note = (anki.callsOf("addNote")[0].params as { note: Record<string, unknown> }).note;
    expect(note.picture).toEqual(pictures);
    expect(note.deckName).toBe("MyDeck");
    expect(result).toContain("Successfully created note with ID: 9876543210");
    expect(result).toContain("3 image(s) attached");
  });

  it("defaults tags to [] and omits picture when none is given", async () => {
    const anki = fakeAnki({ addNote: 3333333333 });
    const { text } = await connectServer(anki);
    const result = await text("add_note", {
      deckName: "Deck",
      modelName: "Basic",
      fields: { Front: "Q", Back: "A" },
    });
    const note = (anki.callsOf("addNote")[0].params as { note: Record<string, unknown> }).note;
    expect(note.tags).toEqual([]);
    expect("picture" in note).toBe(false);
    expect(result).not.toContain("image(s) attached");
    expect(result).toContain("Successfully created note");
  });

  it("returns a SYSTEM_ERROR when Anki gives no note id", async () => {
    const { text } = await connectServer(fakeAnki({ addNote: null }));
    expect(
      await text("add_note", { deckName: "D", modelName: "Basic", fields: { Front: "Q" } }),
    ).toBe(
      "SYSTEM_ERROR: Failed to add note to deck 'D'. " +
        "AnkiConnect did not return a note ID or indicated failure.",
    );
  });
});

describe("store_media_file", () => {
  it.each([
    ["url", { url: "https://example.com/cat.jpg" }, "cat_photo.jpg"],
    ["data", { data: "iVBORw0KGgoAAAANSUhEUg==" }, "diagram.png"],
    ["path", { path: "/home/user/screenshots/screenshot.png" }, "screenshot.png"],
  ])("stores a file from %s", async (_name, source, filename) => {
    const anki = fakeAnki({ storeMediaFile: filename });
    const { text } = await connectServer(anki);
    const result = await text("store_media_file", { filename, ...source });
    expect(anki.callsOf("storeMediaFile")[0].params).toEqual({ filename, ...source });
    expect(result).toContain(`Successfully stored media file as '${filename}'`);
    expect(result).toContain(`<img src="${filename}">`);
  });

  it("requires a source", async () => {
    const anki = fakeAnki();
    const { text } = await connectServer(anki);
    expect(await text("store_media_file", { filename: "orphan.jpg" })).toContain(
      "SYSTEM_ERROR: Must provide either 'url', 'data', or 'path'",
    );
    expect(anki.calls).toHaveLength(0);
  });

  it("reports when Anki stores nothing", async () => {
    const { text } = await connectServer(fakeAnki({ storeMediaFile: null }));
    expect(await text("store_media_file", { filename: "a.png", url: "http://x/a.png" })).toBe(
      "SYSTEM_ERROR: Failed to store media file 'a.png'.",
    );
  });

  it("reports a connection error", async () => {
    const anki = fakeAnki({
      storeMediaFile: () => {
        throw refused();
      },
    });
    const { text } = await connectServer(anki);
    expectConnectionError(
      await text("store_media_file", { filename: "t.jpg", url: "https://example.com/t.jpg" }),
    );
  });
});

describe("buildExampleQuery", () => {
  const prefix = ["-is:suspended", "-note:*AnKing*", "-note:*#AK_*", "-note:*!AK_*"];
  it.each<[string | null, string, string[]]>([
    [null, "random", ["is:review"]],
    ["MyDeck", "random", ['"deck:MyDeck"', "is:review"]],
    [null, "recent", ["added:7"]],
    ["Another Deck", "mature", ['"deck:Another Deck"', "prop:ivl>=21", "-is:learn"]],
    [null, "most_reviewed", ["prop:reps>10"]],
    [null, "best_performance", ["prop:lapses<3", "is:review"]],
    [null, "young", ["is:review", "prop:ivl<=7", "-is:learn"]],
  ])("deck=%s sample=%s", (deck, sample, parts) => {
    const query = buildExampleQuery(deck, sample);
    for (const part of [...prefix, ...parts]) expect(query).toContain(part);
    expect(query).not.toContain("sort:");
  });
});

describe("formatExampleNotes", () => {
  it("cleans content and drops noteId", () => {
    expect(
      formatExampleNotes([
        ...BASIC_NOTES.slice(0, 1),
        { noteId: 103, tags: ["minimal"] },
      ]),
    ).toEqual([
      { modelName: "Basic", fields: fieldMap({ Front: "Q1 <code>code</code>", Back: "A1" }), tags: ["tag1"] },
      { modelName: "UnknownModel", fields: fieldMap({}), tags: ["minimal"] },
    ]);
  });
});

describe("formatCardsForLlm", () => {
  it("builds question and answer by field order", () => {
    const cards = [
      {
        cardId: 201,
        note: 101,
        deckName: "Default",
        fieldOrder: 0,
        fields: {
          Front: { value: "Question 1", order: 0 },
          Back: { value: "Answer 1", order: 1 },
          Source: { value: "Book A", order: 2 },
        },
      },
      {
        cardId: 202,
        fieldOrder: 0,
        fields: {
          Text: { value: "Cloze {{c1::deletion}} here", order: 0 },
          Extra: { value: "Extra info", order: 1 },
        },
      },
      {
        cardId: 203,
        fieldOrder: 1,
        fields: {
          Front: { value: "Context", order: 0 },
          Back: { value: "Term", order: 1 },
          Definition: { value: "The definition", order: 2 },
        },
      },
      { cardId: 204, fieldOrder: 0, fields: {} },
    ];
    expect(formatCardsForLlm(cards)).toBe(
      '<card id="201">\n' +
        "  <question><front>Question 1</front></question>\n" +
        "  <answer><back>Answer 1</back> <source>Book A</source></answer>\n" +
        "</card>\n\n" +
        '<card id="202">\n' +
        "  <question><text>Cloze {{c1::deletion}} here</text></question>\n" +
        "  <answer><extra>Extra info</extra></answer>\n" +
        "</card>\n\n" +
        '<card id="203">\n' +
        "  <question><back>Term</back></question>\n" +
        "  <answer><front>Context</front> <definition>The definition</definition></answer>\n" +
        "</card>\n\n" +
        '<card id="204">\n' +
        "  <question><error>Question field not found</error></question>\n" +
        "  <answer><error>Answer fields not found</error></answer>\n" +
        "</card>",
    );
  });

  it("lower-cases tag names and replaces spaces", () => {
    expect(
      formatCardsForLlm([
        { cardId: 1, fieldOrder: 0, fields: { "Back Extra": { value: "x", order: 1 } } },
      ]),
    ).toContain("<back_extra>x</back_extra>");
  });
});

describe("search_notes", () => {
  const three = [
    {
      noteId: 101,
      modelName: "Basic",
      tags: ["spanish", "vocab"],
      fields: { Front: { value: "hola", order: 0 }, Back: { value: "hello", order: 1 } },
    },
    {
      noteId: 102,
      modelName: "Basic",
      tags: ["spanish"],
      fields: { Front: { value: "adios", order: 0 }, Back: { value: "goodbye", order: 1 } },
    },
    {
      noteId: 103,
      modelName: "Cloze",
      tags: [],
      fields: { Text: { value: "{{c1::gracias}} means thanks", order: 0 } },
    },
  ];

  it("returns ids and previews by default", async () => {
    const anki = fakeAnki({ findNotes: [101, 102, 103], notesInfo: three });
    const { text } = await connectServer(anki);
    const data = JSON.parse(await text("search_notes", { query: "deck:Spanish", limit: 10 }));
    expect(anki.callsOf("findNotes")[0].params).toEqual({ query: "deck:Spanish" });
    expect(anki.callsOf("notesInfo")[0].params).toEqual({ notes: [101, 102, 103] });
    expect(data.query).toBe("deck:Spanish");
    expect(data.total_found).toBe(3);
    expect(data.returned).toBe(3);
    expect(data.notes[0]).toEqual({
      noteId: 101,
      modelName: "Basic",
      tags: ["spanish", "vocab"],
      preview: "hola",
    });
    expect(data.notes[2].preview).toBe("{{c1::gracias}} means thanks");
  });

  it("returns cleaned fields when asked", async () => {
    const anki = fakeAnki({
      findNotes: [101],
      notesInfo: [
        {
          noteId: 101,
          modelName: "Basic",
          tags: ["spanish", "vocab"],
          fields: {
            Front: { value: "<div>hola</div>", order: 0 },
            Back: { value: "hello", order: 1 },
            Explanation: { value: "", order: 2 },
          },
        },
      ],
    });
    const { text } = await connectServer(anki);
    const note = JSON.parse(
      await text("search_notes", { query: "deck:Spanish", limit: 10, return_card_content: true }),
    ).notes[0];
    expect(note.fields).toEqual({ Front: "hola", Back: "hello" });
    expect("preview" in note).toBe(false);
  });

  it("gives Image Occlusion notes a fixed preview", async () => {
    const anki = fakeAnki({
      findNotes: [101],
      notesInfo: [
        {
          noteId: 101,
          modelName: "Image Occlusion Enhanced",
          tags: [],
          fields: {
            Image: { value: '<img src="x.jpg">', order: 2 },
            "Question Mask": { value: '<img src="x-Q.svg">', order: 3 },
          },
        },
      ],
    });
    const { text } = await connectServer(anki);
    expect(JSON.parse(await text("search_notes", { query: "*" })).notes[0].preview).toBe(
      "[image-occlusion]",
    );
  });

  it("truncates a long Front preview", async () => {
    const anki = fakeAnki({
      findNotes: [101],
      notesInfo: [
        { noteId: 101, modelName: "Basic", tags: [], fields: { Front: { value: "x".repeat(200), order: 0 } } },
      ],
    });
    const { text } = await connectServer(anki);
    const preview = JSON.parse(await text("search_notes", { query: "*" })).notes[0].preview;
    expect(preview.endsWith("…")).toBe(true);
    expect(Array.from(preview).length).toBeLessThanOrEqual(81);
  });

  it("returns a message when nothing matches, as Python's json.dumps would", async () => {
    const anki = fakeAnki({ findNotes: [] });
    const { text } = await connectServer(anki);
    const result = await text("search_notes", { query: "nonexistent:query" });
    expect(anki.callsOf("notesInfo")).toHaveLength(0);
    expect(result).toBe(
      '{"query": "nonexistent:query", "total_found": 0, "notes": [], ' +
        '"message": "No notes found matching the query."}',
    );
  });

  it("limits the notes fetched and says so", async () => {
    const anki = fakeAnki({ findNotes: [101, 102, 103, 104, 105], notesInfo: three.slice(0, 2) });
    const { text } = await connectServer(anki);
    const data = JSON.parse(await text("search_notes", { query: "is:review", limit: 2 }));
    expect(anki.callsOf("notesInfo")[0].params).toEqual({ notes: [101, 102] });
    expect(data.total_found).toBe(5);
    expect(data.returned).toBe(2);
    expect(data.message).toContain("Showing 2 of 5");
  });

  it("keeps non-ASCII text unescaped", async () => {
    const anki = fakeAnki({
      findNotes: [1],
      notesInfo: [{ noteId: 1, modelName: "Basic", tags: [], fields: { Front: { value: "café", order: 0 } } }],
    });
    const { text } = await connectServer(anki);
    expect(await text("search_notes", { query: "café" })).toContain('"preview": "café"');
  });

  it("passes a complex query through unchanged", async () => {
    const anki = fakeAnki({ findNotes: [101], notesInfo: three.slice(0, 1) });
    const { text } = await connectServer(anki);
    const query = "deck:Spanish tag:verb is:due prop:ivl>=7 -is:suspended";
    const data = JSON.parse(await text("search_notes", { query, limit: 20 }));
    expect(anki.callsOf("findNotes")[0].params).toEqual({ query });
    expect(data.query).toBe(query);
    expect(data.total_found).toBe(1);
  });

  it("rejects a limit above 100", async () => {
    const { call } = await connectServer(fakeAnki({ findNotes: [] }));
    expect((await call("search_notes", { query: "x", limit: 101 })).isError).toBe(true);
  });

  it("reports a connection error", async () => {
    const anki = fakeAnki({
      findNotes: () => {
        throw refused();
      },
    });
    const { text } = await connectServer(anki);
    expectConnectionError(await text("search_notes", { query: "deck:Test" }));
    expect(anki.callsOf("notesInfo")).toHaveLength(0);
  });
});

describe("formatSearchResults", () => {
  it("keeps noteId and cleans fields", () => {
    expect(
      formatSearchResults([
        BASIC_NOTES[0],
        { noteId: 103, tags: ["minimal"] },
      ]),
    ).toEqual([
      { noteId: 101, modelName: "Basic", fields: fieldMap({ Front: "Q1 <code>code</code>", Back: "A1" }), tags: ["tag1"] },
      { noteId: 103, modelName: "UnknownModel", fields: fieldMap({}), tags: ["minimal"] },
    ]);
  });
});

/** formatNoteClean keeps fields in a Map (field order, as in Python). */
function fieldMap(fields: Record<string, string>): Map<string, string> {
  return new Map(Object.entries(fields));
}
