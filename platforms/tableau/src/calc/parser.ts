/**
 * Tableau calculation parser (Pratt). Precedence, loosest first: `OR`, `AND`, `NOT`, comparisons
 * and `IN`, `+ -`, `* / %`, `^`, unary minus. Errors come back with a position; it never throws.
 */
import type { BinaryOp, CalcExpr, CalcResult } from "./ast.ts";
import { CalcSyntaxError, lex, type Token } from "./lexer.ts";

const BINARY: Record<string, { op: BinaryOp; power: number }> = {
  OR: { op: "OR", power: 1 },
  AND: { op: "AND", power: 2 },
  "=": { op: "=", power: 4 },
  "==": { op: "=", power: 4 },
  "<>": { op: "<>", power: 4 },
  "!=": { op: "<>", power: 4 },
  "<": { op: "<", power: 4 },
  "<=": { op: "<=", power: 4 },
  ">": { op: ">", power: 4 },
  ">=": { op: ">=", power: 4 },
  "+": { op: "+", power: 5 },
  "-": { op: "-", power: 5 },
  "*": { op: "*", power: 6 },
  "/": { op: "/", power: 6 },
  "%": { op: "%", power: 6 },
  "^": { op: "^", power: 7 },
};
const NOT_POWER = 3;
const COMPARE_POWER = 4;
const NEGATE_POWER = 8;

export function parseCalc(text: string): CalcResult<CalcExpr> {
  try {
    const p = new Parser(lex(text));
    const value = p.expr(0);
    p.expectEof();
    return { ok: true, value };
  } catch (e) {
    if (!(e instanceof CalcSyntaxError)) throw e;
    const before = text.slice(0, e.offset);
    const line = before.split("\n").length;
    const column = e.offset - before.lastIndexOf("\n");
    return { ok: false, error: { message: e.message, offset: e.offset, line, column } };
  }
}

class Parser {
  private i = 0;
  constructor(private readonly tokens: Token[]) {}

  private peek(): Token {
    return this.tokens[this.i] as Token;
  }

  private next(): Token {
    const t = this.peek();
    if (t.kind !== "eof") this.i++;
    return t;
  }

  private isOp(value: string): boolean {
    const t = this.peek();
    return t.kind === "op" && t.value === value;
  }

  private isWord(value: string): boolean {
    const t = this.peek();
    return t.kind === "ident" && t.value === value;
  }

  private expect(kind: "op" | "ident", value: string): Token {
    const t = this.peek();
    if (t.kind !== kind || t.value !== value) {
      throw new CalcSyntaxError(`expected ${value}, found ${describe(t)}`, t.start);
    }
    return this.next();
  }

  expectEof(): void {
    const t = this.peek();
    if (t.kind !== "eof") throw new CalcSyntaxError(`unexpected ${describe(t)}`, t.start);
  }

  expr(minPower: number): CalcExpr {
    let left = this.prefix();
    for (;;) {
      const t = this.peek();
      const key = t.kind === "op" || t.kind === "ident" ? t.value : "";
      if (key === "IN" && t.kind === "ident" && COMPARE_POWER > minPower) {
        this.next();
        this.expect("op", "(");
        const values = this.list(")");
        const end = this.expect("op", ")").end;
        left = { kind: "in", arg: left, values, start: left.start, end };
        continue;
      }
      const bin =
        t.kind === "op" || (t.kind === "ident" && (key === "AND" || key === "OR"))
          ? BINARY[key]
          : undefined;
      if (bin === undefined || bin.power <= minPower) return left;
      this.next();
      // `^` is right-associative; the rest are left-associative.
      const right = this.expr(bin.op === "^" ? bin.power - 1 : bin.power);
      left = { kind: "binary", op: bin.op, left, right, start: left.start, end: right.end };
    }
  }

  private list(close: string): CalcExpr[] {
    const items: CalcExpr[] = [];
    if (this.isOp(close)) return items;
    for (;;) {
      items.push(this.expr(0));
      if (!this.isOp(",")) return items;
      this.next();
    }
  }

