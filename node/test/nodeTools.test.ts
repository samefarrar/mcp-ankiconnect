/**
 * test/fixtures/node-tools.json lists every tool this server registers.
 * Why: the repo's Python test (tests/test_plugin_packaging.py) checks that
 * the skills name only real tools, and reads this file for the Node-only
 * ones (the image occlusion tools). Update the file when a tool is added.
 */
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { connectServer } from "./helpers.js";

it("node-tools.json lists exactly the registered tools", async () => {
  const { client } = await connectServer();
  const names = (await client.listTools()).tools.map((t) => t.name).sort();
  const file = new URL("./fixtures/node-tools.json", import.meta.url);
  expect(JSON.parse(readFileSync(file, "utf8")), "update test/fixtures/node-tools.json").toEqual(names);
});
