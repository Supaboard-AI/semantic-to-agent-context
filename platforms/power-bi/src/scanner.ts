/**
 * The Admin Scanner fallback (docs/plans/platforms.md §10): `scanResult` datasets carry tables,
 * columns, measures (with DAX), partition sources and roles, but no relationships for most
 * models, no hierarchies, formats or calculation groups. We turn one into TMDL-shaped nodes so
 * `normalize` has a single path, and report what the Scanner can't give as a gap.
 */
import type { TmdlNode } from "./tmdl.ts";

export interface ScannerColumn {
  name: string;
  dataType?: string;
  isHidden?: boolean;
  expression?: string;
  description?: string;
}

export interface ScannerMeasure {
  name: string;
  expression?: string;
  description?: string;
  isHidden?: boolean;
}

export interface ScannerTable {
  name: string;
  description?: string;
  isHidden?: boolean;
  storageMode?: string;
  columns?: ScannerColumn[];
  measures?: ScannerMeasure[];
  source?: Array<{ expression?: string }>;
}

export interface ScannerRole {
  name: string;
  modelPermission?: string;
  tablePermissions?: Array<{ name: string; filterExpression?: string }>;
}

export interface ScannerRelationship {
  name?: string;
  fromTable: string;
  fromColumn: string;
  toTable: string;
  toColumn: string;
  crossFilteringBehavior?: string;
}

export interface ScannerDataset {
  id: string;
  name: string;
  description?: string;
  targetStorageMode?: string;
  endorsement?: string;
  tables: ScannerTable[];
  relationships: ScannerRelationship[];
  roles: ScannerRole[];
  expressions: Array<{ name: string; expression?: string; description?: string }>;
  schemaRetrievalError?: string;
}

