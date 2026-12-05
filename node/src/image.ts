/**
 * Pure-JavaScript raster helpers for the image occlusion tools: decode a PNG
 * or JPEG (WebP through a bundled wasm decoder), paint and outline boxes,
 * draw card numbers, and encode a PNG. Why pure JS: the .mcpb ships one
 * bundled dist/server.js and the Claude app's own Node, so there is nothing
 * native for the user to install.
 */
import jpeg from "jpeg-js";
import { PNG } from "pngjs";

import { ValueError } from "./exceptions.js";
import { decodeWebp } from "./webp.js";

/** 8-bit RGBA pixels, row-major, 4 bytes per pixel. */
export interface Raster {
  width: number;
  height: number;
  data: Uint8Array;
}

export type Rgba = [number, number, number, number];

/** A box in pixels: [x0, y0, x1, y1], x1/y1 exclusive. */
export type Box = [number, number, number, number];

export type ImageFormat = "png" | "jpeg" | "webp";

/** The format from the file's magic bytes, or null when unsupported. */
export function sniffFormat(bytes: Uint8Array): ImageFormat | null {
  const starts = (sig: number[], at = 0) => sig.every((b, i) => bytes[at + i] === b);
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "png";
  if (starts([0xff, 0xd8, 0xff])) return "jpeg";
  if (starts([0x52, 0x49, 0x46, 0x46]) && starts([0x57, 0x45, 0x42, 0x50], 8)) return "webp";
  return null;
}

/** Decode PNG, JPEG or WebP bytes to RGBA. Throws ValueError otherwise. */
export async function decodeImage(bytes: Uint8Array): Promise<Raster> {
  const format = sniffFormat(bytes);
  try {
    if (format === "png") {
      const png = PNG.sync.read(Buffer.from(bytes));
      return { width: png.width, height: png.height, data: new Uint8Array(png.data) };
    }
    if (format === "jpeg") {
      const img = jpeg.decode(bytes, { useTArray: true, formatAsRGBA: true });
      return { width: img.width, height: img.height, data: img.data };
    }
    if (format === "webp") return await decodeWebp(bytes);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new ValueError(`could not decode the ${format} image: ${detail}`);
  }
  throw new ValueError("unsupported image format: give a PNG, JPEG or WebP image");
}

/** Encode RGBA as a PNG (lossless, so masks line up with what was drawn). */
export function encodePng(raster: Raster): Buffer {
  const png = new PNG({ width: raster.width, height: raster.height });
  png.data = Buffer.from(raster.data);
  return PNG.sync.write(png);
}

export function cloneRaster(raster: Raster): Raster {
  return { ...raster, data: new Uint8Array(raster.data) };
}

/** Clip a box to the image. Returns null when nothing of it is inside. */
export function clipBox(box: Box, width: number, height: number): Box | null {
  const x0 = Math.max(0, Math.min(width, box[0]));
  const y0 = Math.max(0, Math.min(height, box[1]));
  const x1 = Math.max(0, Math.min(width, box[2]));
  const y1 = Math.max(0, Math.min(height, box[3]));
  return x1 > x0 && y1 > y0 ? [x0, y0, x1, y1] : null;
}

/** Fill a box, blending by the colour's alpha (255 = opaque). */
export function fillBox(raster: Raster, box: Box, colour: Rgba): void {
  const clipped = clipBox(box.map(Math.round) as Box, raster.width, raster.height);
  if (clipped === null) return;
  const [x0, y0, x1, y1] = clipped;
  const a = colour[3] / 255;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * raster.width + x) * 4;
      for (let c = 0; c < 3; c++) {
        raster.data[i + c] = Math.round(colour[c] * a + raster.data[i + c] * (1 - a));
      }
      raster.data[i + 3] = Math.max(raster.data[i + 3], colour[3]);
    }
  }
}

/** Outline a box with lines `thickness` px wide, drawn inside the box. */
export function strokeBox(raster: Raster, box: Box, colour: Rgba, thickness: number): void {
  const [x0, y0, x1, y1] = box;
  const t = Math.max(1, Math.min(thickness, Math.floor((x1 - x0) / 2), Math.floor((y1 - y0) / 2)));
  fillBox(raster, [x0, y0, x1, y0 + t], colour);
  fillBox(raster, [x0, y1 - t, x1, y1], colour);
  fillBox(raster, [x0, y0 + t, x0 + t, y1 - t], colour);
  fillBox(raster, [x1 - t, y0 + t, x1, y1 - t], colour);
}

/** A 3x5 bitmap of each digit, one string per row ("#" = ink). */
const DIGITS: Record<string, string[]> = {
  "0": ["###", "#.#", "#.#", "#.#", "###"],
  "1": [".#.", "##.", ".#.", ".#.", "###"],
  "2": ["###", "..#", "###", "#..", "###"],
  "3": ["###", "..#", "###", "..#", "###"],
  "4": ["#.#", "#.#", "###", "..#", "..#"],
  "5": ["###", "#..", "###", "..#", "###"],
  "6": ["###", "#..", "###", "#.#", "###"],
  "7": ["###", "..#", "..#", "..#", "..#"],
  "8": ["###", "#.#", "###", "#.#", "###"],
  "9": ["###", "#.#", "###", "..#", "###"],
};

/** Size of a number drawn by drawNumber at this scale, tag padding included. */
export function numberTagSize(text: string, scale: number): [number, number] {
  return [(text.length * 4 + 1) * scale, 7 * scale];
}

/**
 * Draw `text` (digits only) as white pixels on a solid tag whose top-left
 * corner is (x, y). Why a bitmap font: no font files to ship or load.
 */
export function drawNumber(
  raster: Raster,
  text: string,
  x: number,
  y: number,
  scale: number,
  background: Rgba,
): void {
  const [w, h] = numberTagSize(text, scale);
  fillBox(raster, [x, y, x + w, y + h], background);
  const white: Rgba = [255, 255, 255, 255];
  [...text].forEach((ch, k) => {
    const rows = DIGITS[ch];
    if (rows === undefined) return;
    rows.forEach((row, r) => {
      [...row].forEach((cell, c) => {
        if (cell !== "#") return;
        const px = x + (1 + k * 4 + c) * scale;
        const py = y + (1 + r) * scale;
        fillBox(raster, [px, py, px + scale, py + scale], white);
      });
    });
  });
}
