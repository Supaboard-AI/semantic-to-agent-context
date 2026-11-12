/**
 * Where a Power Query (M) partition gets its data (ADR-10; docs/plans/platforms.md §10): the
 * connector, host, database, table and any native SQL. This is pattern matching over the M
 * text, not an M parser.
 * ponytail: regex over M; a real M parser if fixtures outgrow it.
 */
import type { DatasourceKind } from "@s2ac/core";

export interface MSource {
  kind: DatasourceKind;
  /** The M function that reaches the data, e.g. `Sql.Database`. */
  connector: string;
  host?: string;
  database?: string;
  schema?: string;
  table?: string;
  /** Native SQL from `Value.NativeQuery` or `[Query = …]`. */
  sql?: string;
  /** Steps that reshape the data in Power Query (beyond navigation and type changes). */
  transforms: string[];
}

interface Connector {
  pattern: RegExp;
  kind: DatasourceKind;
  /** Which string arguments are host and database. */
  host?: number;
  database?: number;
  url?: boolean;
}

const CONNECTORS: Record<string, Connector> = {
  "Sql.Database": { pattern: /\bSql\.Databases?\s*\(/, kind: "sqlserver", host: 0, database: 1 },
  "PostgreSQL.Database": {
    pattern: /\bPostgreSQL\.Database\s*\(/,
    kind: "postgres",
    host: 0,
    database: 1,
  },
  "MySQL.Database": { pattern: /\bMySQL\.Database\s*\(/, kind: "mysql", host: 0, database: 1 },
  "Oracle.Database": { pattern: /\bOracle\.Database\s*\(/, kind: "oracle", host: 0 },
  "Snowflake.Databases": { pattern: /\bSnowflake\.Databases\s*\(/, kind: "snowflake", host: 0 },
  "GoogleBigQuery.Database": { pattern: /\bGoogleBigQuery\.Database\s*\(/, kind: "bigquery" },
  "AmazonRedshift.Database": {
    pattern: /\bAmazonRedshift\.Database\s*\(/,
    kind: "redshift",
    host: 0,
    database: 1,
  },
  "Databricks.Catalogs": {
    pattern: /\bDatabricks\.(?:Catalogs|Contents)\s*\(/,
    kind: "databricks",
    host: 0,
  },
  "Lakehouse.Contents": {
    pattern: /\b(?:Lakehouse|Warehouse|Fabric)\.Contents\s*\(/,
    kind: "fabric",
  },
  "AzureStorage.DataLake": {
    pattern: /\bAzureStorage\.DataLake\s*\(/,
    kind: "fabric",
    host: 0,
    url: true,
  },
  "MongoDB.Database": {
    pattern: /\bMongoDB\.Database\s*\(/,
    kind: "mongodb",
    host: 0,
    database: 1,
  },
  "Web.Contents": { pattern: /\bWeb\.Contents\s*\(/, kind: "web", host: 0, url: true },
  "File.Contents": { pattern: /\b(?:File\.Contents|Folder\.Files)\s*\(/, kind: "file" },
};

/** Table steps that don't change what the data means. */
const NEUTRAL_STEPS = new Set([
  "Table.TransformColumnTypes",
  "Table.PromoteHeaders",
  "Table.RenameColumns",
  "Table.RemoveColumns",
  "Table.SelectColumns",
  "Table.ReorderColumns",
]);

/**
 * Reads the source of an M expression. `shared` holds the model's named expressions (shared
 * queries and parameters); references to them are followed.
 */
export function readMSource(
  text: string,
  shared: ReadonlyMap<string, string>,
  seen: ReadonlySet<string> = new Set(),
): MSource | undefined {
  const transforms = [...new Set(text.match(/\bTable\.[A-Za-z]+/g) ?? [])]
    .filter((s) => !NEUTRAL_STEPS.has(s))
    .sort();
  const local = navigation(text, shared);
  for (const [connector, c] of Object.entries(CONNECTORS)) {
    const match = c.pattern.exec(text);
    if (!match) continue;
    const args = callArgs(text, match.index + match[0].length, shared);
    const out: MSource = { kind: c.kind, connector, transforms };
    const host = c.host === undefined ? undefined : args[c.host];
    if (host !== undefined) {
      const h = c.url ? hostOf(host) : host.trim();
      if (h !== undefined && /^[^\s@?#/]+$/.test(h)) out.host = h;
    }
    const database = c.database === undefined ? undefined : args[c.database];
    if (database !== undefined && database !== "") out.database = database;
    if (c.kind === "web" || c.kind === "file") delete local.table;
    return { ...out, ...local };
  }
  // A reference to another shared query (`Source = #"RAW-Sales"`, `Value.NativeQuery(Warehouse, …)`):
  // its connector, plus this query's own navigation, SQL and steps.
  for (const [name, body] of shared) {
    if (seen.has(name)) continue;
    const quoted = `#"${name.replaceAll('"', '""')}"`;
    const bare = /^[A-Za-z_][A-Za-z0-9_]*$/.test(name)
      ? new RegExp(`(?<![."#])\\b${name}\\b(?!")`)
      : undefined;
    if (text.includes(quoted) || (bare?.test(text) ?? false)) {
      const inner = readMSource(body, shared, new Set([...seen, name]));
      if (inner !== undefined) {
        return {
          ...inner,
          ...local,
          transforms: [...new Set([...inner.transforms, ...transforms])].sort(),
        };
      }
    }
  }
  return undefined;
}

/** Navigation to a table and native SQL written in this query itself. */
function navigation(text: string, shared: ReadonlyMap<string, string>): Partial<MSource> {
  const out: Partial<MSource> = {};
  const nav = /\{\s*\[\s*Schema\s*=\s*"([^"]*)"\s*,\s*Item\s*=\s*"([^"]*)"\s*\]\s*\}/.exec(text);
  if (nav) {
    out.schema = nav[1] ?? "";
    out.table = nav[2] ?? "";
  } else {
    const named = /\{\s*\[\s*Name\s*=\s*"([^"]*)"\s*(?:,\s*Kind\s*=\s*"Table"\s*)?\]\s*\}/.exec(
      text,
    );
    if (named) out.table = named[1] ?? "";
  }
  const sql = nativeSql(text, shared);
  if (sql !== undefined) out.sql = sql;
  return out;
}

/** `Value.NativeQuery(src, "sql", …)` or `[Query = "sql"]`. */
function nativeSql(text: string, shared: ReadonlyMap<string, string>): string | undefined {
  const nq = /\bValue\.NativeQuery\s*\(/.exec(text);
  if (nq) {
    const args = callArgs(text, nq.index + nq[0].length, shared);
    if (args[1] !== undefined && args[1] !== "") return args[1];
  }
  const option = /\[\s*Query\s*=\s*"((?:[^"]|"")*)"/.exec(text);
  return option ? unescapeM(option[1] ?? "") : undefined;
}

/**
 * The top-level arguments of a call whose `(` ends at `start`. String literals are unescaped;
 * a bare name of a text parameter becomes its value; anything else becomes "".
 */
function callArgs(text: string, start: number, shared: ReadonlyMap<string, string>): string[] {
  const args: string[] = [];
  let depth = 0;
  let current = "";
  for (let i = start; i < text.length; i++) {
    const ch = text[i] ?? "";
    if (ch === '"') {
      let j = i + 1;
      while (j < text.length && !(text[j] === '"' && text[j + 1] !== '"'))
        j += text[j] === '"' ? 2 : 1;
      current += text.slice(i, j + 1);
      i = j;
      continue;
    }
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    if (ch === ")" || ch === "]" || ch === "}") {
      if (depth === 0) {
        args.push(current);
        break;
      }
      depth--;
    }
    if (ch === "," && depth === 0) {
      args.push(current);
      current = "";
      continue;
    }
    current += ch;
  }
  return args.map((a) => argValue(a.trim(), shared));
}

function argValue(arg: string, shared: ReadonlyMap<string, string>): string {
  const literal = /^"((?:[^"]|"")*)"$/.exec(arg);
  if (literal) return unescapeM(literal[1] ?? "");
  const param = shared.get(arg) ?? shared.get(/^#"(.*)"$/.exec(arg)?.[1] ?? "");
  const value = param === undefined ? undefined : /^"((?:[^"]|"")*)"\s+meta\b/.exec(param.trim());
  return value ? unescapeM(value[1] ?? "") : "";
}

function unescapeM(s: string): string {
  return s
    .replaceAll('""', '"')
    .replaceAll("#(lf)", "\n")
    .replaceAll("#(cr)", "\r")
    .replaceAll("#(tab)", "\t")
    .replaceAll("#(#)", "#");
}

function hostOf(url: string): string | undefined {
  try {
    return new URL(url).hostname || undefined;
  } catch {
    return undefined;
  }
}

/** An M parameter query: `"TST" meta [IsParameterQuery=true, …]`. */
export function isMParameter(text: string): boolean {
  return /\bmeta\s*\[[^\]]*\bIsParameterQuery\s*=\s*true/i.test(text);
}