/** Keeps only what normalize reads: role members, users and owners never enter the bundle. */
export function trimScannerDataset(d: Record<string, unknown>): ScannerDataset {
  const str = (v: unknown) => (typeof v === "string" ? v : undefined);
  const list = (v: unknown) => (Array.isArray(v) ? (v as Array<Record<string, unknown>>) : []);
  /** Drops undefined properties (the bundle is JSON; the model rule is "omit, never undefined"). */
  const opt = (o: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
  const endorsement = (d["endorsementDetails"] as Record<string, unknown> | undefined)?.[
    "endorsement"
  ];
  return opt({
    id: str(d["id"]) ?? "",
    name: str(d["name"]) ?? "",
    description: str(d["description"]),
    targetStorageMode: str(d["targetStorageMode"]),
    endorsement: str(endorsement),
    schemaRetrievalError: str(d["schemaRetrievalError"]),
    tables: list(d["tables"]).map((t) =>
      opt({
        name: str(t["name"]) ?? "",
        description: str(t["description"]),
        isHidden: t["isHidden"] === true ? true : undefined,
        storageMode: str(t["storageMode"]),
        columns: list(t["columns"]).map((c) =>
          opt({
            name: str(c["name"]) ?? "",
            dataType: str(c["dataType"]),
            isHidden: c["isHidden"] === true ? true : undefined,
            expression: str(c["expression"]),
            description: str(c["description"]),
          }),
        ),
        measures: list(t["measures"]).map((m) =>
          opt({
            name: str(m["name"]) ?? "",
            expression: str(m["expression"]),
            description: str(m["description"]),
            isHidden: m["isHidden"] === true ? true : undefined,
          }),
        ),
        source: list(t["source"]).map((s) => opt({ expression: str(s["expression"]) })),
      }),
    ),
    relationships: list(d["relationships"]).map((r) =>
      opt({
        name: str(r["name"]),
        fromTable: str(r["fromTable"]) ?? "",
        fromColumn: str(r["fromColumn"]) ?? "",
        toTable: str(r["toTable"]) ?? "",
        toColumn: str(r["toColumn"]) ?? "",
        crossFilteringBehavior: str(r["crossFilteringBehavior"]),
      }),
    ),
    // `members` is deliberately not read (ADR-13).
    roles: list(d["roles"]).map((r) =>
      opt({
        name: str(r["name"]) ?? "",
        modelPermission: str(r["modelPermission"]),
        tablePermissions: list(r["tablePermissions"]).map((p) =>
          opt({ name: str(p["name"]) ?? "", filterExpression: str(p["filterExpression"]) }),
        ),
      }),
    ),
    expressions: list(d["expressions"]).map((e) =>
      opt({
        name: str(e["name"]) ?? "",
        expression: str(e["expression"]),
        description: str(e["description"]),
      }),
    ),
  }) as unknown as ScannerDataset;
}

const node = (type: string, rest: Partial<TmdlNode> = {}): TmdlNode => ({
  type,
  children: [],
  line: 0,
  ...rest,
});
const prop = (type: string, value: string) => node(type, { value });
const withDescription = (n: TmdlNode, description: string | undefined) =>
  description === undefined || description === "" ? n : { ...n, description };

/** TMDL-shaped nodes for one Scanner dataset, keyed like the files of a PBIP folder. */
export function scannerToTmdl(d: ScannerDataset): Record<string, TmdlNode[]> {
  const files: Record<string, TmdlNode[]> = {};
  const mode = (t: ScannerTable) => {
    const m = (t.storageMode ?? d.targetStorageMode ?? "").toLowerCase();
    return m === "directquery"
      ? "directQuery"
      : m === "directlake"
        ? "directLake"
        : m === ""
          ? "import"
          : m;
  };
  for (const t of d.tables) {
    const children: TmdlNode[] = [];
    if (t.isHidden) children.push(node("isHidden"));
    for (const m of t.measures ?? []) {
      const c: TmdlNode[] = m.isHidden ? [node("isHidden")] : [];
      children.push(
        withDescription(
          node("measure", { name: m.name, value: m.expression ?? "", children: c }),
          m.description,
        ),
      );
    }
    for (const c of t.columns ?? []) {
      const props: TmdlNode[] = [];
      if (c.dataType !== undefined)
        props.push(prop("dataType", c.dataType.charAt(0).toLowerCase() + c.dataType.slice(1)));
      if (c.isHidden) props.push(node("isHidden"));
      if (c.expression === undefined) props.push(prop("sourceColumn", c.name));
      const col = node(
        "column",
        c.expression === undefined
          ? { name: c.name, children: props }
          : { name: c.name, value: c.expression, children: props },
      );
      children.push(withDescription(col, c.description));
    }
    const source = t.source?.[0]?.expression;
    if (source !== undefined) {
      // M queries start with `let`; calculated tables are DAX.
      const isDax = !/^\s*let\b/i.test(source);
      children.push(
        node("partition", {
          name: t.name,
          value: isDax ? "calculated" : "m",
          children: [prop("mode", mode(t)), prop("source", source)],
        }),
      );
    }
    files[`definition/tables/${t.name}.tmdl`] = [
      withDescription(node("table", { name: t.name, children }), t.description),
    ];
  }
  const quote = (s: string) => `'${s.replaceAll("'", "''")}'`;
  files["definition/relationships.tmdl"] = d.relationships.map((r, i) =>
    node("relationship", {
      name: r.name ?? `scanner-${i}`,
      children: [
        prop("fromColumn", `${quote(r.fromTable)}.${quote(r.fromColumn)}`),
        prop("toColumn", `${quote(r.toTable)}.${quote(r.toColumn)}`),
        ...(r.crossFilteringBehavior === "BothDirections"
          ? [prop("crossFilteringBehavior", "bothDirections")]
          : []),
      ],
    }),
  );
  for (const r of d.roles) {
    const perm = r.modelPermission ?? "read";
    files[`definition/roles/${r.name}.tmdl`] = [
      node("role", {
        name: r.name,
        children: [
          prop("modelPermission", perm.charAt(0).toLowerCase() + perm.slice(1)),
          ...(r.tablePermissions ?? []).map((p) =>
            node(
              "tablePermission",
              p.filterExpression ? { name: p.name, value: p.filterExpression } : { name: p.name },
            ),
          ),
        ],
      }),
    ];
  }
  files["definition/expressions.tmdl"] = d.expressions.map((e) =>
    withDescription(node("expression", { name: e.name, value: e.expression ?? "" }), e.description),
  );
  files["definition/model.tmdl"] = [
    withDescription(node("model", { name: d.name }), d.description),
  ];
  return files;
}
