/**
 * Image occlusion tools (Node only): preview_image_occlusion and
 * add_image_occlusion, the Occlusion field format, the painted image, and
 * the native Occlusion field shown raw by search_notes / inspect_cards.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { describe, expect, it } from "vitest";

import { decodeImage, type Raster } from "../src/image.js";
import {
  escapeIoValue,
  ioNumber,
  occlusionField,
  planOcclusion,
} from "../src/tools/occlusion.js";
import { ankiError, connectServer, fakeAnki, type AnkiCall } from "./helpers.js";

const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));
const BRAIN = fixture("brain.png");

/** The by-eye boxes for four tested labels on brain.png (1242x770). */
const TESTED = [
  { label: "CN I", box: [865, 80, 1065, 100] },
  { label: "CN II", box: [865, 155, 1037, 177] },
  { label: "CN VII", box: [865, 459, 1057, 481] },
  { label: "Medulla", box: [31, 548, 104, 570] },
];
/** "Longitudinal cerebral fissure", painted out. */
const REMOVED = [[27, 96, 276, 119]];

const BRAIN_OCCLUSION =
  "{{c1::image-occlusion:rect:left=.694:top=.1:width=.1659:height=.0338:oi=1}}<br>" +
  "{{c2::image-occlusion:rect:left=.694:top=.1974:width=.1433:height=.0364:oi=1}}<br>" +
  "{{c3::image-occlusion:rect:left=.694:top=.5922:width=.1594:height=.0364:oi=1}}<br>" +
  "{{c4::image-occlusion:rect:left=.0225:top=.7078:width=.0636:height=.0364:oi=1}}<br>";

function pixel(r: Raster, x: number, y: number): number[] {
  const i = (y * r.width + x) * 4;
  return [...r.data.slice(i, i + 4)];
}

function imageOf(result: CallToolResult): Promise<Raster> {
  const block = result.content.find((c) => c.type === "image");
  if (block === undefined || block.type !== "image") throw new Error("no image block");
  expect(block.mimeType).toBe("image/png");
  return decodeImage(Buffer.from(block.data, "base64"));
}

function textOf(result: CallToolResult): string {
  const block = result.content.find((c) => c.type === "text");
  return block !== undefined && block.type === "text" ? block.text : "";
}

/** A fake AnkiConnect that accepts the note and reports `cards` cards. */
function ioAnki(cards: number) {
  let stored = "";
  return fakeAnki({
    addNote: (params: { note: { fields: Record<string, string> } }) => {
      stored = params.note.fields.Occlusion;
      return 1700000000001;
    },
    notesInfo: () => [
      { noteId: 1700000000001, modelName: "Image Occlusion", fields: { Occlusion: { value: stored, order: 0 } } },
    ],
    findCards: Array.from({ length: cards }, (_, i) => 900 + i),
  });
}

describe("the Occlusion field", () => {
  it("formats numbers as Anki does: 4 decimals, no leading zero", () => {
    expect(ioNumber(0.1)).toBe(".1");
    expect(ioNumber(40 / 300)).toBe(".1333");
    expect(ioNumber(0.66666)).toBe(".6667");
    expect(ioNumber(0)).toBe("0");
    expect(ioNumber(1)).toBe("1");
  });

  it("escapes backslash and colon in values", () => {
    expect(escapeIoValue("a:b\\c")).toBe("a\\:b\\\\c");
  });

  it("builds one cloze per mask, groups sharing a card", () => {
    const plan = planOcclusion(
      400,
      300,
      [
        { label: "a", box: [40, 40, 140, 100] },
        { label: "b", box: [220, 40, 280, 80], group: 7 },
        { label: "c", box: [100, 180, 200, 260], group: 7 },
      ],
      [],
      0,
    );
    expect(plan.cards).toBe(2);
    expect(occlusionField(plan, true)).toBe(
      "{{c1::image-occlusion:rect:left=.1:top=.1333:width=.25:height=.2:oi=1}}<br>" +
        "{{c2::image-occlusion:rect:left=.55:top=.1333:width=.15:height=.1333:oi=1}}<br>" +
        "{{c2::image-occlusion:rect:left=.25:top=.6:width=.25:height=.2667:oi=1}}<br>",
    );
    expect(occlusionField(plan, false)).toBe(
      "{{c1::image-occlusion:rect:left=.1:top=.1333:width=.25:height=.2}}<br>" +
        "{{c2::image-occlusion:rect:left=.55:top=.1333:width=.15:height=.1333}}<br>" +
        "{{c2::image-occlusion:rect:left=.25:top=.6:width=.25:height=.2667}}<br>",
    );
  });

  it("pads boxes and clips them to the image", () => {
    const plan = planOcclusion(100, 50, [{ label: "edge", box: [1, 1, 99, 49] }], [], 3);
    expect(plan.masks[0].box).toEqual([0, 0, 100, 50]);
    expect(occlusionField(plan, true)).toBe(
      "{{c1::image-occlusion:rect:left=0:top=0:width=1:height=1:oi=1}}<br>",
    );
  });

  it("rejects inverted and off-image boxes", () => {
    expect(() => planOcclusion(100, 50, [{ label: "x", box: [50, 10, 40, 20] }], [], 0)).toThrow(
      "tested 'x': box [50, 10, 40, 20] needs x1 > x0 and y1 > y0",
    );
    expect(() => planOcclusion(100, 50, [], [[200, 10, 240, 20]], 0)).toThrow(
      "removed box 1: box [200, 10, 240, 20] is outside the 100x50 image",
    );
  });
});

