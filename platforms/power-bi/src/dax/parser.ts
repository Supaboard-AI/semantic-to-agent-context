/**
 * Pratt parser for DAX expressions and queries (ADR-4). It never throws: a syntax error comes
 * back as `{ok: false, error}` with the offset, line and column.
 *
 * Precedence, loosest first: `||`, `&&`, `NOT`, comparisons and `IN`, `&`, `+ -`, `* /`,
 * unary sign, `^`.
 */
import type {
  BinaryOp,
  DaxDefinition,
  DaxError,
  DaxEvaluate,
  DaxExpr,
  DaxQuery,
  DaxResult,
} from "./ast.ts";
import { DaxSyntaxError, lex, type Token } from "./lexer.ts";

const BINARY: Record<string, { bp: number; op: BinaryOp }> = {
  "||": { bp: 1, op: "||" },
  "&&": { bp: 2, op: "&&" },
  "=": { bp: 4, op: "=" },
  "==": { bp: 4, op: "==" },
  "<>": { bp: 4, op: "<>" },
  "<": { bp: 4, op: "<" },
  "<=": { bp: 4, op: "<=" },
  ">": { bp: 4, op: ">" },
  ">=": { bp: 4, op: ">=" },
  IN: { bp: 4, op: "IN" },
  "&": { bp: 5, op: "&" },
  "+": { bp: 6, op: "+" },
  "-": { bp: 6, op: "-" },
  "*": { bp: 7, op: "*" },
  "/": { bp: 7, op: "/" },
  "^": { bp: 9, op: "^" },
};
const NOT_BP = 3;
const SIGN_BP = 8;

/** Parses one DAX expression (a measure, column, calculation item or RLS filter). */
export function parseDax(text: string): DaxResult<DaxExpr> {
  return run(text, (p) => {
    const expr = p.expression(0);
    p.expectEnd();
    return expr;
  });
}

/** Parses a DAX query: `DEFINE … EVALUATE … ORDER BY … START AT …`. */
export function parseDaxQuery(text: string): DaxResult<DaxQuery> {
  return run(text, (p) => {
    const query = p.query();
    p.expectEnd();
    return query;
  });
}

function run<T>(text: string, body: (p: Parser) => T): DaxResult<T> {
  try {
    return { ok: true, value: body(new Parser(lex(text))) };
  } catch (error) {
    if (error instanceof DaxSyntaxError) {
      return { ok: false, error: position(text, error.message, error.offset) };
    }
    if (error instanceof RangeError) {
      return { ok: false, error: position(text, "expression is nested too deeply", 0) };
    }
    throw error;
  }
}

function position(text: string, message: string, offset: number): DaxError {
  const before = text.slice(0, offset);
  const line = before.split("\n").length;
  const column = offset - (before.lastIndexOf("\n") + 1) + 1;
  return { message, offset, line, column };
}

class Parser {
  private i = 0;

  constructor(private readonly tokens: Token[]) {}

  private peek(ahead = 0): Token {
    return this.tokens[Math.min(this.i + ahead, this.tokens.length - 1)] as Token;
  }

  private next(): Token {
    const token = this.peek();
    if (token.kind !== "eof") this.i++;
    return token;
  }

  private isOp(value: string, ahead = 0): boolean {
    const t = this.peek(ahead);
    return t.kind === "op" && t.value === value;
  }

  private isWord(word: string, ahead = 0): boolean {
    const t = this.peek(ahead);
    return t.kind === "ident" && t.value.toUpperCase() === word;
  }

  private expectOp(value: string): Token {
    if (!this.isOp(value)) this.fail(`expected "${value}"`);
    return this.next();
  }

  private expectWord(word: string): Token {
    if (!this.isWord(word)) this.fail(`expected ${word}`);
    return this.next();
  }

  private fail(message: string): never {
    const t = this.peek();
    const found = t.kind === "eof" ? "end of input" : `"${t.value}"`;
    throw new DaxSyntaxError(`${message}, found ${found}`, t.start);
  }

  expectEnd(): void {
    if (this.peek().kind !== "eof") this.fail("expected end of expression");
  }

  expression(minBp: number): DaxExpr {
    let left = this.prefix();
    for (;;) {
      const t = this.peek();
      const key = t.kind === "op" ? t.value : this.isWord("IN") ? "IN" : "";
      const info = BINARY[key];
      // Every binary operator is left-associative.
      if (info === undefined || info.bp <= minBp) break;
      this.next();
      const right = this.expression(info.bp);
      left = { kind: "binary", op: info.op, left, right, start: left.start, end: right.end };
    }
    return left;
  }

  private prefix(): DaxExpr {
    const t = this.next();
    switch (t.kind) {
      case "number":
        return {
          kind: "number",
          value: Number(t.value),
          text: t.value,
          start: t.start,
          end: t.end,
        };
      case "string":
        return { kind: "string", value: t.value, start: t.start, end: t.end };
      case "date":
        return { kind: "date", value: t.value, start: t.start, end: t.end };
      case "table":
        return this.afterTable({ kind: "table", name: t.value, start: t.start, end: t.end });
      case "bracket":
        return { kind: "column", name: t.value, start: t.start, end: t.end };
      case "ident":
        return this.word(t);
      case "op":
        return this.prefixOp(t);
      case "eof":
        throw new DaxSyntaxError("unexpected end of input", t.start);
    }
  }

  /** `'T'[C]` or `T[C]`. */
  private afterTable(table: DaxExpr & { kind: "table" | "name" }): DaxExpr {
    const t = this.peek();
    if (t.kind !== "bracket") return table;
    this.next();
    return { kind: "column", table: table.name, name: t.value, start: table.start, end: t.end };
  }

