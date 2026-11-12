import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { type MetricExpr, type SourceConfig, stableStringify } from "@s2ac/core";
import { salesModel } from "@s2ac/core/testing";
import { FakeClock } from "@s2ac/platforms-shared";
import { fakeContext, fixtureContext, golden, runSample } from "@s2ac/platforms-shared/testing";
import { createPowerBiDriver, type PbiPayload, powerBiDriver } from "./index.ts";

const FIXTURES = join(import.meta.dir, "../../../fixtures/power-bi");

const files = (id: string, sample: string): SourceConfig => ({
  id,
  platform: "power-bi",
  input: { kind: "files", path: join(FIXTURES, sample, "model") },
  credentials: {},
});

async function sample(sample: string) {
  return runSample(powerBiDriver, files("sales", sample), fixtureContext());
}

describe("saved samples", () => {
  for (const name of ["sales-pbip", "bank-churn-directlake", "synthetic"]) {
    test(`${name} normalizes, and matches its golden`, async () => {
      const result = await sample(name);
      expect(result.problems).toEqual([]);
      const text = `${stableStringify({
        model: result.normalized?.model,
        presentation: result.presentation?.presentation,
        coverage: [
          ...result.raw.gaps,
          ...(result.normalized?.report.entries ?? []),
          ...(result.presentation?.entries ?? []),
        ],
      })}\n`;
      expect(text).toBe(await golden(join(FIXTURES, name, "normalized.golden.json"), text));
    });
  }
});

describe("sales-pbip", () => {
  test("measures map to the same IR as the hand-built Sales model", async () => {
    const model = (await sample("sales-pbip")).normalized?.model;
    const ours = new Map(model?.metrics.map((m) => [m.id, m.ir]));
    const same = [
      "sales_qty",
      "sales_amount",
      "margin",
      "margin_pct",
      "count_customers",
      "sales_amount_ly",
      "sales_amount_ytd",
      "sales_amount_ytd_ly",
      "sales_amount_delta_ly",
      "sales_amount_pct_delta_ly",
      "sales_amount_avg_per_day",
      "margin_pct_overall",
      "sales_qty_by_delivery_date",
    ];
    for (const id of same) {
      const expected = salesModel().metrics.find((m) => m.id === id)?.ir;
      expect({ id, ir: ours.get(id) }).toEqual({ id, ir: expected as MetricExpr });
    }
    // The hand-built model names the key `customer_key`; Power BI's column is `CustomerKey`.
    expect(ours.get("count_customers_with_sales")).toMatchObject({
      op: "add",
      args: [{ agg: "count_distinct", expr: { field: "sales.customerkey" } }, { op: "if" }],
    });
  });

  test("calculation groups, field parameters and roles; Power Query parameters are left out", async () => {
    const model = (await sample("sales-pbip")).normalized?.model;
    const ti = model?.calculation_groups.find((g) => g.id === "time_intelligence");
    expect(ti?.items.map((i) => [i.id, i.ir.op])).toEqual([
      ["ytd", "time"],
      ["qtd", "time"],
      ["mtd", "time"],
      ["py", "time"],
      ["yoy_pct", "divide"],
      ["yoy", "subtract"],
      ["current", "selected_metric"],
    ]);
    expect(ti?.items.find((i) => i.id === "yoy_pct")?.format).toBe("#,##0.00%");
    const measure = model?.parameters.find((p) => p.id === "parameter_measure");
    expect(measure?.kind).toBe("field");
    expect(measure?.choices).toContainEqual({ metric: "margin" });
    const dimension = model?.parameters.find((p) => p.id === "parameter_dimension");
    expect(dimension?.choices).toContainEqual({ field: "product.product" });
    expect(model?.parameters.map((p) => p.id)).toEqual([
      "parameter_dimension",
      "parameter_measure",
    ]);
    expect(model?.security.roles.map((r) => [r.id, r.row_filters[0]?.predicate.op])).toEqual([
      ["stores_cluster_1", "in"],
      ["stores_cluster_2", "in"],
    ]);
  });

  test("Import mode and Power Query tables are migration blockers", async () => {
    const result = await sample("sales-pbip");
    const blockers = result.normalized?.report.entries
      .filter((e) => e.kind === "blocker")
      .map((e) => [e.code, e.object.name]);
    expect(blockers).toContainEqual(["pbi.import_mode", "raw.githubusercontent.com"]);
    expect(blockers).toContainEqual(["pbi.m_transform", "Sales"]);
    expect(blockers).toContainEqual(["pbi.calculated_table", "Dynamic Measure"]);
    expect(blockers).toContainEqual(["pbi.entered_data", "About"]);
  });
});

