// Plain-English log lines for the run view.

const PLATFORM_NAMES = { metabase: "Metabase", "power-bi": "Power BI", tableau: "Tableau" };
const GAP_KINDS = /(\d+) (blocker|unmapped|partial|permission|unsupported)/g;
const error = (text) => ({ kind: "error", text });

/**
 * [pattern, (match, ctx) => line | null], first match wins. Patterns run on the line without its
 * `error: ` prefix, except the two that need the leading indent (marked `raw`).
 */
const RULES = [
  [
    /^config .*: (\d+) source\(s\)/,
    (m) => ({ kind: "info", text: `Getting ready to read ${m[1]} source(s)…` }),
  ],
  [
    /^source "([^"]+)" \(([^,]+), ([^)]+)\): extracting/,
    (m) => {
      const where = m[3] === "files" ? "the selected files" : new URL(m[3]).host;
      return {
        kind: "step",
        text: `Reading ${m[1]} from ${PLATFORM_NAMES[m[2]] ?? m[2]} (${where})…`,
      };
    },
  ],
  [/^ {2}[a-z0-9_]+: (.*)$/, (m) => ({ kind: "detail", text: m[1] }), "raw"],
  [
    /^source "([^"]+)": (\d+) dataset\(s\), (\d+) metric\(s\).* in ([\d.]+) s/,
    (m, ctx) => {
      ctx.summary.sources.push({ id: m[1], tables: +m[2], metrics: +m[3] });
      // Nothing read (downloads refused, say): every item it tried is a gap in manifest.json.
      if (+m[2] === 0)
        return {
          kind: "warn",
          text: `${m[1]}: found no tables (${Math.round(+m[4])} s). Nothing could be read from this source; manifest.json in the output says why for each item.`,
        };
      return {
        kind: "ok",
        text: `${m[1]}: found ${m[2]} tables and ${m[3]} metrics (${Math.round(+m[4])} s)`,
      };
    },
  ],
  [
    /^coverage "([^"]+)": (.*) \(details/,
    (m, ctx) => {
      const n = [...m[2].matchAll(GAP_KINDS)].reduce((sum, c) => sum + +c[1], 0);
      ctx.summary.gaps += n;
      if (n === 0) return null;
      return {
        kind: "warn",
        text: `${m[1]}: ${n} item(s) couldn't be fully translated. Each one is listed in manifest.json in the output.`,
      };
    },
  ],
  [/^rendered (\d+) file\(s\)/, (m) => ({ kind: "info", text: `Wrote ${m[1]} files.` })],
  [
    /^wrote /,
    (_m, ctx) =>
      ctx.summary.sources.some((x) => x.tables > 0)
        ? { kind: "ok", text: "Done. Your context is ready." }
        : { kind: "warn", text: "Done, but no tables were found, so the context is empty." },
  ],
  [/^warning: no sources/, () => null],
  [/^warning: (.*)/, (m) => ({ kind: "detail", text: `Note: ${m[1]}` })],

  // Failures.
  [
    /source "([^"]+)": credential "([^"]+)" is (?:not configured|empty)/,
    (m, ctx) => error(`${m[1]}: the "${ctx.label(m[1], m[2])}" field is empty.`),
  ],
  [
    /Tableau Server is too old/,
    () =>
      error(
        "This Tableau Server is too old to connect to: it needs version 2019.4 or later. Use “From files” instead, or ask your Tableau administrator about an upgrade.",
      ),
  ],
  [
    /(?:→|status) (40[13])\b/,
    (m) =>
      error(
        `The server refused the credentials (error ${m[1]}). Check that they are correct and that the account has the access the guide describes.`,
      ),
  ],
  [
    /\/api\/[\d.]+\/auth\/signin → 404\b/,
    () =>
      error(
        "The Tableau server answered “not found”. Check the site address, and that “Tableau version” matches your server (or leave it on “Detect automatically”).",
      ),
  ],
  [
    /→ 404\b/,
    () =>
      error(
        "The server answered “not found”. Check the address: it should be the one from the guide.",
      ),
  ],
  [
    /→ (5\d\d)\b/,
    (m) => error(`The server had a problem (error ${m[1]}). Try again in a few minutes.`),
  ],
  [
    /Unable to connect|ConnectionRefused|ECONNREFUSED|ENOTFOUND|getaddrinfo|fetch failed|timed out|certificate/i,
    () =>
      error("Couldn't reach the server. Check the address and your internet or VPN connection."),
  ],
  [/: invalid config$/, () => null],
  [
    /^\s+sources\[(\d+)\]\.(\w+): (.*)$/,
    (m, ctx) => {
      const { id, name } = ctx.source(+m[1]) ?? { id: "", name: "A source" };
      return error(`${name}: "${ctx.label(id, m[2])}" ${m[3]}.`);
    },
    "raw",
  ],
  [
    /^no \.tds, \.tdsx, \.twb or \.twbx file under/,
    () => error("No Tableau files were found in the selected folder."),
  ],
];

/**
 * Turns one engine line (cli/src/commands/build.ts progress, or an error) into { kind, text } for
 * people, or null to show it only under "Technical details". `ctx.summary` collects counts;
 * `ctx.label(sourceId, key)` and `ctx.source(index)` name form fields and sources.
 */
export function humanize(raw, ctx) {
  const line = raw.replace(/^error:\s*/, "");
  for (const [pattern, toLine, on] of RULES) {
    const m = pattern.exec(on === "raw" ? raw : line);
    if (m) return toLine(m, ctx);
  }
  if (raw.startsWith("error:") || /^\S.*Error\b/.test(raw))
    return error(`Something went wrong: ${line}`);
  return null;
}
