import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { type SourceConfig, stableStringify } from "@s2ac/core";
import { CredentialError } from "@s2ac/platforms-shared";
import { fakeContext, fixtureContext, golden, runSample } from "@s2ac/platforms-shared/testing";
import { tableauDriver } from "./index.ts";

const SAMPLE = join(import.meta.dir, "../../../fixtures/tableau/synthetic");

const files = (path: string): SourceConfig => ({
  id: "sales",
  platform: "tableau",
  input: { kind: "files", path },
  credentials: {},
});

async function sample(folder: string) {
  const result = await runSample(tableauDriver, files(join(SAMPLE, folder)), fixtureContext());
  expect(result.problems).toEqual([]);
  return result;
}

/** The model without file paths, which differ between inputs. */
function withoutPaths(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value, (k, v) => (k === "path" ? undefined : v)));
}

describe("files", () => {
  test("the synthetic sample normalizes, and matches its golden", async () => {
    const result = await sample("model");
    const text = `${stableStringify({
      model: result.normalized?.model,
      presentation: result.presentation?.presentation,
      coverage: [
        ...result.raw.gaps,
        ...(result.normalized?.report.entries ?? []),
        ...(result.presentation?.entries ?? []),
      ],
    })}\n`;
    expect(text).toBe(await golden(join(SAMPLE, "normalized.golden.json"), text));
  });

  test(".tdsx and .twbx give the same model as the plain XML", async () => {
    const plain = await sample("model");
    const packaged = await sample("packaged");
    expect(withoutPaths(packaged.normalized?.model)).toEqual(withoutPaths(plain.normalized?.model));
    expect(withoutPaths(packaged.presentation?.presentation)).toEqual(
      withoutPaths(plain.presentation?.presentation),
    );
  });

  test("one file can be the input", async () => {
    const result = await sample("model/Sales.tds");
    expect(result.normalized?.model.metrics.map((m) => m.id)).not.toContain("average_discount");
    expect(result.presentation?.presentation.reports).toEqual([]);
  });

  test("a workbook without its published data source is a blocker, not a crash", async () => {
    const result = await sample("model/Sales Dashboard.twb");
    const model = result.normalized?.model;
    expect(model?.datasets.map((d) => d.id)).toContain("sales");
    expect(model?.datasets.find((d) => d.id === "sales")?.binding.status).toBe("bi_only");
    const codes = result.normalized?.report.entries.map((e) => e.code);
    expect(codes).toContain("tab.published_missing");
  });
});

// ── API ─────────────────────────────────────────────────────────────────────────────────────

const HOST = "https://tableau.example.com";
const REST = `${HOST}/api/3.21`;
const SITE = `${REST}/sites/site-luid`;
const SITE_URL = `${HOST}/#/site/sales`;
const credentials = { pat_name: { env: "PAT_NAME" }, pat_secret: { env: "PAT_SECRET" } };
const env = { PAT_NAME: "s2ac-reader", PAT_SECRET: "pat-secret-not-real" };
const api: SourceConfig = {
  id: "sales",
  platform: "tableau",
  input: { kind: "api", url: SITE_URL },
  credentials,
};

const catalog = {
  data: {
    publishedDatasourcesConnection: {
      pageInfo: { hasNextPage: false, endCursor: null },
      nodes: [
        {
          luid: "ds-luid",
          name: "Sales",
          description: "Certified orders model",
          projectName: "Finance",
          isCertified: true,
          hasUserReference: true,
          owner: { name: "Somebody", email: "somebody@example.com" },
          dataQualityCertifications: [{ message: "Checked by finance", isActive: true }],
          dataQualityWarnings: [{ message: "Returns load a day late", isActive: true }],
          fields: [
            {
              name: "Profit Ratio",
              description: null,
              downstreamSheetsConnection: { totalCount: 7 },
            },
            {
              name: "Segment",
              description: null,
              descriptionInherited: [{ value: "Customer segment from the CRM" }],
            },
          ],
        },
      ],
    },
  },
  errors: [
    {
      message: "Showing partial results. The request exceeded the '20000' node limit.",
      extensions: { severity: "WARNING", code: "NODE_LIMIT_EXCEEDED" },
    },
  ],
};