  private word(t: Token): DaxExpr {
    const upper = t.value.toUpperCase();
    // `NOT (x)` is the operator applied to a parenthesised operand, not a call.
    if (upper === "NOT") {
      const arg = this.expression(NOT_BP);
      return { kind: "unary", op: "NOT", arg, start: t.start, end: arg.end };
    }
    if (this.isOp("(")) return this.call(t);
    if (upper === "VAR") return this.varBlock(t);
    if (upper === "TRUE" || upper === "FALSE") {
      return { kind: "boolean", value: upper === "TRUE", start: t.start, end: t.end };
    }
    if (["RETURN", "EVALUATE", "DEFINE", "IN", "ORDER"].includes(upper)) {
      throw new DaxSyntaxError(`unexpected ${upper}`, t.start);
    }
    return this.afterTable({ kind: "name", name: t.value, start: t.start, end: t.end });
  }

  private call(t: Token): DaxExpr {
    this.expectOp("(");
    const args: Array<DaxExpr | null> = [];
    if (!this.isOp(")")) {
      for (;;) {
        args.push(this.isOp(",") || this.isOp(")") ? null : this.expression(0));
        if (this.isOp(",")) {
          this.next();
          continue;
        }
        break;
      }
    }
    const close = this.expectOp(")");
    return { kind: "call", name: t.value.toUpperCase(), args, start: t.start, end: close.end };
  }

  private varBlock(first: Token): DaxExpr {
    const vars: Array<{ name: string; expr: DaxExpr }> = [];
    let keyword: Token | undefined = first;
    while (keyword !== undefined) {
      const name = this.next();
      if (name.kind !== "ident") throw new DaxSyntaxError("expected a variable name", name.start);
      this.expectOp("=");
      vars.push({ name: name.value, expr: this.expression(0) });
      keyword = this.isWord("VAR") ? this.next() : undefined;
    }
    this.expectWord("RETURN");
    const body = this.expression(0);
    return { kind: "var", vars, body, start: first.start, end: body.end };
  }

  private prefixOp(t: Token): DaxExpr {
    if (t.value === "-" || t.value === "+") {
      const arg = this.expression(SIGN_BP);
      return { kind: "unary", op: t.value, arg, start: t.start, end: arg.end };
    }
    if (t.value === "(") {
      const first = this.expression(0);
      if (this.isOp(",")) {
        const items = [first];
        while (this.isOp(",")) {
          this.next();
          items.push(this.expression(0));
        }
        const close = this.expectOp(")");
        return { kind: "tuple", items, start: t.start, end: close.end };
      }
      this.expectOp(")");
      return first;
    }
    if (t.value === "{") {
      const rows: DaxExpr[][] = [];
      if (!this.isOp("}")) {
        for (;;) {
          const item = this.expression(0);
          rows.push(item.kind === "tuple" ? item.items : [item]);
          if (!this.isOp(",")) break;
          this.next();
        }
      }
      const close = this.expectOp("}");
      return { kind: "table_constructor", rows, start: t.start, end: close.end };
    }
    throw new DaxSyntaxError(`unexpected "${t.value}"`, t.start);
  }

  query(): DaxQuery {
    const define: DaxDefinition[] = [];
    if (this.isWord("DEFINE")) {
      this.next();
      while (!this.isWord("EVALUATE")) {
        if (this.peek().kind === "eof") this.fail("expected EVALUATE");
        define.push(this.definition());
      }
    }
    const evaluate: DaxEvaluate[] = [];
    while (this.isWord("EVALUATE")) {
      this.next();
      const expr = this.expression(0);
      const orderBy: DaxEvaluate["orderBy"] = [];
      const startAt: DaxExpr[] = [];
      if (this.isWord("ORDER")) {
        this.next();
        this.expectWord("BY");
        for (;;) {
          const key = this.expression(0);
          let direction: "asc" | "desc" = "asc";
          if (this.isWord("ASC") || this.isWord("DESC")) {
            direction = this.next().value.toLowerCase() as "asc" | "desc";
          }
          orderBy.push({ expr: key, direction });
          if (!this.isOp(",")) break;
          this.next();
        }
        if (this.isWord("START")) {
          this.next();
          this.expectWord("AT");
          for (;;) {
            startAt.push(this.expression(0));
            if (!this.isOp(",")) break;
            this.next();
          }
        }
      }
      evaluate.push({ expr, orderBy, startAt });
    }
    if (evaluate.length === 0) this.fail("expected EVALUATE");
    return { kind: "query", define, evaluate };
  }

  private definition(): DaxDefinition {
    const keyword = this.next();
    const kind = keyword.kind === "ident" ? keyword.value.toUpperCase() : "";
    if (kind === "VAR" || kind === "TABLE") {
      const name = this.next();
      if (name.kind !== "ident" && name.kind !== "table") {
        throw new DaxSyntaxError("expected a name", name.start);
      }
      this.expectOp("=");
      const expr = this.expression(0);
      return { kind: kind === "VAR" ? "var" : "table", name: name.value, expr };
    }
    if (kind === "MEASURE" || kind === "COLUMN") {
      let table: string | undefined;
      const t = this.peek();
      if (t.kind === "table" || t.kind === "ident") {
        table = t.value;
        this.next();
      }
      const ref = this.next();
      if (ref.kind !== "bracket") throw new DaxSyntaxError("expected [name]", ref.start);
      this.expectOp("=");
      const expr = this.expression(0);
      const out = { kind: kind === "MEASURE" ? "measure" : "column", name: ref.value, expr };
      return (table === undefined ? out : { ...out, table }) as DaxDefinition;
    }
    throw new DaxSyntaxError("expected MEASURE, VAR, TABLE or COLUMN", keyword.start);
  }
}