describe("synthetic", () => {
  test("Copilot context, synonyms and AI visibility", async () => {
    const model = (await sample("synthetic")).normalized?.model;
    expect(model?.ai_context).toEqual({
      instructions:
        "Revenue always means net revenue after discounts.\nThe fiscal year ends on 30 June.",
      synonyms: [],
      examples: [
        "What was revenue by region last quarter?",
        "Which channel grew fastest this fiscal year?",
      ],
    });
    const orders = model?.datasets.find((d) => d.id === "orders");
    // Copilot synonyms win over Q&A terms; the thesaurus suggestion is dropped either way.
    expect(orders?.ai_context?.synonyms).toEqual(["order lines", "sales"]);
    expect(orders?.fields.find((f) => f.id === "discount")?.hidden).toBe(true);
    const region = model?.datasets
      .find((d) => d.id === "customers")
      ?.fields.find((f) => f.id === "region");
    expect(region?.ai_context?.synonyms).toEqual(["territory"]);
    expect(model?.metrics.find((m) => m.id === "revenue")?.ai_context?.synonyms).toEqual([
      "net revenue",
      "net sales",
    ]);
  });

  test("bindings: navigation, native SQL and the shared Warehouse query", async () => {
    const model = (await sample("synthetic")).normalized?.model;
    const ds = (id: string) => model?.datasets.find((d) => d.id === id);
    expect(model?.datasources).toEqual([
      {
        id: "sql_retail_example_retail_dw",
        name: "sql.retail.example/retail_dw",
        kind: "sqlserver",
        host: "sql.retail.example",
        database: "retail_dw",
        mode: "import",
        origin: { key: "Sql.Database" },
      },
    ]);
    expect(ds("orders")?.binding).toEqual({
      status: "bound",
      datasource: "sql_retail_example_retail_dw",
      database: "retail_dw",
      schema: "sales",
      table: "order_lines",
    });
    expect(ds("orders")?.fields.find((f) => f.id === "unit_price")?.binding.column).toBe(
      "unit_price",
    );
    expect(ds("customers")?.native_query).toEqual({
      language: "sql",
      dialect: "tsql",
      text: "SELECT c.customer_id, c.name, c.region, c.manager_email, c.credit_limit\nFROM crm.customers AS c\nWHERE c.is_test = 0",
      origin: "source",
    });
    expect(ds("dates")?.native_query?.text).toBe(
      "SELECT date, fiscal_year, month_name, month_number FROM dim.dates",
    );
  });

  test("relationships: one-to-many is turned round; both-direction filtering", async () => {
    const model = (await sample("synthetic")).normalized?.model;
    expect(model?.relationships.find((r) => r.to === "dates")).toEqual({
      id: "orders_order_date",
      from: "orders",
      to: "dates",
      from_columns: ["order_date"],
      to_columns: ["date"],
      cardinality: "many_to_one",
      active: true,
      cross_filter: "both",
    });
  });

  test("dynamic RLS and object-level security, without members", async () => {
    const role = (await sample("synthetic")).normalized?.model.security.roles[0];
    expect(role).toEqual({
      id: "regional_managers",
      name: "Regional Managers",
      description: "Managers see their own customers, without credit limits",
      model_permission: "read",
      row_filters: [
        {
          dataset: "customers",
          predicate: {
            op: "compare",
            field: "customers.manager_email",
            cmp: "eq",
            value: { op: "current_user", attribute: "email" },
          },
          expressions: [
            { dialect: "dax", expression: "Customers[Manager Email] = USERPRINCIPALNAME()" },
          ],
          dynamic: true,
        },
      ],
      object_permissions: [
        { dataset: "customers", field: "credit_limit", access: "none" },
        { dataset: "dates", access: "none" },
      ],
      origin: { path: "roles/Regional Managers.tmdl" },
    });
  });

  test("time intelligence with a fiscal year end and a rolling window", async () => {
    const metrics = (await sample("synthetic")).normalized?.model.metrics;
    expect(metrics?.find((m) => m.id === "revenue_fytd")?.ir).toMatchObject({
      transform: { kind: "to_date", period: "year", year_end: "06-30" },
    });
    expect(metrics?.find((m) => m.id === "revenue_3m")?.ir).toMatchObject({
      transform: { kind: "rolling", period: "month", count: 3 },
    });
    expect(metrics?.find((m) => m.id === "revenue")?.display_folder).toBe("Sales\\Core");
  });

  test("a PBIR report: pages, hidden page, Top N, sort, slicer and filters", async () => {
    const report = (await sample("synthetic")).presentation?.presentation.reports[0];
    expect(report?.filters).toEqual([
      {
        op: "not",
        arg: { op: "in", field: "orders.channel", values: [{ op: "literal", value: "Test" }] },
      },
    ]);
    const [overview, customers] = report?.pages ?? [];
    expect(overview?.slicers).toEqual([
      { id: "orders_channel", field: "orders.channel", mode: "multi" },
    ]);
    expect(overview?.visuals.find((v) => v.type === "bar")).toMatchObject({
      measures: [{ metric: "revenue" }, { ir: { op: "aggregate", agg: "sum" } }],
      dimensions: ["customers.region"],
      sort: [{ by: { metric: "revenue" }, direction: "desc" }],
      top_n: { n: 5, by: { metric: "revenue" } },
      filters: [],
      layout: { x: 320, y: 0, width: 960, height: 400 },
    });
    expect(overview?.visuals.find((v) => v.type === "card")?.title).toBe("Net revenue");
    expect(customers?.hidden).toBe(true);
    expect(customers?.filters).toEqual([
      {
        op: "in",
        field: "customers.region",
        values: [
          { op: "literal", value: "North" },
          { op: "literal", value: "South" },
        ],
      },
    ]);
  });
});