  private prefix(): CalcExpr {
    const t = this.next();
    switch (t.kind) {
      case "number":
        return { kind: "number", value: Number(t.value), start: t.start, end: t.end };
      case "string":
        return { kind: "string", value: t.value, start: t.start, end: t.end };
      case "date":
        return { kind: "date", value: t.value, start: t.start, end: t.end };
      case "field": {
        if (this.isOp(".") && this.tokens[this.i + 1]?.kind === "field") {
          this.next();
          const name = this.next();
          return { kind: "ref", scope: t.value, name: name.value, start: t.start, end: name.end };
        }
        return { kind: "ref", name: t.value, start: t.start, end: t.end };
      }
      case "ident":
        return this.word(t);
      case "op":
        if (t.value === "(") {
          const inner = this.expr(0);
          const end = this.expect("op", ")").end;
          return { ...inner, start: t.start, end };
        }
        if (t.value === "-") {
          const arg = this.expr(NEGATE_POWER - 1);
          return { kind: "unary", op: "-", arg, start: t.start, end: arg.end };
        }
        if (t.value === "+") return this.expr(NEGATE_POWER - 1);
        if (t.value === "{") return this.lod(t);
        break;
      case "eof":
        throw new CalcSyntaxError("unexpected end of formula", t.start);
    }
    throw new CalcSyntaxError(`unexpected ${describe(t)}`, t.start);
  }

  private word(t: Token): CalcExpr {
    switch (t.value) {
      case "TRUE":
      case "FALSE":
        return { kind: "boolean", value: t.value === "TRUE", start: t.start, end: t.end };
      case "NULL":
        return { kind: "null", start: t.start, end: t.end };
      case "NOT": {
        const arg = this.expr(NOT_POWER - 1);
        return { kind: "unary", op: "NOT", arg, start: t.start, end: arg.end };
      }
      case "IF": {
        const branches: Array<{ when: CalcExpr; result: CalcExpr }> = [];
        let otherwise: CalcExpr | undefined;
        do {
          const when = this.expr(0);
          this.expect("ident", "THEN");
          branches.push({ when, result: this.expr(0) });
        } while (this.isWord("ELSEIF") && this.next());
        if (this.isWord("ELSE")) {
          this.next();
          otherwise = this.expr(0);
        }
        const end = this.expect("ident", "END").end;
        const out: CalcExpr = { kind: "if", branches, start: t.start, end };
        if (otherwise !== undefined) out.else = otherwise;
        return out;
      }
      case "CASE": {
        const subject = this.expr(0);
        const whens: Array<{ value: CalcExpr; result: CalcExpr }> = [];
        while (this.isWord("WHEN")) {
          this.next();
          const value = this.expr(0);
          this.expect("ident", "THEN");
          whens.push({ value, result: this.expr(0) });
        }
        if (whens.length === 0) throw new CalcSyntaxError("CASE needs a WHEN", this.peek().start);
        let otherwise: CalcExpr | undefined;
        if (this.isWord("ELSE")) {
          this.next();
          otherwise = this.expr(0);
        }
        const end = this.expect("ident", "END").end;
        const out: CalcExpr = { kind: "case", subject, whens, start: t.start, end };
        if (otherwise !== undefined) out.else = otherwise;
        return out;
      }
    }
    if (this.isOp("(")) {
      this.next();
      const args = this.list(")");
      const end = this.expect("op", ")").end;
      return { kind: "call", name: t.value, args, start: t.start, end };
    }
    throw new CalcSyntaxError(`unexpected word ${t.value}`, t.start);
  }

  private lod(open: Token): CalcExpr {
    const t = this.peek();
    const mode =
      t.kind === "ident" && (t.value === "FIXED" || t.value === "INCLUDE" || t.value === "EXCLUDE")
        ? (t.value.toLowerCase() as "fixed" | "include" | "exclude")
        : undefined;
    let dims: CalcExpr[] = [];
    if (mode !== undefined) {
      this.next();
      if (!this.isOp(":")) dims = this.list(":");
      this.expect("op", ":");
    }
    const expr = this.expr(0);
    const end = this.expect("op", "}").end;
    return { kind: "lod", mode: mode ?? "fixed", dims, expr, start: open.start, end };
  }
}

function describe(t: Token): string {
  if (t.kind === "eof") return "end of formula";
  return t.kind === "op" || t.kind === "ident" ? JSON.stringify(t.value) : t.kind;
}
