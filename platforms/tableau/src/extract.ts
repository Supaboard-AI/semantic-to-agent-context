/**
 * Tableau extract (docs/plans/platforms.md §11): `.tds`/`.tdsx`/`.twb`/`.twbx` files, or a site
 * through the REST API (downloads without extracts) and the Metadata API.
 */
import type { DriverContext, RawBundle, SourceConfig } from "@s2ac/core";
import { CoverageCollector } from "@s2ac/platforms-shared";
import { download, listItems, readCatalog, signIn, signOut } from "./api.ts";
import { FORMAT_API, FORMAT_FILES, type TableauDocument, type TableauPayload } from "./payload.ts";
import { readZip } from "./zip.ts";

const DOCUMENT = /\.(tds|tdsx|twb|twbx)$/i;

export async function extract(
  source: SourceConfig,
  ctx: DriverContext,
): Promise<RawBundle<TableauPayload>> {
  if (source.input.kind === "files") {
    return {
      platform: "tableau",
      source: source.id,
      format: FORMAT_FILES,
      payload: { documents: await readDocuments(source.input.path, ctx) },
      gaps: [],
    };
  }
  return extractApi(source, source.input.url, ctx);
}

/** `path` is one Tableau file, or a folder searched for them. */
export async function readDocuments(path: string, ctx: DriverContext): Promise<TableauDocument[]> {
  const files = DOCUMENT.test(path)
    ? [{ full: path, rel: path.split("/").pop() as string }]
    : (await ctx.listFiles(path))
        .filter((p) => DOCUMENT.test(p))
        .map((rel) => ({ full: `${path}/${rel}`, rel }));
  if (files.length === 0) throw new Error(`no .tds, .tdsx, .twb or .twbx file under ${path}`);
  const out: TableauDocument[] = [];
  for (const { full, rel } of files) {
    const ext = (DOCUMENT.exec(rel)?.[1] ?? "").toLowerCase();
    const name = (rel.split("/").pop() ?? rel).replace(DOCUMENT, "");
    const kind = ext.startsWith("tds") ? "tds" : "twb";
    const xml = ext.endsWith("x")
      ? unpack(await ctx.readBytes(full), kind)
      : await ctx.readFile(full);
    if (xml === undefined) throw new Error(`${rel}: the archive holds no .${kind} file`);
    out.push({ path: rel, kind, name, xml });
  }
  return out;
}

/** The `.tds`/`.twb` inside a packaged file (the top-level one first), or the bytes as XML. */
export function unpack(bytes: Uint8Array, kind: "tds" | "twb"): string | undefined {
  const isZip = bytes[0] === 0x50 && bytes[1] === 0x4b;
  if (!isZip) return new TextDecoder().decode(bytes).replace(/^﻿/, "");
  const entries = readZip(bytes).filter((e) => e.name.toLowerCase().endsWith(`.${kind}`));
  entries.sort((a, b) => a.name.split("/").length - b.name.split("/").length);
  const entry = entries[0];
  return entry === undefined ? undefined : new TextDecoder().decode(entry.read()).replace(/^﻿/, "");
}

async function extractApi(
  source: SourceConfig,
  url: string,
  ctx: DriverContext,
): Promise<RawBundle<TableauPayload>> {
  const coverage = new CoverageCollector("tab");
  const session = await signIn(source, ctx, url);
  try {
    const documents = await siteDocuments(session, ctx, coverage);
    const catalog = await readCatalog(session, ctx, coverage);
    const payload: TableauPayload = { documents };
    if (catalog !== undefined) payload.catalog = catalog;
    return {
      platform: "tableau",
      source: source.id,
      format: FORMAT_API,
      payload,
      gaps: coverage.entries(),
    };
  } finally {
    await signOut(session, ctx);
  }
}

/** Every published data source and workbook on the site, downloaded without extracts. */
export async function siteDocuments(
  session: Awaited<ReturnType<typeof signIn>>,
  ctx: DriverContext,
  coverage: CoverageCollector,
): Promise<TableauDocument[]> {
  const documents: TableauDocument[] = [];
  for (const kind of ["datasources", "workbooks"] as const) {
    const docKind = kind === "datasources" ? "tds" : "twb";
    const items = await listItems(session, ctx, kind, coverage);
    ctx.log?.(`  ${items.length} ${kind}`);
    for (const item of items.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const xml = await download(session, ctx, kind, item, coverage, (bytes) =>
        unpack(bytes, docKind),
      );
      if (xml !== undefined)
        documents.push({ path: `${kind}/${item.id}`, kind: docKind, name: item.name, xml });
    }
  }
  return documents;
}