describe("file input", () => {
  test("needs exactly one semantic model under the path", async () => {
    const extract = (paths: Record<string, string>) =>
      powerBiDriver.extract(
        { ...files("x", "none"), input: { kind: "files", path: "/p" } },
        fakeContext({ files: paths }),
      );
    await expect(extract({ "/p/readme.md": "" })).rejects.toThrow(/no \*\.SemanticModel folder/);
    await expect(
      extract({
        "/p/A.SemanticModel/definition/model.tmdl": "model Model",
        "/p/B.SemanticModel/definition/model.tmdl": "model Model",
      }),
    ).rejects.toThrow(/2 semantic models/);
    const raw = await extract({
      "/p/definition/model.tmdl": "model Model",
      "/p/diagramLayout.json": "{}",
    });
    expect(Object.keys(raw.payload.files)).toEqual(["definition/model.tmdl"]);
  });
});

// ── Fabric API ──────────────────────────────────────────────────────────────────────────────

const WS = "11111111-1111-4111-8111-111111111111";
const MODEL = "22222222-2222-4222-8222-222222222222";
const FABRIC = `https://api.fabric.microsoft.com/v1/workspaces/${WS}/semanticModels/${MODEL}`;
const OP = "https://api.fabric.microsoft.com/v1/operations/33333333-3333-4333-8333-333333333333";
const ADMIN = "https://api.powerbi.com/v1.0/myorg/admin/workspaces";
const SCAN = "44444444-4444-4444-8444-444444444444";

const api = (credentials: SourceConfig["credentials"]): SourceConfig => ({
  id: "sales",
  platform: "power-bi",
  input: { kind: "api", url: FABRIC },
  credentials,
});

