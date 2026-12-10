/**
 * Tableau Cloud / Server REST and Metadata API (docs/plans/platforms.md §11). Responses are
 * trimmed at the door: owners, users and connection credentials are never read.
 */
import type { DriverContext, SourceConfig } from "@s2ac/core";
import {
  type CoverageCollector,
  collectPages,
  fetchJson,
  HttpError,
  offsetPage,
  relayPage,
  requireSecret,
} from "@s2ac/platforms-shared";
import type { CatalogDatasource, CatalogField } from "./payload.ts";

/** Newest REST API version used: 3.21 is Tableau Server 2023.3 and every current Cloud site. */
export const API_VERSION = "3.21";
/** Personal access tokens arrived in 3.6 (Tableau Server 2019.4). */
const MIN_API_VERSION = "3.6";
const PAGE_SIZE = 100;
const METADATA_PAGE = 20;

/** `https://host/#/site/<contentUrl>`, `https://host/#/` or `https://host` (the default site). */
const SITE_URL = /^(https?:\/\/[^/#?]+)\/?(?:#\/(?:site\/([^/?#]+))?.*)?$/i;

export interface Session {
  base: string;
  /** REST API version in every path: the server's own when it is older than `API_VERSION`. */
  api: string;
  siteId: string;
  token: string;
}

export interface SiteItem {
  id: string;
  name: string;
  project?: string;
}

export function parseSiteUrl(sourceId: string, url: string): { base: string; contentUrl: string } {
  const m = SITE_URL.exec(url);
  if (m === null) {
    throw new Error(
      `source "${sourceId}": url must be a Tableau site, https://<host>/#/site/<site> (or https://<host>/#/ for the default site; http:// works too)`,
    );
  }
  return { base: m[1] as string, contentUrl: m[2] ?? "" };
}

const older = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true }) < 0;

/**
 * The REST version to put in the paths. A Server older than 2023.3 answers 404 ("not a valid
 * version of the API") to every 3.21 path, so it is asked first: 2.4 `serverinfo` needs no
 * sign-in and answers on every Server and Cloud site, in XML or JSON.
 */
export async function apiVersion(sourceId: string, ctx: DriverContext, base: string) {
  const response = await ctx.fetch(`${base}/api/2.4/serverinfo`, {
    headers: { accept: "application/json" },
  });
  const server = /restApiVersion\W+(\d+\.\d+)/.exec(await response.text())?.[1];
  // Not a Tableau answer: sign-in goes ahead and reports the address.
  if (server === undefined) return API_VERSION;
  if (older(server, MIN_API_VERSION)) {
    throw new Error(
      `source "${sourceId}": this Tableau Server is too old (REST API ${server}); personal access tokens need Tableau Server 2019.4 or later`,
    );
  }
  return older(server, API_VERSION) ? server : API_VERSION;
}

/** Signs in with a personal access token. One session per token: requests stay sequential. */
export async function signIn(
  source: SourceConfig,
  ctx: DriverContext,
  url: string,
): Promise<Session> {
  const { base, contentUrl } = parseSiteUrl(source.id, url);
  const name = requireSecret(ctx, source, "pat_name");
  const secret = requireSecret(ctx, source, "pat_secret");
  // The version from the config wins; without one the server is asked.
  const chosen = source.input.kind === "api" ? source.input.apiVersion : undefined;
  const api = chosen ?? (await apiVersion(source.id, ctx, base));
  const body = await fetchJson<{ credentials?: { token?: string; site?: { id?: string } } }>(
    ctx.fetch,
    `${base}/api/${api}/auth/signin`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        credentials: {
          personalAccessTokenName: name,
          personalAccessTokenSecret: secret,
          site: { contentUrl },
        },
      }),
    },
  );
  const token = body.credentials?.token;
  const siteId = body.credentials?.site?.id;
  if (typeof token !== "string" || typeof siteId !== "string") {
    throw new Error(`source "${source.id}": the sign-in response had no token or site`);
  }
  return { base, api, siteId, token };
}

