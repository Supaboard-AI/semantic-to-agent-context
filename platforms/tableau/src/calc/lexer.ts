/** Tableau calculation lexer: case-insensitive keywords, line and block comments. */

export type TokenKind = "number" | "string" | "date" | "field" | "ident" | "op" | "eof";

export interface Token {
  kind: TokenKind;
  /** Identifiers and keywords uppercased; strings and fields unescaped. */
  value: string;
  start: number;
  end: number;
}

export class CalcSyntaxError extends Error {
  constructor(
    message: string,
    readonly offset: number,
  ) {
    super(message);
  }
}

const OPS = [
  "<=",
  ">=",
  "<>",
  "!=",
  "==",
  "(",
  ")",
  ",",
  "{",
  "}",
  ":",
  "+",
  "-",
  "*",
  "/",
  "%",
  "^",
  "=",
  "<",
  ">",
  ".",
];

export function lex(text: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i] as string;
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (text.startsWith("//", i)) {
      const nl = text.indexOf("\n", i);
      i = nl < 0 ? text.length : nl + 1;
      continue;
    }
    if (text.startsWith("/*", i)) {
      const end = text.indexOf("*/", i + 2);
      if (end < 0) throw new CalcSyntaxError("unclosed comment", i);
      i = end + 2;
      continue;
    }
    const start = i;
    if (c === "[") {
      // `]]` is an escaped `]` inside a field name.
      let value = "";
      i++;
      for (;;) {
        if (i >= text.length) throw new CalcSyntaxError("unclosed [", start);
        if (text[i] === "]") {
          if (text[i + 1] === "]") {
            value += "]";
            i += 2;
            continue;
          }
          i++;
          break;
        }
        value += text[i];
        i++;
      }
      tokens.push({ kind: "field", value, start, end: i });
      continue;
    }
    if (c === "'" || c === '"') {
      // A doubled quote is an escaped quote.
      let value = "";
      i++;
      for (;;) {
        if (i >= text.length) throw new CalcSyntaxError("unclosed string", start);
        if (text[i] === c) {
          if (text[i + 1] === c) {
            value += c;
            i += 2;
            continue;
          }
          i++;
          break;
        }
        value += text[i];
        i++;
      }
      tokens.push({ kind: "string", value, start, end: i });
      continue;
    }
    if (c === "#") {
      const end = text.indexOf("#", i + 1);
      if (end < 0) throw new CalcSyntaxError("unclosed date literal", start);
      tokens.push({ kind: "date", value: text.slice(i + 1, end).trim(), start, end: end + 1 });
      i = end + 1;
      continue;
    }
    const num = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(text.slice(i));
    if (num) {
      i += num[0].length;
      tokens.push({ kind: "number", value: num[0], start, end: i });
      continue;
    }
    const ident = /^[A-Za-z_][A-Za-z0-9_]*/.exec(text.slice(i));
    if (ident) {
      i += ident[0].length;
      tokens.push({ kind: "ident", value: ident[0].toUpperCase(), start, end: i });
      continue;
    }
    const op = OPS.find((o) => text.startsWith(o, i));
    if (op === undefined) throw new CalcSyntaxError(`unexpected character ${JSON.stringify(c)}`, i);
    i += op.length;
    tokens.push({ kind: "op", value: op, start, end: i });
  }
  tokens.push({ kind: "eof", value: "", start: text.length, end: text.length });
  return tokens;
}