/** The synthetic model's files as getDefinition parts. */
async function parts() {
  const dir = join(FIXTURES, "synthetic/model/Retail.SemanticModel");
  const out: Array<{ path: string; payload: string; payloadType: string }> = [];
  for await (const path of new Bun.Glob("**/*").scan({ cwd: dir, dot: true })) {
    const bytes = await Bun.file(join(dir, path)).bytes();
    out.push({ path, payload: Buffer.from(bytes).toString("base64"), payloadType: "InlineBase64" });
  }
  return out.sort((a, b) => (a.path < b.path ? -1 : 1));
}

const scannerResult = {
  workspaces: [
    {
      id: WS,
      datasets: [
        {
          id: MODEL,
          name: "Retail",
          targetStorageMode: "DirectQuery",
          configuredBy: "someone@example.com",
          tables: [
            {
              name: "Orders",
              columns: [
                { name: "Order ID", dataType: "Int64" },
                { name: "Amount", dataType: "Double" },
              ],
              measures: [{ name: "Revenue", expression: "SUM(Orders[Amount])" }],
              source: [
                {
                  expression:
                    'let\n    Source = Sql.Database("sql.retail.example", "retail_dw"),\n    T = Source{[Schema="sales",Item="orders"]}[Data]\nin\n    T',
                },
              ],
            },
          ],
          relationships: [],
          roles: [
            {
              name: "Managers",
              modelPermission: "Read",
              members: [{ memberName: "someone@example.com" }],
              tablePermissions: [{ name: "Orders", filterExpression: "Orders[Amount] > 0" }],
            },
          ],
          expressions: [],
        },
      ],
    },
  ],
};

