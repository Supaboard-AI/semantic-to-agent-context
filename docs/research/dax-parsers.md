# DAX parser options

**Date:** 2026-10-13. **Conclusion:** no mature open-source DAX parser exists, so we write our own, starting from Tabular Editor 2's MIT lexer grammar. See [ADR-4](../architecture.md#adr-4-we-write-our-own-dax-parser).

| Project | What it is | License / status | Usable? |
|---|---|---|---|
| [ts-dax](https://ts-dax.js.org/) ([repo](https://github.com/lukecarr/ts-dax)) | Not a parser. Reimplements about 7 DAX functions (AVERAGEX, CALENDAR, DATEDIFF, DAY, DATESMTD/QTD/YTD) as TypeScript functions over JS data | MIT; v0.0.1 (Nov 2022), 0★, **archived** | No |
| [Tabular Editor 2 `DAXLexer.g4`](https://github.com/TabularEditor/TabularEditor/blob/master/AntlrGrammars/DAXLexer.g4) | ANTLR **lexer** grammar: every DAX function keyword, comments, case-insensitive lexing via a custom char stream. Splits DAX into tokens only, no parse tree | MIT, ~1.1k★, active (Sept 2026) | **Yes, as a foundation** (ANTLR can generate it in TS or Python) |
| [bmsuisse/daxparser](https://github.com/bmsuisse/daxparser) | "Minimal Python Library to parse DAX" | 4★, **no license**, last updated 2024 | Reference only |
| [koanse/DaxAntlr](https://github.com/koanse/DaxAntlr) | ANTLR parser for DAX (C#) | 0★, **no license** | Reference only |
| [tom-jagus/tree-sitter-dax](https://github.com/tom-jagus/tree-sitter-dax) | tree-sitter grammar | 0★, **no license** | Reference only |
| [Attica-oss/dax-rust](https://github.com/Attica-oss/dax-rust) | "basic implementation" | 3★, **no license** | Reference only |
| PyDAX (Klaus Jürgen Folz) | Lexer: removes comments, extracts referenced columns and measures ([write-up](https://curatedsql.com/2024/11/04/lexing-dax-with-pydax/)) | Repo and license not confirmed; PyPI `pydax` is an unrelated project | Not enough |
| [pbixray](https://github.com/Hugoberry/pbixray) | Power BI model **file** parser (.pbix/.abf metadata) | MIT, 172★ | Useful for reading models, not for parsing expressions |

Unlicensed repositories can be read for ideas but not reused. We haven't checked the code quality of the small projects.

## Parser scope (for the test plan)
- **Literals:** numbers, strings, `TRUE()`/`FALSE()`, `BLANK()`, dates via `DATE()`/`dt"..."`.
- **References:** `'Table Name'[Column]`, `Table[Column]`, `[Measure]`, a bare table name, and escaping (`]]`, `''`).
- **Operators and precedence:** `^`, unary `-`/`+`, `* /`, `+ -`, `&`, comparisons (`= == <> < <= > >=`), `IN`, `NOT`, `&&`, `||`.
- **Structure:**
  - `VAR … RETURN`, including nested blocks;
  - table constructors `{ … }` and row tuples `( … )`;
  - function calls with optional and empty arguments;
  - comments (`//`, `--`, `/* */`);
  - case-insensitive keywords and function names.
- **Query syntax** (if needed later): `EVALUATE`, `DEFINE MEASURE/VAR/TABLE/COLUMN`, `ORDER BY`, `START AT`.
- **Function families:**
  - aggregation and iterators;
  - filter modifiers (`CALCULATE`, `ALL*`, `REMOVEFILTERS`, `KEEPFILTERS`, `USERELATIONSHIP`, `CROSSFILTER`, `TREATAS`);
  - time intelligence;
  - table functions;
  - logical, text, math and information functions;
  - calculation-group functions (`SELECTEDMEASURE*`);
  - window functions (`OFFSET`, `INDEX`, `WINDOW`).
- **Error tolerance:** the parser must report its position on invalid input and must never crash.
