/**
 * A small TMDL reader (docs/plans/platforms.md §10). TMDL is indentation-based: an object line
 * `<type> [<name>] [= <expression>]`, its properties (`key: value`, bare flags, `key = expr`) and
 * child objects one tab deeper, and multi-line expressions two tabs deeper (or in a ``` block).
 * We read it into a generic tree; `normalize.ts` gives the tree meaning.
 */

export interface TmdlNode {
  type: string;
  /** Object name, unquoted (`'Sales Amount'` → `Sales Amount`). */
  name?: string;
  /** `key: value` value, or the `= expression` text (multi-line expressions dedented). */
  value?: string;
  /** `///` lines before the object, joined with newlines. */
  description?: string;
  children: TmdlNode[];
  /** 1-based line of the declaration. */
  line: number;
}

const PROPERTY = /^([A-Za-z_][A-Za-z0-9_]*):(?:\s(.*))?$/;

/** Parses one `.tmdl` file into its top-level objects. Never throws: odd lines become nodes. */
export function parseTmdl(text: string): TmdlNode[] {
  const lines = text.replace(/^﻿/, "").split(/\r?\n/);
  const root: TmdlNode = { type: "", children: [], line: 0 };
  /** Open objects; stack[d] is the parent for lines at depth d. */
  const stack: TmdlNode[] = [root];
  let description: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i] ?? "";
    if (raw.trim() === "") continue;
    const depth = indentOf(raw);
    const content = raw.slice(depth).trimEnd();
    if (content.startsWith("///")) {
      description.push(content.slice(3).replace(/^ /, ""));
      continue;
    }
    // A line deeper than any open object hangs off the last one.
    const level = Math.min(depth, stack.length - 1);
    const parent = stack[level] ?? root;
    const node: TmdlNode = { type: "", children: [], line: i + 1 };
    if (description.length > 0) {
      const desc = description.join("\n").trim();
      if (desc !== "") node.description = desc;
      description = [];
    }

    const prop = PROPERTY.exec(content);
    if (prop) {
      node.type = prop[1] ?? "";
      node.value = unquoteValue((prop[2] ?? "").trim());
    } else {
      const decl = parseDeclaration(content);
      node.type = decl.type;
      if (decl.name !== undefined) node.name = decl.name;
      if (decl.expression !== undefined) {
        const rest = decl.expression.trim();
        if (rest.startsWith("```")) {
          const block = collectBacktick(lines, i + 1, rest.slice(3));
          node.value = block.text;
          i = block.end;
        } else if (rest === "") {
          const block = collectIndented(lines, i + 1, depth + 1);
          node.value = block.text;
          i = block.end;
        } else node.value = rest;
      }
    }
    parent.children.push(node);
    stack.length = level + 1;
    stack.push(node);
  }
  return root.children;
}

function indentOf(line: string): number {
  let n = 0;
  while (line[n] === "\t") n++;
  return n;
}

/** `type 'quoted name' = expr`, `type name = expr`, `type = expr`, `type name`, `type`. */
function parseDeclaration(content: string): { type: string; name?: string; expression?: string } {
  const typeMatch = /^(\S+)/.exec(content);
  const type = typeMatch?.[1] ?? content;
  let rest = content.slice(type.length).trimStart();
  if (type === "ref") return { type, name: rest };
  let name: string | undefined;
  if (rest.startsWith("'")) {
    let j = 1;
    let out = "";
    while (j < rest.length) {
      if (rest[j] === "'" && rest[j + 1] === "'") {
        out += "'";
        j += 2;
      } else if (rest[j] === "'") {
        j++;
        break;
      } else out += rest[j++];
    }
    name = out;
    rest = rest.slice(j).trimStart();
  } else if (!rest.startsWith("=")) {
    const eq = rest.search(/\s=(\s|$)/);
    name = (eq === -1 ? rest : rest.slice(0, eq)).trim();
    rest = eq === -1 ? "" : rest.slice(eq).trimStart();
  }
  if (rest.startsWith("=")) {
    return name === undefined || name === ""
      ? { type, expression: rest.slice(1) }
      : { type, name, expression: rest.slice(1) };
  }
  return name === undefined || name === "" ? { type } : { type, name };
}