describe("Fabric API", () => {
  test("getDefinition through a long-running operation reads the same model as the files", async () => {
    const definition = { definition: { parts: await parts() } };
    const clock = new FakeClock();
    const ctx = fakeContext({
      env: { PBI_TOKEN: "test-token-not-real" },
      responses: {
        [`GET ${FABRIC}`]: { json: { id: MODEL, displayName: "Retail" } },
        [`POST ${FABRIC}/getDefinition?format=TMDL`]: {
          status: 202,
          headers: { location: OP, "retry-after": "3" },
        },
        [`GET ${OP}`]: (() => {
          let n = 0;
          return () =>
            Response.json(n++ === 0 ? { status: "Running" } : { status: "Succeeded" }, {
              headers: { "retry-after": "1" },
            });
        })(),
        [`GET ${OP}/result`]: { json: definition },
      },
    });
    const driver = createPowerBiDriver({ clock });
    const result = await runSample(driver, api({ token: { env: "PBI_TOKEN" } }), ctx);
    expect(result.problems).toEqual([]);
    expect(ctx.requests).toEqual([
      `GET ${FABRIC}`,
      `POST ${FABRIC}/getDefinition?format=TMDL`,
      `GET ${OP}`,
      `GET ${OP}`,
      `GET ${OP}/result`,
    ]);
    expect(clock.slept).toEqual([3000, 1000]);
    const payload = result.raw.payload as PbiPayload;
    expect(payload.files["Copilot/schema.json"]).toBeDefined();
    expect(payload.files["definition.pbism"]).toBeUndefined();
    const fromFiles = (await sample("synthetic")).normalized?.model;
    expect(result.normalized?.model).toEqual(fromFiles);
    expect(JSON.stringify(result.raw)).not.toContain("test-token-not-real");
  });

  test("a refused getDefinition falls back to the Scanner, with a service principal", async () => {
    const clock = new FakeClock();
    const tokens: string[] = [];
    const ctx = fakeContext({
      env: {
        TENANT: "contoso.onmicrosoft.com",
        CLIENT: "client-id",
        SECRET: "client-secret-value",
      },
      responses: {
        "POST https://login.microsoftonline.com/contoso.onmicrosoft.com/oauth2/v2.0/token": async (
          req,
        ) => {
          const scope = new URLSearchParams(await req.text()).get("scope") ?? "";
          tokens.push(scope);
          return Response.json({
            access_token: `token-for-${scope.includes("fabric") ? "fabric" : "pbi"}`,
          });
        },
        [`GET ${FABRIC}`]: { json: { displayName: "Retail" } },
        [`POST ${FABRIC}/getDefinition?format=TMDL`]: {
          status: 403,
          json: {
            errorCode: "InsufficientPrivileges",
            message: "The caller lacks write permission",
          },
        },
        [`POST ${ADMIN}/getInfo?lineage=false&datasourceDetails=true&datasetSchema=true&datasetExpressions=true`]:
          (req) => {
            expect(req.headers.get("authorization")).toBe("Bearer token-for-pbi");
            return Response.json({ id: SCAN });
          },
        [`GET ${ADMIN}/scanStatus/${SCAN}`]: { json: { status: "Succeeded" } },
        [`GET ${ADMIN}/scanResult/${SCAN}`]: { json: scannerResult },
      },
    });
    const result = await runSample(
      createPowerBiDriver({ clock }),
      api({
        tenant_id: { env: "TENANT" },
        client_id: { env: "CLIENT" },
        client_secret: { env: "SECRET" },
      }),
      ctx,
    );
    expect(result.problems).toEqual([]);
    expect(tokens).toEqual([
      "https://api.fabric.microsoft.com/.default",
      "https://analysis.windows.net/powerbi/api/.default",
    ]);
    expect(result.raw.format).toBe("pbi-scanner");
    expect(JSON.stringify(result.raw)).not.toContain("someone@example.com");
    // Gaps are sorted: warnings by kind, so `partial` comes before `permission`.
    expect(result.raw.gaps.map((g) => g.code)).toEqual([
      "pbi.scanner_fallback",
      "pbi.getdefinition_forbidden",
    ]);
    const model = result.normalized?.model;
    expect(model?.datasets.map((d) => [d.id, d.binding])).toEqual([
      [
        "orders",
        {
          status: "bound",
          datasource: "sql_retail_example_retail_dw",
          database: "retail_dw",
          schema: "sales",
          table: "orders",
        },
      ],
    ]);
    expect(model?.datasources[0]?.mode).toBe("direct");
    expect(model?.metrics[0]?.ir).toEqual({
      op: "aggregate",
      agg: "sum",
      dataset: "orders",
      expr: { op: "field", field: "orders.amount" },
    });
    expect(model?.security.roles[0]?.row_filters[0]?.predicate).toMatchObject({
      op: "compare",
      cmp: "gt",
    });
    expect(result.normalized?.report.entries.map((e) => e.code)).toContain("pbi.scanner_lossy");
  });

  test("a sensitivity label is a permission gap, then the Scanner", async () => {
    const ctx = fakeContext({
      env: { PBI_TOKEN: "test-token-not-real" },
      responses: {
        [`GET ${FABRIC}`]: { json: { displayName: "Retail" } },
        [`POST ${FABRIC}/getDefinition?format=TMDL`]: {
          status: 400,
          json: { errorCode: "ItemHasProtectedLabel" },
        },
        [`POST ${ADMIN}/getInfo?lineage=false&datasourceDetails=true&datasetSchema=true&datasetExpressions=true`]:
          { json: { id: SCAN } },
        [`GET ${ADMIN}/scanStatus/${SCAN}`]: { json: { status: "Succeeded" } },
        [`GET ${ADMIN}/scanResult/${SCAN}`]: { json: scannerResult },
      },
    });
    const raw = await createPowerBiDriver({ clock: new FakeClock() }).extract(
      api({ token: { env: "PBI_TOKEN" } }),
      ctx,
    );
    expect(raw.gaps.map((g) => [g.kind, g.code])).toEqual([
      ["partial", "pbi.scanner_fallback"],
      ["permission", "pbi.sensitivity_label"],
    ]);
  });

  test("the URL must name a Fabric semantic model", async () => {
    await expect(
      powerBiDriver.extract(
        { ...api({}), input: { kind: "api", url: "https://app.powerbi.com/groups/me" } },
        fakeContext(),
      ),
    ).rejects.toThrow(/semanticModels/);
  });
});
