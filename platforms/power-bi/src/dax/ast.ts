/** DAX syntax tree (ADR-4). Every node carries `start`/`end` offsets into the source text. */

interface Span {
  start: number;
  end: number;
}

export type DaxExpr =
  | ({ kind: "number"; value: number; text: string } & Span)
  | ({ kind: "string"; value: string } & Span)
  | ({ kind: "boolean"; value: boolean } & Span)
  /** `dt"2024-01-31"`. */
  | ({ kind: "date"; value: string } & Span)
  /** `'Sales'`: a quoted table name. */
  | ({ kind: "table"; name: string } & Span)
  /** An unquoted name: a variable or a table; only the scope can tell which. */
  | ({ kind: "name"; name: string } & Span)
  /** `'T'[C]` / `T[C]` (`table` set) or `[C]` (a measure, or a column in row context). */
  | ({ kind: "column"; table?: string; name: string } & Span)
  /** `name` is uppercase. A `null` argument is an empty one (`f(a, , b)`). */
  | ({ kind: "call"; name: string; args: Array<DaxExpr | null> } & Span)
  | ({ kind: "binary"; op: BinaryOp; left: DaxExpr; right: DaxExpr } & Span)
  | ({ kind: "unary"; op: "+" | "-" | "NOT"; arg: DaxExpr } & Span)
  | ({ kind: "var"; vars: Array<{ name: string; expr: DaxExpr }>; body: DaxExpr } & Span)
  /** `{1, 2}` → rows `[[1], [2]]`; `{(1, "a"), (2, "b")}` → rows of tuples. */
  | ({ kind: "table_constructor"; rows: DaxExpr[][] } & Span)
  /** `(a, b)` on the left of `IN`. */
  | ({ kind: "tuple"; items: DaxExpr[] } & Span);

export type BinaryOp =
  | "^"
  | "*"
  | "/"
  | "+"
  | "-"
  | "&"
  | "="
  | "=="
  | "<>"
  | "<"
  | "<="
  | ">"
  | ">="
  | "IN"
  | "&&"
  | "||";

export type DaxDefinition =
  | { kind: "measure"; table?: string; name: string; expr: DaxExpr }
  | { kind: "column"; table?: string; name: string; expr: DaxExpr }
  | { kind: "var"; name: string; expr: DaxExpr }
  | { kind: "table"; name: string; expr: DaxExpr };

export interface DaxEvaluate {
  expr: DaxExpr;
  orderBy: Array<{ expr: DaxExpr; direction: "asc" | "desc" }>;
  startAt: DaxExpr[];
}

export interface DaxQuery {
  kind: "query";
  define: DaxDefinition[];
  evaluate: DaxEvaluate[];
}

export interface DaxError {
  message: string;
  offset: number;
  /** 1-based. */
  line: number;
  /** 1-based. */
  column: number;
}

export type DaxResult<T> = { ok: true; value: T } | { ok: false; error: DaxError };
