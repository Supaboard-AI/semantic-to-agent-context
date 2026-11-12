/** Hand-written DAX lexer (ADR-4): case-insensitive keywords, comments, and DAX escaping. */

export type TokenKind = "number" | "string" | "date" | "table" | "bracket" | "ident" | "op" | "eof";

export interface Token {
  kind: TokenKind;
  /** Unescaped value: string body, table/bracket name, identifier, operator. */
  value: string;
  start: number;
  end: number;
}

export class DaxSyntaxError extends Error {
  constructor(
    message: string,
    readonly offset: number,
  ) {
    super(message);
  }
}

const OPERATORS = ["&&", "||", "==", "<>", "<=", ">=", "=", "<", ">", "+", "-", "*", "/", "^", "&"];
const PUNCTUATION = "(){},";

/** Splits DAX into tokens, dropping whitespace and line and block comments. */
export function lex(text: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const n = text.length;
  while (i < n) {
    const ch = text[i] ?? "";
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if ((ch === "/" && text[i + 1] === "/") || (ch === "-" && text[i + 1] === "-")) {
      while (i < n && text[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && text[i + 1] === "*") {
      const close = text.indexOf("*/", i + 2);
      if (close === -1) throw new DaxSyntaxError("unclosed /* comment", i);
      i = close + 2;
      continue;
    }
    const start = i;
    if ((ch === "d" || ch === "D") && /[tT]/.test(text[i + 1] ?? "") && text[i + 2] === '"') {
      const { value, end } = readQuoted(text, i + 2, '"', "date literal");
      tokens.push({ kind: "date", value, start, end });
      i = end;
      continue;
    }
    if (ch === '"') {
      const { value, end } = readQuoted(text, i, '"', "string");
      tokens.push({ kind: "string", value, start, end });
      i = end;
      continue;
    }
    if (ch === "'") {
      const { value, end } = readQuoted(text, i, "'", "table name");
      tokens.push({ kind: "table", value, start, end });
      i = end;
      continue;
    }
    if (ch === "[") {
      let value = "";
      let j = i + 1;
      for (;;) {
        if (j >= n) throw new DaxSyntaxError("unclosed [ reference", start);
        if (text[j] === "]" && text[j + 1] === "]") {
          value += "]";
          j += 2;
        } else if (text[j] === "]") {
          j++;
          break;
        } else value += text[j++];
      }
      tokens.push({ kind: "bracket", value, start, end: j });
      i = j;
      continue;
    }
    const number = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(text.slice(i, i + 64));
    if (number) {
      tokens.push({ kind: "number", value: number[0], start, end: i + number[0].length });
      i += number[0].length;
      continue;
    }
    const ident = /^[\p{L}_][\p{L}\p{N}_.]*/u.exec(text.slice(i, i + 256));
    if (ident) {
      tokens.push({ kind: "ident", value: ident[0], start, end: i + ident[0].length });
      i += ident[0].length;
      continue;
    }
    const op = OPERATORS.find((o) => text.startsWith(o, i));
    if (op !== undefined) {
      tokens.push({ kind: "op", value: op, start, end: i + op.length });
      i += op.length;
      continue;
    }
    if (PUNCTUATION.includes(ch)) {
      tokens.push({ kind: "op", value: ch, start, end: i + 1 });
      i++;
      continue;
    }
    throw new DaxSyntaxError(`unexpected character "${ch}"`, i);
  }
  tokens.push({ kind: "eof", value: "", start: n, end: n });
  return tokens;
}

/** Reads `q…q` starting at the opening quote; a doubled quote is an escaped one. */
function readQuoted(text: string, open: number, q: string, what: string) {
  let value = "";
  let j = open + 1;
  for (;;) {
    if (j >= text.length) throw new DaxSyntaxError(`unclosed ${what}`, open);
    if (text[j] === q && text[j + 1] === q) {
      value += q;
      j += 2;
    } else if (text[j] === q) return { value, end: j + 1 };
    else value += text[j++];
  }
}
