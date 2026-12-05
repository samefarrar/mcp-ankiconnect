/**
 * Tool-surface parity with the Python server, checked for every tool the
 * port registers against test/fixtures/python-spec.json (written by
 * scripts/dump_python_spec.py). Tools not ported yet show as todo.
 *
 * Compared exactly: description, annotations, _meta, title, whether there is
 * an outputSchema. Compared per parameter: the set of names, which are
 * required, and any default (other than null), description, enum, pattern,
 * minimum, maximum and basic type Python declares. Titles, `anyOf: [X, null]`
 * vs `type: [X, "null"]` and zod's safe-integer bounds are spelling only.
 */
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { beforeAll, describe, expect, it } from "vitest";

import spec from "./fixtures/python-spec.json" with { type: "json" };
import { NODE_ONLY_TOOLS } from "../src/tools/occlusion.js";
import { connectServer } from "./helpers.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- JSON Schema
type Schema = Record<string, any>;

const pythonTools = spec.tools as unknown as Schema[];
let ported = new Map<string, Tool>();

beforeAll(async () => {
  const { client } = await connectServer();
  // With no tool registered yet the server has no tools capability at all.
  if (client.getServerCapabilities()?.tools === undefined) return;
  // The image occlusion tools are Node-only (tested in occlusion.test.ts).
  ported = new Map(
    (await client.listTools()).tools
      .filter((t) => !NODE_ONLY_TOOLS.includes(t.name))
      .map((t) => [t.name, t]),
  );
});

/** The non-null branch of an optional, and its JSON type. */
function unwrap(prop: Schema): { schema: Schema; type: unknown } {
  let schema = prop;
  if (Array.isArray(prop.anyOf)) {
    const branches = prop.anyOf.filter((b: Schema) => b.type !== "null");
    if (branches.length === 1) schema = { ...prop, ...branches[0] };
  }
  let type = schema.type;
  if (Array.isArray(type)) {
    const rest = type.filter((t: string) => t !== "null");
    type = rest.length === 1 ? rest[0] : rest;
  }
  return { schema, type };
}

const COMPARED_KEYS = ["description", "enum", "pattern", "minimum", "maximum"];

function compareParams(python: Schema, port: Schema): void {
  const pyProps: Schema = python.properties ?? {};
  const tsProps: Schema = port.properties ?? {};
  expect(Object.keys(tsProps).sort(), "parameter names").toEqual(Object.keys(pyProps).sort());
  expect([...(port.required ?? [])].sort(), "required parameters").toEqual(
    [...(python.required ?? [])].sort(),
  );
  for (const [name, pyProp] of Object.entries(pyProps)) {
    const py = unwrap(pyProp);
    const ts = unwrap(tsProps[name] ?? {});
    if (pyProp.default !== undefined && pyProp.default !== null) {
      expect(tsProps[name].default, `${name}.default`).toEqual(pyProp.default);
    }
    for (const key of COMPARED_KEYS) {
      if (py.schema[key] !== undefined) {
        expect(ts.schema[key], `${name}.${key}`).toEqual(py.schema[key]);
      }
    }
    if (py.type !== undefined) expect(ts.type, `${name}.type`).toEqual(py.type);
  }
}

describe("tool parity with the Python server", () => {
  for (const python of pythonTools) {
    const name = python.name as string;
    it(name, (ctx) => {
      const port = ported.get(name);
      if (port === undefined) {
        ctx.skip(`${name} is not ported yet`);
        return;
      }
      expect(port.description).toBe(python.description);
      expect(port.annotations).toEqual(python.annotations);
      expect(port.title).toEqual(python.title);
      expect(port._meta).toEqual(python._meta);
      expect(port.outputSchema !== undefined, "has outputSchema").toBe(
        python.outputSchema !== undefined,
      );
      compareParams(python.inputSchema, port.inputSchema as Schema);
    });
  }

  it("registers no tool the Python server lacks", () => {
    const known = new Set(pythonTools.map((t) => t.name));
    expect([...ported.keys()].filter((n) => !known.has(n))).toEqual([]);
  });

  it("lists tools in the Python order (once all are ported)", (ctx) => {
    if (ported.size < pythonTools.length) {
      ctx.skip("not every tool is ported yet");
      return;
    }
    expect([...ported.keys()]).toEqual(pythonTools.map((t) => t.name));
  });

  it("lists the Python server's resources (once all are ported)", async (ctx) => {
    const { client } = await connectServer();
    const resources = (await client.listResources()).resources;
    if (resources.length < spec.resources.length) {
      ctx.skip("the ui:// resource is not ported yet");
      return;
    }
    expect(resources).toEqual(spec.resources);
  });
});
