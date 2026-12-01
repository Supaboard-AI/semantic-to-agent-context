/**
 * One `<datasource>` element (from a `.tds` or inside a `.twb`) → a typed, platform-shaped
 * record. No mapping decisions here; `normalize.ts` makes those.
 */
import { allText, childAt, childOf, childrenOf, descendants, type XmlElement } from "./xml.ts";

export interface RawConnection {
  class: string;
  server?: string;
  dbname?: string;
  schema?: string;
}

export type RawRelation =
  | { type: "table"; connection?: string; name: string; schema?: string; table: string }
  | { type: "text"; connection?: string; name: string; sql: string }
  | { type: "join" | "union"; children: RawRelation[]; clauses: string[] }
  | { type: "other"; name: string; raw: string };

export interface RawObject {
  id: string;
  caption: string;
  relation: RawRelation;
}

export interface RawRecord {
  /** Local name, no brackets. */
  local: string;
  remote: string;
  /** The physical relation's name, no brackets. */
  parent?: string;
  objectId?: string;
  type?: string;
}

export interface RawParameter {
  domain: "list" | "range" | "any";
  value?: string;
  members: string[];
  range?: { min?: string; max?: string; step?: string };
}

export interface RawColumn {
  /** Internal name, no brackets, e.g. `sales` or `Calculation_1368…`. */
  name: string;
  caption?: string;
  datatype?: string;
  role?: string;
  hidden: boolean;
  description?: string;
  format?: string;
  /** `tableau` for formulas; `categorical-bin`, `bin`, … for groups and bins. */
  calcClass?: string;
  formula?: string;
  parameter?: RawParameter;
  /** `user:auto-column`, e.g. `numrec` for Number of Records. */
  auto?: string;
}

export interface RawRelationship {
  first: string;
  second: string;
  firstUnique: boolean;
  secondUnique: boolean;
  /** Local column names, first end point's then second's. */
  pairs: Array<[string, string]>;
}

export interface RawDatasource {
  /** Internal name (`federated.0a1b`, `sqlproxy.1x2y`); for a `.tds`, its file's base name. */
  name: string;
  caption: string;
  /** `sqlproxy`, `federated`, or a single connection's class. */
  connectionClass: string;
  /** For a reference to a published data source: its repository `id`. */
  repositoryId?: string;
  connections: Record<string, RawConnection>;
  extract: boolean;
  objects: RawObject[];
  /** Before relationships (2020.2), the one physical relation tree. */
  legacy?: RawRelation;
  records: RawRecord[];
  columns: RawColumn[];
  relationships: RawRelationship[];
  drillPaths: Array<{ name: string; fields: string[] }>;
  /** Field name → folder name. */
  folders: Record<string, string>;
  filters: XmlElement[];
}

export function unbracket(name: string): string {
  return name.replace(/^\[(.*)\]$/s, "$1").replaceAll("]]", "]");
}

export function readDatasource(ds: XmlElement, fallbackName: string): RawDatasource {
  const connection = childOf(ds, "connection");
  const connections: Record<string, RawConnection> = {};
  for (const nc of childrenOf(childOf(connection, "named-connections"), "named-connection")) {
    const c = childOf(nc, "connection");
    if (c !== undefined) connections[nc.attrs["name"] ?? ""] = readConnection(c);
  }
  // A single-connection data source (older files, sqlproxy) has no named connections.
  if (connection !== undefined && connection.attrs["class"] !== "federated") {
    connections[""] = readConnection(connection);
  }
  const objects = childrenOf(childAt(ds, "object-graph", "objects"), "object").map((o) => ({
    id: o.attrs["id"] ?? "",
    caption: o.attrs["caption"] ?? o.attrs["id"] ?? "",
    relation: readRelation(childAt(o, "properties", "relation")),
  }));
  const legacyRelation = childOf(connection, "relation");
  const out: RawDatasource = {
    name: ds.attrs["name"] ?? fallbackName,
    caption: ds.attrs["caption"] ?? ds.attrs["formatted-name"] ?? ds.attrs["name"] ?? fallbackName,
    connectionClass: connection?.attrs["class"] ?? "",
    connections,
    extract: childOf(ds, "extract")?.attrs["enabled"] === "true",
    objects,
    records: childrenOf(childOf(connection, "metadata-records"), "metadata-record")
      .filter((r) => r.attrs["class"] === "column")
      .map(readRecord),
    columns: childrenOf(ds, "column").map(readColumn),
    relationships: childrenOf(childAt(ds, "object-graph", "relationships"), "relationship").map(
      readRelationship,
    ),
    drillPaths: childrenOf(childOf(ds, "drill-paths"), "drill-path").map((p) => ({
      name: p.attrs["name"] ?? "",
      fields: childrenOf(p, "field").map((f) => unbracket(f.text.trim())),
    })),
    folders: {},
    filters: childrenOf(ds, "filter"),
  };
  if (objects.length === 0 && legacyRelation !== undefined)
    out.legacy = readRelation(legacyRelation);
  const repo = childOf(ds, "repository-location")?.attrs["id"];
  if (repo !== undefined) out.repositoryId = repo;
  for (const folder of [
    ...childrenOf(ds, "folder"),
    ...descendants(childOf(ds, "folders-common"), "folder"),
  ]) {
    for (const item of childrenOf(folder, "folder-item")) {
      out.folders[unbracket(item.attrs["name"] ?? "")] = folder.attrs["name"] ?? "";
    }
  }
  return out;
}