export async function signOut(session: Session, ctx: DriverContext): Promise<void> {
  try {
    const r = await ctx.fetch(`${session.base}/api/${session.api}/auth/signout`, {
      method: "POST",
      headers: { "x-tableau-auth": session.token },
    });
    await r.body?.cancel();
  } catch {
    // The session expires on its own.
  }
}

/** Every published data source or workbook on the site (`kind` is the REST collection). */
export async function listItems(
  session: Session,
  ctx: DriverContext,
  kind: "datasources" | "workbooks",
  coverage: CoverageCollector,
): Promise<SiteItem[]> {
  const single = kind === "datasources" ? "datasource" : "workbook";
  const paged = await collectPages<SiteItem, number>(async (offset = 0) => {
    const page = offset / PAGE_SIZE + 1;
    const body = await fetchJson<Record<string, unknown>>(
      ctx.fetch,
      `${session.base}/api/${session.api}/sites/${session.siteId}/${kind}?pageSize=${PAGE_SIZE}&pageNumber=${page}`,
      { headers: { "x-tableau-auth": session.token } },
    );
    const list = (body[kind] as Record<string, unknown> | undefined)?.[single];
    const items = (Array.isArray(list) ? list : []).flatMap((x: Record<string, unknown>) => {
      if (typeof x["id"] !== "string" || typeof x["name"] !== "string") return [];
      const item: SiteItem = { id: x["id"], name: x["name"] };
      const project = (x["project"] as { name?: unknown } | undefined)?.name;
      if (typeof project === "string") item.project = project;
      return [item];
    });
    const total = Number(
      (body["pagination"] as { totalAvailable?: unknown } | undefined)?.totalAvailable,
    );
    return offsetPage(offset, PAGE_SIZE, items, Number.isFinite(total) ? total : undefined);
  });
  coverage.pagination(paged, { type: "site", name: kind });
  return paged.items;
}

/**
 * Downloads an item's content without its extract, and returns the `.tds`/`.twb` XML: the
 * response is a zip (`.tdsx`/`.twbx`) or the XML itself. Undefined (with a gap) when refused.
 */
export async function download(
  session: Session,
  ctx: DriverContext,
  kind: "datasources" | "workbooks",
  item: SiteItem,
  coverage: CoverageCollector,
  unpack: (bytes: Uint8Array, name: string) => string | undefined,
): Promise<string | undefined> {
  const url = `${session.base}/api/${session.api}/sites/${session.siteId}/${kind}/${item.id}/content?includeExtract=false`;
  const object = {
    type: kind === "datasources" ? "datasource" : "workbook",
    id: item.id,
    name: item.name,
  };
  try {
    const response = await ctx.fetch(url, { headers: { "x-tableau-auth": session.token } });
    if (!response.ok) {
      await response.body?.cancel();
      throw new HttpError("GET", url, response.status, response.statusText);
    }
    const xml = unpack(new Uint8Array(await response.arrayBuffer()), item.name);
    if (xml === undefined) {
      coverage.partial("download_unreadable", object, "the download held no .tds or .twb file");
    }
    return xml;
  } catch (error) {
    if (!(error instanceof HttpError)) throw error;
    coverage.httpError(error, object);
    if (error.status === 401 || error.status === 403) {
      coverage.permission(
        "download_forbidden",
        object,
        "the Download/ExportXml capability is needed on this item (a Site Administrator has it)",
      );
    }
    return undefined;
  }
}

const CATALOG_QUERY = `query Catalog($first: Int!, $after: String) {
  publishedDatasourcesConnection(first: $first, after: $after) {
    pageInfo { hasNextPage endCursor }
    nodes {
      luid name description projectName isCertified hasUserReference
      dataQualityCertifications { message isActive }
      dataQualityWarnings { message isActive }
      fields {
        name description
        descriptionInherited { value }
        downstreamSheetsConnection { totalCount }
      }
    }
  }
}`;

