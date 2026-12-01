/** Tableau calculation syntax tree. Every node carries `start`/`end` offsets into the source. */

interface Span {
  start: number;
  end: number;
}

export type CalcExpr =
  | ({ kind: "number"; value: number } & Span)
  | ({ kind: "string"; value: string } & Span)
  | ({ kind: "boolean"; value: boolean } & Span)
  | ({ kind: "null" } & Span)
  /** `#2024-01-31#`. */
  | ({ kind: "date"; value: string } & Span)
  /** `[Sales]`, or `[Orders].[Sales]` / `[Parameters].[Top N]` with `scope` set. */
  | ({ kind: "ref"; scope?: string; name: string } & Span)
  /** `name` is uppercase. */
  | ({ kind: "call"; name: string; args: CalcExpr[] } & Span)
  | ({ kind: "unary"; op: "-" | "NOT"; arg: CalcExpr } & Span)
  | ({ kind: "binary"; op: BinaryOp; left: CalcExpr; right: CalcExpr } & Span)
  | ({ kind: "in"; arg: CalcExpr; values: CalcExpr[] } & Span)
  /** `IF … THEN … ELSEIF … ELSE … END`; also `IIF(c, t, f)` is a call. */
  | ({ kind: "if"; branches: Array<{ when: CalcExpr; result: CalcExpr }>; else?: CalcExpr } & Span)
  | ({
      kind: "case";
      subject: CalcExpr;
      whens: Array<{ value: CalcExpr; result: CalcExpr }>;
      else?: CalcExpr;
    } & Span)
  /** `{FIXED [a] : SUM([b])}`; `{SUM([b])}` is `fixed` with no dimensions. */
  | ({
      kind: "lod";
      mode: "fixed" | "include" | "exclude";
      dims: CalcExpr[];
      expr: CalcExpr;
    } & Span);

export type BinaryOp =
  | "^"
  | "*"
  | "/"
  | "%"
  | "+"
  | "-"
  | "="
  | "<>"
  | "<"
  | "<="
  | ">"
  | ">="
  | "AND"
  | "OR";

export interface CalcError {
  message: string;
  offset: number;
  /** 1-based. */
  line: number;
  /** 1-based. */
  column: number;
}

export type CalcResult<T> = { ok: true; value: T } | { ok: false; error: CalcError };