function readConnection(c: XmlElement): RawConnection {
  const out: RawConnection = { class: c.attrs["class"] ?? "" };
  for (const key of ["server", "dbname", "schema"] as const) {
    const v = c.attrs[key];
    if (v !== undefined && v !== "") out[key] = v;
  }
  return out;
}

function readRelation(r: XmlElement | undefined): RawRelation {
  if (r === undefined) return { type: "other", name: "", raw: "" };
  const type = r.attrs["type"] ?? "";
  const name = r.attrs["name"] ?? "";
  if (type === "table") {
    const parts = [...(r.attrs["table"] ?? "").matchAll(/\[((?:[^\]]|\]\])*)\]/g)].map((m) =>
      (m[1] as string).replaceAll("]]", "]"),
    );
    const out: RawRelation = { type, name, table: parts[parts.length - 1] ?? name };
    if (parts.length > 1) out.schema = parts[parts.length - 2] as string;
    if (r.attrs["connection"] !== undefined) out.connection = r.attrs["connection"];
    return out;
  }
  if (type === "text") {
    const out: RawRelation = { type, name, sql: r.text.trim() };
    if (r.attrs["connection"] !== undefined) out.connection = r.attrs["connection"];
    return out;
  }
  if (type === "join" || type === "union") {
    return {
      type,
      children: childrenOf(r, "relation").map(readRelation),
      clauses: childrenOf(r, "clause").map((c) => expressionText(childOf(c, "expression"))),
    };
  }
  return { type: "other", name, raw: type };
}

/** `<expression op='='><expression op='[a]'/><expression op='[b]'/></expression>` → `[a] = [b]`. */
export function expressionText(e: XmlElement | undefined): string {
  if (e === undefined) return "";
  const args = childrenOf(e, "expression");
  const op = e.attrs["op"] ?? "";
  if (args.length === 0) return op;
  if (args.length === 2) return `${expressionText(args[0])} ${op} ${expressionText(args[1])}`;
  return `${op}(${args.map(expressionText).join(", ")})`;
}

function readRecord(r: XmlElement): RawRecord {
  const text = (name: string) => childOf(r, name)?.text.trim();
  const out: RawRecord = {
    local: unbracket(text("local-name") ?? ""),
    remote: text("remote-name") ?? "",
  };
  const parent = text("parent-name");
  if (parent !== undefined) out.parent = unbracket(parent);
  const objectId = text("object-id");
  if (objectId !== undefined) out.objectId = unbracket(objectId);
  const type = text("local-type");
  if (type !== undefined) out.type = type;
  return out;
}

function readColumn(c: XmlElement): RawColumn {
  const out: RawColumn = {
    name: unbracket(c.attrs["name"] ?? ""),
    hidden: c.attrs["hidden"] === "true",
  };
  const set = (key: "caption" | "datatype" | "role" | "format" | "auto", attr: string) => {
    const v = c.attrs[attr];
    if (v !== undefined && v !== "") out[key] = v;
  };
  set("caption", "caption");
  set("datatype", "datatype");
  set("role", "role");
  set("format", "default-format");
  set("auto", "user:auto-column");
  const desc = childOf(c, "desc");
  if (desc !== undefined) {
    const text = allText(desc).replace(/\s+/g, " ").trim();
    if (text !== "") out.description = text;
  }
  const calc = childOf(c, "calculation");
  if (calc !== undefined) {
    out.calcClass = calc.attrs["class"] ?? "";
    if (calc.attrs["formula"] !== undefined) out.formula = calc.attrs["formula"];
  }
  const domain = c.attrs["param-domain-type"];
  if (domain === "list" || domain === "range" || domain === "any") {
    const p: RawParameter = {
      domain,
      members: childrenOf(childOf(c, "members"), "member").map((m) => m.attrs["value"] ?? ""),
    };
    if (c.attrs["value"] !== undefined) p.value = c.attrs["value"];
    const range = childOf(c, "range");
    if (range !== undefined) {
      p.range = {};
      if (range.attrs["min"] !== undefined) p.range.min = range.attrs["min"];
      if (range.attrs["max"] !== undefined) p.range.max = range.attrs["max"];
      if (range.attrs["granularity"] !== undefined) p.range.step = range.attrs["granularity"];
    }
    out.parameter = p;
  }
  return out;
}

function readRelationship(r: XmlElement): RawRelationship {
  const first = childOf(r, "first-end-point");
  const second = childOf(r, "second-end-point");
  const pairs: Array<[string, string]> = [];
  const top = childOf(r, "expression");
  const equalities = top?.attrs["op"] === "AND" ? childrenOf(top, "expression") : top ? [top] : [];
  for (const eq of equalities) {
    const [a, b] = childrenOf(eq, "expression");
    if (eq.attrs["op"] === "=" && a !== undefined && b !== undefined) {
      pairs.push([unbracket(a.attrs["op"] ?? ""), unbracket(b.attrs["op"] ?? "")]);
    }
  }
  return {
    first: first?.attrs["object-id"] ?? "",
    second: second?.attrs["object-id"] ?? "",
    firstUnique: first?.attrs["unique-key"] === "true",
    secondUnique: second?.attrs["unique-key"] === "true",
    pairs,
  };
}

/** The physical tables under a relation, in order. */
export function relationTables(
  r: RawRelation,
): Array<Extract<RawRelation, { type: "table" | "text" }>> {
  if (r.type === "table" || r.type === "text") return [r];
  if (r.type === "join" || r.type === "union") return r.children.flatMap(relationTables);
  return [];
}