interface CatalogNode {
  luid?: string;
  name?: string;
  description?: string | null;
  projectName?: string | null;
  isCertified?: boolean;
  hasUserReference?: boolean;
  dataQualityCertifications?: Array<{ message?: string | null; isActive?: boolean }> | null;
  dataQualityWarnings?: Array<{ message?: string | null; isActive?: boolean }> | null;
  fields?: Array<{
    name?: string;
    description?: string | null;
    descriptionInherited?: Array<{ value?: string | null }> | null;
    downstreamSheetsConnection?: { totalCount?: number } | null;
  }> | null;
}

/**
 * Certification, descriptions and usage of every published data source. A Metadata API that is
 * off (Server, until an admin enables it) gives a note and no catalog; limits that cut results
 * short (warnings in a 200 response) give a `metadata_partial` gap.
 */
export async function readCatalog(
  session: Session,
  ctx: DriverContext,
  coverage: CoverageCollector,
): Promise<CatalogDatasource[] | undefined> {
  const object = { type: "site", name: "metadata" };
  const warnings = new Set<string>();
  try {
    const paged = await collectPages<CatalogNode, string>(async (after) => {
      const body = await fetchJson<{
        data?: {
          publishedDatasourcesConnection?: {
            nodes?: CatalogNode[];
            pageInfo?: { hasNextPage: boolean; endCursor?: string | null };
          };
        };
        errors?: Array<{ message?: string; extensions?: { code?: string } }>;
      }>(ctx.fetch, `${session.base}/api/metadata/graphql`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-tableau-auth": session.token },
        body: JSON.stringify({
          query: CATALOG_QUERY,
          variables: { first: METADATA_PAGE, after: after ?? null },
        }),
      });
      for (const e of body.errors ?? []) warnings.add(e.extensions?.code ?? e.message ?? "error");
      const connection = body.data?.publishedDatasourcesConnection;
      if (connection === undefined) return { items: [] };
      return relayPage({
        nodes: connection.nodes ?? [],
        pageInfo: connection.pageInfo ?? { hasNextPage: false },
      });
    });
    coverage.pagination(paged, object);
    if (warnings.size > 0) {
      coverage.partial(
        "metadata_partial",
        object,
        `the Metadata API returned partial results (${[...warnings].sort().join(", ")}); certifications, descriptions or usage may be missing`,
      );
    }
    return paged.items.flatMap(trimCatalog);
  } catch (error) {
    if (!(error instanceof HttpError)) throw error;
    coverage.note(
      "metadata_unavailable",
      object,
      `the Metadata API answered ${error.status}; certifications, inherited descriptions and usage are left out (on Server, an admin enables it with tsm)`,
    );
    return undefined;
  }
}

function text(v: string | null | undefined): string | undefined {
  return typeof v === "string" && v.trim() !== "" ? v.trim() : undefined;
}

/** Keeps what `normalize` reads; owners and users are never in the query. */
export function trimCatalog(n: CatalogNode): CatalogDatasource[] {
  if (typeof n.luid !== "string" || typeof n.name !== "string") return [];
  const out: CatalogDatasource = {
    luid: n.luid,
    name: n.name,
    certified: n.isCertified === true,
    warnings: (n.dataQualityWarnings ?? [])
      .filter((w) => w.isActive !== false)
      .flatMap((w) => (text(w.message) === undefined ? [] : [text(w.message) as string])),
    has_user_reference: n.hasUserReference === true,
    fields: (n.fields ?? []).flatMap((f) => {
      if (typeof f.name !== "string") return [];
      const field: CatalogField = { name: f.name };
      const description = text(f.description);
      if (description !== undefined) field.description = description;
      const inherited = text(f.descriptionInherited?.[0]?.value);
      if (inherited !== undefined) field.inherited_description = inherited;
      const sheets = f.downstreamSheetsConnection?.totalCount;
      if (typeof sheets === "number") field.sheets = sheets;
      return [field];
    }),
  };
  const description = text(n.description);
  if (description !== undefined) out.description = description;
  const project = text(n.projectName);
  if (project !== undefined) out.project = project;
  const note = (n.dataQualityCertifications ?? []).find(
    (c) => c.isActive !== false && text(c.message) !== undefined,
  );
  if (note !== undefined) out.certification_note = text(note.message) as string;
  return [out];
}
