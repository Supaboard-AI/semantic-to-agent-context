import { expect, test } from "bun:test";
import { join } from "node:path";
import { parseXml, resolveFeatureFlags } from "./xml.ts";
import { readZip } from "./zip.ts";

test("parseXml: attributes, entities, CDATA, comments and quoted >", () => {
  const root = parseXml(
    `<?xml version='1.0'?><!-- c --><a x='1 &gt; 0' y="&quot;q&quot;"><b>t &amp; u<![CDATA[<raw>]]></b><c/></a>`,
  );
  expect(root.name).toBe("a");
  expect(root.attrs).toEqual({ x: "1 > 0", y: '"q"' });
  expect(root.children.map((c) => c.name)).toEqual(["b", "c"]);
  expect(root.children[0]?.text).toBe("t & u<raw>");
});

test("resolveFeatureFlags keeps the true twin and drops the false one", () => {
  const root = resolveFeatureFlags(
    parseXml(
      "<r><_.fcp.Obj.false...relation a='old'/><_.fcp.Obj.true...relation a='new'/><x _.fcp.F.true...k='v'/></r>",
    ),
  );
  expect(root.children.map((c) => [c.name, c.attrs])).toEqual([
    ["relation", { a: "new" }],
    ["x", { k: "v" }],
  ]);
});

test("readZip reads the packaged data source", async () => {
  const bytes = await Bun.file(
    join(import.meta.dir, "../../../fixtures/tableau/synthetic/packaged/Sales.tdsx"),
  ).bytes();
  const entries = readZip(bytes);
  expect(entries.map((e) => e.name)).toEqual(["Sales.tds"]);
  expect(new TextDecoder().decode(entries[0]?.read())).toContain("<datasource");
  expect(() => readZip(new Uint8Array(30))).toThrow("not a zip archive");
});
