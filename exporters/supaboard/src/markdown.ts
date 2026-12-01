/**
 * `supaboard-context.md`: the whole context tree as one markdown file, handed to Supaboard as is
 * (no API connection). Pure and deterministic: it reshapes the context builder's files, so it
 * can't drift from them. Each file becomes a section; its headings move down one level under the
 * part it belongs to, and links keep only their text.
 *
 * A file Supaboard wouldn't ingest (limits.ts) becomes `supaboard-context/`: one file per part,
 * split further when a part alone is too big, and an `INDEX.md` saying which file holds what.
 */
import { compareCodeUnits } from "@s2ac/core";
import { fits, type Limits, SUPABOARD_LIMITS } from "./limits.ts";

export const MARKDOWN_FILE = "supaboard-context.md";
export const MARKDOWN_DIR = "supaboard-context";

/** Parts in reading order: what to read first, then reference material. */
const PARTS: Array<{ kind: string; title: string; slug: string; generated?: "gaps" | "security" }> =
  [
    { kind: "index", title: "Overview", slug: "overview" },
    { kind: "gaps", title: "Known gaps", slug: "known-gaps", generated: "gaps" },
    { kind: "security", title: "Security", slug: "security", generated: "security" },
    { kind: "domain", title: "Domains", slug: "domains" },
    { kind: "glossary", title: "Glossary", slug: "glossary" },
    { kind: "metric", title: "Metrics", slug: "metrics" },
    { kind: "entity", title: "Tables", slug: "tables" },
    { kind: "example", title: "Worked examples", slug: "examples" },
    { kind: "ir_spec", title: "How to read the metric IR", slug: "ir-spec" },
  ];

const RULES = [
  "- Each section starts with an HTML comment naming the file it came from. A mention of a file name, such as `ir-spec.md` or `metrics/<source>/<metric>.md`, means the section with that name.",
  "- Answer with a metric only as its section defines it. If a metric isn't here, say so; never invent one.",
];

export interface MarkdownOptions {
  /** Body of the "Known gaps" part (`knownGaps`); omitted when undefined. */
  gaps?: string | undefined;
  /** Body of the "Security" part (`securityReport`); omitted when undefined. */
  security?: string | undefined;
  /** What one output file may hold; defaults to Supaboard's knowledge-file caps. */
  limits?: Limits;
}

interface Section {
  path: string;
  text: string;
}

/** The output files by path: `supaboard-context.md`, or `supaboard-context/*.md` when too big. */
export function renderMarkdown(
  files: ReadonlyMap<string, string>,
  title: string,
  options: MarkdownOptions = {},
): Map<string, string> {
  const limits = options.limits ?? SUPABOARD_LIMITS;
  const manifest = JSON.parse(files.get("manifest.json") ?? '{"files":[]}') as {
    files: Array<{ path: string; kind: string }>;
  };
  const section = (path: string, body: string): Section => ({
    path,
    text: `<!-- file: ${path} -->\n\n${demote(unlink(body)).trim()}`,
  });
  const parts = PARTS.map((part) => ({
    ...part,
    sections:
      part.generated !== undefined
        ? options[part.generated] === undefined
          ? []
          : [section(`(generated) ${part.title.toLowerCase()}`, options[part.generated] ?? "")]
        : manifest.files
            .filter((f) => f.kind === part.kind)
            .map((f) => f.path)
            .sort(compareCodeUnits)
            .map((path) => section(path, files.get(path) ?? "")),
  })).filter((part) => part.sections.length > 0);

  const single = doc([
    `# ${title}`,
    [
      "This one document is the full business context: metric definitions, tables, examples and the rules for turning a metric's IR into a query.",
      ...RULES,
    ].join("\n"),
    ...parts.flatMap((part) => [`# ${part.title}`, ...part.sections.map((s) => s.text)]),
  ]);
  if (fits(single, limits)) return new Map([[MARKDOWN_FILE, single]]);

  // Too big for one knowledge file: one file per part, each part packed into as few as fit.
  const out = new Map<string, string>();
  const index: string[] = [];
  for (const part of parts) {
    const header = (n?: number) =>
      [
        `# ${title}: ${part.title}${n === undefined ? "" : `, part ${n}`}`,
        "One of several files that together hold the full business context; `INDEX.md` says which file holds what.",
      ].join("\n\n");
    const groups: Section[][] = [];
    for (const s of part.sections) {
      const last = groups.at(-1);
      if (last && fits(doc([header(groups.length), ...[...last, s].map((x) => x.text)]), limits)) {
        last.push(s);
      } else if (fits(doc([header(groups.length + 1), s.text]), limits)) {
        groups.push([s]);
      } else {
        throw new Error(`${s.path} alone is over Supaboard's knowledge-file limit`);
      }
    }
    groups.forEach((group, i) => {
      const n = groups.length === 1 ? undefined : i + 1;
      const name = `${part.slug}${n === undefined ? "" : `-${n}`}.md`;
      out.set(`${MARKDOWN_DIR}/${name}`, doc([header(n), ...group.map((s) => s.text)]));
      index.push(
        `## \`${name}\`: ${part.title}${n === undefined ? "" : `, part ${n}`}\n\n${group.map((s) => `- \`${s.path}\``).join("\n")}`,
      );
    });
  }
  out.set(
    `${MARKDOWN_DIR}/INDEX.md`,
    doc([
      `# ${title}`,
      [
        "The full business context (metric definitions, tables, examples and the rules for turning a metric's IR into a query) is too big for one file, so it is split into the files listed below. Read the overview first.",
        ...RULES,
        "- Below, each file lists the sections it holds, so a file name mentioned in the text tells you which file to read.",
      ].join("\n"),
      ...index,
    ]),
  );
  return out;
}

function doc(blocks: string[]): string {
  return `${blocks.join("\n\n")}\n`;
}

/** One more `#` on every heading outside code fences. */
function demote(markdown: string): string {
  let fence: string | undefined;
  return markdown
    .split("\n")
    .map((line) => {
      const marker = /^(`{3,}|~{3,})(.*)$/.exec(line);
      if (marker !== null) {
        const [, ticks = "", rest = ""] = marker;
        if (fence === undefined) fence = ticks;
        // A closing fence: the same character, at least as long, nothing after it.
        else if (ticks[0] === fence[0] && ticks.length >= fence.length && rest.trim() === "")
          fence = undefined;
        return line;
      }
      return fence === undefined && /^#{1,5} /.test(line) ? `#${line}` : line;
    })
    .join("\n");
}

/** Links between files mean nothing in one document: keep the text, drop targets and anchors. */
export function unlink(markdown: string): string {
  return markdown
    .replace(/^<a id="[^"]*"><\/a>\n\n?/gm, "")
    .replace(/\[([^\]]*)\]\([^)\s]*\)/g, "$1");
}
