/**
 * Render the README's image occlusion demo from test/fixtures/brain.png:
 * io-before.png (original), io-front.png (the CN VII question) and
 * io-back.png (its answer), drawn as Anki's reviewer draws a native note
 * with hide-all-guess-one: inactive masks light yellow, the active mask
 * red on the front and a red outline on the back, 1px borders.
 * Also io-preview.png, what preview_image_occlusion returns for these boxes.
 * Run with `node scripts/render_io_demo.mjs`.
 */
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { decodeImage, encodePng, fillBox, strokeBox, type Box, type Rgba } from "../src/image.js";
import { paintRemoved, planOcclusion, renderPreview } from "../src/tools/occlusion.js";

const TESTED = [
  { label: "Olfactory nerve (CN I)", box: [865, 81, 1065, 101] },
  { label: "Optic nerve (CN II)", box: [865, 157, 1037, 178] },
  { label: "Optic chiasm", box: [865, 228, 979, 247] },
  { label: "Oculomotor nerve (CN III)", box: [865, 296, 1105, 316] },
  { label: "Trochlear nerve (CN IV)", box: [866, 333, 1086, 353] },
  { label: "Trigeminal nerve (CN V)", box: [990, 383, 1216, 404] },
  { label: "Abducent nerve (CN VI)", box: [865, 431, 1086, 452] },
  { label: "Facial nerve (CN VII)", box: [865, 461, 1057, 481] },
  { label: "Vestibulocochlear nerve (CN VIII)", box: [865, 531, 1177, 551] },
  { label: "Glossopharyngeal nerve (CN IX)", box: [865, 565, 1168, 585] },
  { label: "Vagus nerve (CN X)", box: [865, 605, 1059, 627] },
  { label: "Spinal accessory nerve (CN XI)", box: [865, 666, 1169, 691] },
  { label: "Hypoglossal nerve (CN XII)", box: [27, 599, 281, 620] },
  { label: "Midbrain", box: [34, 251, 109, 269] },
  { label: "Pons", box: [28, 292, 73, 310] },
  { label: "Medulla", box: [32, 550, 101, 568] },
];
/** Every other label except Cerebellum, Spinal cord and the title. */
const REMOVED = [
  [27, 52, 150, 73], [27, 97, 275, 118], [31, 137, 154, 159], [28, 174, 227, 192],
  [28, 209, 140, 227], [28, 331, 264, 353], [28, 373, 196, 428], [27, 448, 294, 470],
  [28, 491, 286, 509], [28, 513, 272, 535], [28, 650, 335, 672],
  [864, 37, 1053, 58], [864, 60, 1062, 79], [864, 119, 987, 140], [1052, 186, 1177, 213],
  [864, 265, 954, 286], [864, 374, 980, 393], [864, 397, 958, 416], [865, 483, 1029, 501],
];
const ACTIVE = "Facial nerve (CN VII)";

// Anki's image occlusion reviewer colours (--inactive-shape-color etc.).
const INACTIVE: Rgba = [0xff, 0xeb, 0xa2, 255];
const ACTIVE_FILL: Rgba = [0xff, 0x8e, 0x8e, 255];
const BORDER: Rgba = [0x21, 0x21, 0x21, 255];
const HIGHLIGHT_BORDER: Rgba = [0xff, 0x8e, 0x8e, 255];

const root = join(import.meta.dirname, "..");
const out = join(root, "..", "docs", "images");
const source = join(root, "test", "fixtures", "brain.png");

const original = await decodeImage(readFileSync(source));
const plan = planOcclusion(original.width, original.height, TESTED, REMOVED, 3);
const stored = paintRemoved(original, plan);

function side(back: boolean): Buffer {
  const img = { ...stored, data: new Uint8Array(stored.data) };
  for (const { label, box } of plan.masks) {
    const active = label === ACTIVE;
    if (active && back) {
      strokeBox(img, box as Box, HIGHLIGHT_BORDER, 2);
      continue;
    }
    fillBox(img, box, active ? ACTIVE_FILL : INACTIVE);
    strokeBox(img, box, BORDER, 1);
  }
  return encodePng(img);
}

mkdirSync(out, { recursive: true });
copyFileSync(source, join(out, "io-before.png"));
writeFileSync(join(out, "io-front.png"), side(false));
writeFileSync(join(out, "io-back.png"), side(true));
writeFileSync(join(out, "io-preview.png"), encodePng(renderPreview(original, plan)));
console.log(`wrote io-before.png, io-preview.png, io-front.png, io-back.png to ${out} (${plan.cards} cards)`);