async function siteResponses(overrides: Record<string, unknown> = {}) {
  const tdsx = await Bun.file(join(SAMPLE, "packaged/Sales.tdsx")).bytes();
  const twbx = await Bun.file(join(SAMPLE, "packaged/Sales Dashboard.twbx")).bytes();
  return {
    [`POST ${REST}/auth/signin`]: async (request: Request) => {
      const body = (await request.json()) as {
        credentials: { personalAccessTokenSecret: string; site: { contentUrl: string } };
      };
      expect(body.credentials.site.contentUrl).toBe("sales");
      expect(body.credentials.personalAccessTokenSecret).toBe(env.PAT_SECRET);
      return Response.json({ credentials: { token: "session-token", site: { id: "site-luid" } } });
    },
    [`GET ${SITE}/datasources?pageSize=100&pageNumber=1`]: {
      json: {
        pagination: { pageNumber: "1", pageSize: "100", totalAvailable: "1" },
        datasources: {
          datasource: [{ id: "ds-luid", name: "Sales", project: { name: "Finance" } }],
        },
      },
    },
    [`GET ${SITE}/workbooks?pageSize=100&pageNumber=1`]: {
      json: {
        pagination: { pageNumber: "1", pageSize: "100", totalAvailable: "1" },
        workbooks: { workbook: [{ id: "wb-luid", name: "Sales Dashboard" }] },
      },
    },
    [`GET ${SITE}/datasources/ds-luid/content?includeExtract=false`]: { bytes: tdsx },
    [`GET ${SITE}/workbooks/wb-luid/content?includeExtract=false`]: { bytes: twbx },
    [`POST ${HOST}/api/metadata/graphql`]: { json: catalog },
    [`POST ${REST}/auth/signout`]: { status: 204 },
    ...overrides,
  };
}

describe("REST and Metadata API", () => {
  test("downloads the site and adds certification, descriptions and usage", async () => {
    const ctx = fakeContext({ env, responses: await siteResponses() });
    const result = await runSample(tableauDriver, api, ctx);
    expect(result.problems).toEqual([]);
    const model = result.normalized?.model;
    const fromFiles = (await sample("model")).normalized?.model;
    expect(model?.datasets.map((d) => d.id)).toEqual(fromFiles?.datasets.map((d) => d.id));
    expect(model?.metrics.map((m) => m.id)).toEqual(fromFiles?.metrics.map((m) => m.id));

    const orders = model?.datasets.find((d) => d.id === "orders");
    expect(orders?.certification).toEqual({ status: "certified", note: "Checked by finance" });
    expect(orders?.tags).toEqual(["project:Finance"]);
    expect(orders?.description).toBe("Data quality warning: Returns load a day late");
    const segment = model?.datasets
      .find((d) => d.id === "customers")
      ?.fields.find((f) => f.id === "segment");
    expect(segment?.description).toBe("Customer segment from the CRM");
    expect(model?.metrics.find((m) => m.id === "profit_ratio")?.usage).toEqual({
      referenced_by: 7,
    });
    expect(model?.description).toBe("Certified orders model");

    const gaps = result.raw.gaps.map((g) => g.code);
    expect(gaps).toContain("tab.metadata_partial");
    // Owners never reach the payload; the token never reaches any output.
    expect(JSON.stringify(result.raw)).not.toContain("somebody@example.com");
    expect(JSON.stringify(result)).not.toContain(env.PAT_SECRET);
    expect(ctx.requests).toContain(`POST ${REST}/auth/signout`);
  });

  test("a refused download is a permission gap, and the workbook's copy is used", async () => {
    const ctx = fakeContext({
      env,
      responses: await siteResponses({
        [`GET ${SITE}/datasources/ds-luid/content?includeExtract=false`]: { status: 403 },
      }),
    });
    const result = await runSample(tableauDriver, api, ctx);
    expect(result.problems).toEqual([]);
    const gaps = result.raw.gaps.map((g) => `${g.kind} ${g.code}`);
    expect(gaps).toContain("permission tab.download_forbidden");
    expect(result.normalized?.report.entries.map((e) => e.code)).toContain("tab.published_missing");
  });

  test("a Metadata API that is off is a note", async () => {
    const ctx = fakeContext({
      env,
      responses: await siteResponses({ [`POST ${HOST}/api/metadata/graphql`]: { status: 404 } }),
    });
    const result = await runSample(tableauDriver, api, ctx);
    expect(result.problems).toEqual([]);
    expect(result.raw.gaps.map((g) => g.code)).toContain("tab.metadata_unavailable");
    expect(
      result.normalized?.model.datasets.find((d) => d.id === "orders")?.certification,
    ).toBeUndefined();
  });

  test("a missing token says which credential to set", async () => {
    const ctx = fakeContext({ env: {}, responses: await siteResponses() });
    await expect(tableauDriver.extract(api, ctx)).rejects.toBeInstanceOf(CredentialError);
  });

  test("a URL that is not a site is refused", async () => {
    const ctx = fakeContext({ env });
    const bad: SourceConfig = { ...api, input: { kind: "api", url: "ftp://tableau.example.com" } };
    await expect(tableauDriver.extract(bad, ctx)).rejects.toThrow("must be a Tableau site");
  });
});