/**
 * Lines of a multi-line expression. Its depth is that of its first non-blank line, which must be
 * at least `minDepth` (objects indent it two tabs, properties like `kpi.statusExpression` one).
 */
function collectIndented(lines: string[], start: number, minDepth: number) {
  let end = start - 1;
  let depth = minDepth;
  const first = lines.slice(start).find((l) => l.trim() !== "");
  if (first !== undefined) depth = Math.max(minDepth, indentOf(first));
  for (let j = start; j < lines.length; j++) {
    const line = lines[j] ?? "";
    if (line.trim() !== "" && indentOf(line) < depth) break;
    end = j;
  }
  // Trailing blank lines belong to the next object.
  while (end >= start && (lines[end] ?? "").trim() === "") end--;
  return { text: dedent(lines.slice(start, end + 1)), end };
}

/** Lines up to the closing ``` line. */
function collectBacktick(lines: string[], start: number, firstLine: string) {
  const body: string[] = firstLine.trim() === "" ? [] : [firstLine];
  let j = start;
  for (; j < lines.length; j++) {
    if ((lines[j] ?? "").trim() === "```") break;
    body.push(lines[j] ?? "");
  }
  while (body.length > 0 && (body[body.length - 1] ?? "").trim() === "") body.pop();
  return { text: dedent(body), end: Math.min(j, lines.length - 1) };
}

function dedent(lines: string[]): string {
  const indents = lines.filter((l) => l.trim() !== "").map(indentOf);
  const cut = indents.length === 0 ? 0 : Math.min(...indents);
  return lines
    .map((l) => (l.trim() === "" ? "" : l.slice(cut).trimEnd()))
    .join("\n")
    .trim();
}

/** `"a ""b"""` → `a "b"`; anything else as is. */
function unquoteValue(value: string): string {
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    return value.slice(1, -1).replaceAll('""', '"');
  }
  return value;
}

// ── Helpers for reading the tree ────────────────────────────────────────────────────────────

export function childrenOf(node: TmdlNode, type: string): TmdlNode[] {
  return node.children.filter((c) => c.type === type);
}

export function childOf(node: TmdlNode, type: string): TmdlNode | undefined {
  return node.children.find((c) => c.type === type);
}

/** A `key: value` or `key = value` property's value. */
export function prop(node: TmdlNode, key: string): string | undefined {
  return childOf(node, key)?.value;
}

/** A boolean property: a bare flag (`isHidden`) or `isHidden: true`. */
export function flag(node: TmdlNode, key: string): boolean {
  const child = childOf(node, key);
  if (child === undefined) return false;
  return child.value === undefined || child.value.toLowerCase() === "true";
}

export function annotation(node: TmdlNode, name: string): string | undefined {
  return node.children.find((c) => c.type === "annotation" && c.name === name)?.value;
}

/** `'Order Date'` → `Order Date`; an unquoted name as is. */
export function unquoteName(name: string): string {
  const t = name.trim();
  return t.length >= 2 && t.startsWith("'") && t.endsWith("'")
    ? t.slice(1, -1).replaceAll("''", "'")
    : t;
}

/** Splits `Sales.'Order Date'` / `'My Table'.Col` into table and column names. */
export function splitColumnRef(ref: string): { table: string; column: string } | undefined {
  const parts: string[] = [];
  let i = 0;
  let current = "";
  while (i < ref.length) {
    const ch = ref[i];
    if (ch === "'") {
      i++;
      while (i < ref.length) {
        if (ref[i] === "'" && ref[i + 1] === "'") {
          current += "'";
          i += 2;
        } else if (ref[i] === "'") {
          i++;
          break;
        } else current += ref[i++];
      }
    } else if (ch === ".") {
      parts.push(current);
      current = "";
      i++;
    } else current += ref[i++];
  }
  parts.push(current);
  if (parts.length !== 2) return undefined;
  return { table: parts[0]?.trim() ?? "", column: parts[1]?.trim() ?? "" };
}