describe("preview_image_occlusion", () => {
  it("with empty lists reports the size and returns the image unchanged", async () => {
    const { call } = await connectServer();
    const result = await call("preview_image_occlusion", { image: { path: BRAIN }, tested: [] });
    expect(textOf(result)).toContain("Image size: 1242x770 px");
    const original = await decodeImage(readFileSync(BRAIN));
    expect(Buffer.from((await imageOf(result)).data).equals(Buffer.from(original.data))).toBe(true);
  });

  it("paints removed boxes white and outlines tested boxes", async () => {
    const { call } = await connectServer();
    const result = await call("preview_image_occlusion", {
      image: { path: BRAIN },
      tested: TESTED,
      removed: REMOVED,
    });
    expect(textOf(result)).toContain("4 card(s); boxes after pad=3: c1 CN I [862,77,1068,103]");
    const img = await imageOf(result);
    expect(pixel(img, 100, 107)).toEqual([255, 255, 255, 255]); // inside the removed label
    expect(pixel(img, 1067, 90)).toEqual([214, 39, 40, 255]); // CN I outline, right edge
    expect(pixel(img, 1039, 170)).toEqual([31, 119, 180, 255]); // CN II outline
  });

  it("decodes JPEG and WebP from base64 data", async () => {
    const { call } = await connectServer();
    for (const name of ["tiny.jpg", "tiny.webp"]) {
      const data = readFileSync(fixture(name)).toString("base64");
      const result = await call("preview_image_occlusion", { image: { data }, tested: [] });
      expect(textOf(result), name).toContain("Image size: 6x4 px");
      expect(pixel(await imageOf(result), 2, 2)[1], name).toBeGreaterThan(150);
    }
  });

  it("errors are SYSTEM_ERROR strings", async () => {
    const { call } = await connectServer();
    const none = await call("preview_image_occlusion", { image: {}, tested: [] });
    expect(textOf(none)).toContain("image needs exactly one of path, data or url");
    const junk = Buffer.from("not an image").toString("base64");
    const bad = await call("preview_image_occlusion", { image: { data: junk }, tested: [] });
    expect(textOf(bad)).toContain("SYSTEM_ERROR");
    expect(textOf(bad)).toContain("unsupported image format");
  });
});

describe("add_image_occlusion", () => {
  const args = {
    image: { path: BRAIN },
    tested: TESTED,
    removed: REMOVED,
    deck: "Anatomy",
    tags: ["neuro"],
    header: "Cranial nerves",
  };

  it("adds one native note with the exact Occlusion field and a painted image", async () => {
    const anki = ioAnki(4);
    const { text } = await connectServer(anki);
    const result = await text("add_image_occlusion", args);
    expect(result).toContain("Added Image Occlusion note 1700000000001 to deck 'Anatomy' with 4 card(s).");
    expect(result).not.toContain("WARNING");

    const note = (anki.callsOf("addNote")[0] as AnkiCall).params.note as Record<string, never>;
    expect(note.modelName).toBe("Image Occlusion");
    expect(note.deckName).toBe("Anatomy");
    expect(note.tags).toEqual(["neuro"]);
    expect(note.fields).toEqual({
      Occlusion: BRAIN_OCCLUSION,
      Image: "",
      Header: "Cranial nerves",
      "Back Extra": "",
      Comments: "c1: CN I<br>c2: CN II<br>c3: CN VII<br>c4: Medulla",
    });
    const [picture] = note.picture as { data: string; filename: string; fields: string[] }[];
    expect(picture.fields).toEqual(["Image"]);
    expect(picture.filename).toMatch(/^image-occlusion-[0-9a-f]{16}\.png$/);

    const original = await decodeImage(readFileSync(BRAIN));
    const painted = await decodeImage(Buffer.from(picture.data, "base64"));
    expect([painted.width, painted.height]).toEqual([1242, 770]);
    // The removed box (padded by 3) is white; everything else is untouched.
    for (let y = 0; y < 770; y++) {
      for (let x = 0; x < 1242; x++) {
        const inside = x >= 24 && x < 279 && y >= 93 && y < 122;
        const want = inside ? [255, 255, 255, 255] : pixel(original, x, y);
        const got = pixel(painted, x, y);
        if (got.join() !== want.join()) throw new Error(`pixel ${x},${y}: ${got} != ${want}`);
      }
    }
    expect(anki.callsOf("findCards")[0].params).toEqual({ query: "nid:1700000000001" });
  });

  it("expects one card per distinct group", async () => {
    const grouped = [...TESTED.slice(0, 2).map((t) => ({ ...t, group: 1 })), ...TESTED.slice(2)];
    const anki = ioAnki(3);
    const { text } = await connectServer(anki);
    const result = await text("add_image_occlusion", { ...args, tested: grouped });
    expect(result).toContain("with 3 card(s)");
    expect(result).not.toContain("WARNING");
    const fields = (anki.callsOf("addNote")[0].params.note as { fields: Record<string, string> }).fields;
    expect(fields.Occlusion.match(/\{\{c1::/g)).toHaveLength(2);
    expect(fields.Comments).toBe("c1: CN I + CN II<br>c2: CN VII<br>c3: Medulla");
  });

  it("warns when the card count does not match", async () => {
    const { text } = await connectServer(ioAnki(3));
    expect(await text("add_image_occlusion", args)).toContain(
      "WARNING: expected 4 card(s), one per distinct group, but the note has 3.",
    );
  });

  it("hide_all_guess_one=false drops oi=1", async () => {
    const anki = ioAnki(4);
    const { text } = await connectServer(anki);
    await text("add_image_occlusion", { ...args, hide_all_guess_one: false });
    const fields = (anki.callsOf("addNote")[0].params.note as { fields: Record<string, string> }).fields;
    expect(fields.Occlusion).toBe(BRAIN_OCCLUSION.replaceAll(":oi=1", ""));
  });

  it("explains a missing note type", async () => {
    const anki = fakeAnki({
      addNote: () => {
        throw ankiError("model was not found: Image Occlusion");
      },
    });
    const { text } = await connectServer(anki);
    const result = await text("add_image_occlusion", args);
    expect(result).toMatch(/^SYSTEM_ERROR: The note type 'Image Occlusion' was not found/);
  });

  it("refuses an empty tested list without calling Anki", async () => {
    const anki = fakeAnki();
    const { text } = await connectServer(anki);
    expect(await text("add_image_occlusion", { ...args, tested: [] })).toContain(
      "tested is empty",
    );
    expect(anki.calls).toHaveLength(0);
  });

  it("is ADDITIVE; the preview is READ_ONLY", async () => {
    const { client } = await connectServer();
    const tools = new Map((await client.listTools()).tools.map((t) => [t.name, t]));
    expect(tools.get("add_image_occlusion")?.annotations?.readOnlyHint).toBe(false);
    expect(tools.get("add_image_occlusion")?.annotations?.destructiveHint).toBe(false);
    expect(tools.get("preview_image_occlusion")?.annotations?.readOnlyHint).toBe(true);
  });
});

describe("native Image Occlusion notes are shown raw", () => {
  const OCCLUSION = "{{c1::image-occlusion:rect:left=.1:top=.2:width=.3:height=.4:oi=1}}<br>";
  const NOTE = {
    noteId: 300,
    modelName: "Image Occlusion",
    tags: [],
    fields: {
      Occlusion: { value: OCCLUSION, order: 0 },
      Image: { value: '<img src="io.png">', order: 1 },
      Header: { value: "", order: 2 },
      "Back Extra": { value: "", order: 3 },
      Comments: { value: "c1: CN I", order: 4 },
    },
  };
  const EXPECTED = { Occlusion: OCCLUSION, Image: "[image: io.png]", Comments: "c1: CN I" };

  it("in search_notes", async () => {
    const { text } = await connectServer(fakeAnki({ findNotes: [300], notesInfo: [NOTE] }));
    const note = JSON.parse(
      await text("search_notes", { query: "nid:300", return_card_content: true }),
    ).notes[0];
    expect(note.fields).toEqual(EXPECTED);
  });

  it("in inspect_cards", async () => {
    const anki = fakeAnki({
      cardsInfo: [{ cardId: 900, note: 300, deckName: "D", modelName: "Image Occlusion" }],
      areSuspended: [false],
      notesInfo: [NOTE],
    });
    const { text } = await connectServer(anki);
    const card = JSON.parse(
      await text("inspect_cards", { card_ids: [900], properties: ["fields"] }),
    ).cards[0];
    expect(card.fields).toEqual(EXPECTED);
  });
});
