/**
 * A small XML reader for Tableau's documents (`.tds`, `.twb`): elements, attributes, text,
 * entities, CDATA, comments and declarations. No namespaces or DTDs; Tableau uses neither in a
 * way we read. Never throws on content: an unclosed element ends at the end of the input.
 */

export interface XmlElement {
  name: string;
  attrs: Record<string, string>;
  children: XmlElement[];
  /** The element's own text (CDATA included), not its children's. */
  text: string;
}

const ENTITIES: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] === "#") {
      const code =
        name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : Number(name.slice(1));
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
}

const ATTR = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

/** Parses a document and returns its root element. */
export function parseXml(text: string): XmlElement {
  const root: XmlElement = { name: "#document", attrs: {}, children: [], text: "" };
  const stack: XmlElement[] = [root];
  let i = 0;
  while (i < text.length) {
    const top = stack[stack.length - 1] as XmlElement;
    const lt = text.indexOf("<", i);
    if (lt < 0) {
      top.text += decodeEntities(text.slice(i));
      break;
    }
    if (lt > i) top.text += decodeEntities(text.slice(i, lt));
    if (text.startsWith("<!--", lt)) {
      i = skipTo(text, "-->", lt);
    } else if (text.startsWith("<![CDATA[", lt)) {
      const end = text.indexOf("]]>", lt);
      top.text += text.slice(lt + 9, end < 0 ? text.length : end);
      i = end < 0 ? text.length : end + 3;
    } else if (text.startsWith("<?", lt)) {
      i = skipTo(text, "?>", lt);
    } else if (text.startsWith("<!", lt)) {
      i = skipTo(text, ">", lt);
    } else if (text[lt + 1] === "/") {
      const gt = text.indexOf(">", lt);
      const name = text.slice(lt + 2, gt < 0 ? text.length : gt).trim();
      // Pop to the matching element; a stray close tag is ignored.
      const at = stack.map((e) => e.name).lastIndexOf(name);
      if (at > 0) stack.length = at;
      i = gt < 0 ? text.length : gt + 1;
    } else {
      const gt = tagEnd(text, lt);
      const body = text.slice(lt + 1, gt);
      const selfClosing = body.endsWith("/");
      const inner = selfClosing ? body.slice(0, -1) : body;
      const nameEnd = inner.search(/[\s]/);
      const name = nameEnd < 0 ? inner : inner.slice(0, nameEnd);
      const attrs: Record<string, string> = {};
      for (const m of (nameEnd < 0 ? "" : inner.slice(nameEnd)).matchAll(ATTR)) {
        attrs[m[1] as string] = decodeEntities(m[2] ?? m[3] ?? "");
      }
      const element: XmlElement = { name, attrs, children: [], text: "" };
      top.children.push(element);
      if (!selfClosing) stack.push(element);
      i = gt + 1;
    }
  }
  return root.children[0] ?? root;
}

function skipTo(text: string, end: string, from: number): number {
  const at = text.indexOf(end, from);
  return at < 0 ? text.length : at + end.length;
}

/** The `>` that ends the tag at `lt`, skipping `>` inside quoted attribute values. */
function tagEnd(text: string, lt: number): number {
  let quote = "";
  for (let i = lt + 1; i < text.length; i++) {
    const c = text[i];
    if (quote !== "") {
      if (c === quote) quote = "";
    } else if (c === '"' || c === "'") quote = c;
    else if (c === ">") return i;
  }
  return text.length;
}

/** Direct children named `name`. */
export function childrenOf(e: XmlElement | undefined, name: string): XmlElement[] {
  return e === undefined ? [] : e.children.filter((c) => c.name === name);
}

/** The first direct child named `name`. */
export function childOf(e: XmlElement | undefined, name: string): XmlElement | undefined {
  return e?.children.find((c) => c.name === name);
}

/** Follows a path of child names, e.g. `childAt(ds, "object-graph", "objects")`. */
export function childAt(e: XmlElement | undefined, ...path: string[]): XmlElement | undefined {
  let at = e;
  for (const name of path) at = childOf(at, name);
  return at;
}

/** Every descendant named `name`, depth first, in document order. */
export function descendants(e: XmlElement | undefined, name: string): XmlElement[] {
  const out: XmlElement[] = [];
  const walk = (x: XmlElement) => {
    for (const c of x.children) {
      if (c.name === name) out.push(c);
      walk(c);
    }
  };
  if (e !== undefined) walk(e);
  return out;
}

/** All text under `e`, children included, in order. */
export function allText(e: XmlElement): string {
  return e.text + e.children.map(allText).join("");
}

const FLAG = /^_\.fcp\.[A-Za-z0-9]+\.(true|false)\.\.\./;

/**
 * Tableau writes feature-flagged twins, `_.fcp.<Feature>.true...x` and `…false...x`. Keeps the
 * `true` form under its plain name and drops the `false` (legacy) one, in names and attributes.
 */
export function resolveFeatureFlags(e: XmlElement): XmlElement {
  const attrs: Record<string, string> = {};
  for (const [k, v] of Object.entries(e.attrs)) {
    const m = FLAG.exec(k);
    if (m === null) attrs[k] = v;
    else if (m[1] === "true") attrs[k.slice(m[0].length)] = v;
  }
  const children: XmlElement[] = [];
  for (const c of e.children) {
    const m = FLAG.exec(c.name);
    if (m?.[1] === "false") continue;
    const kept = resolveFeatureFlags(c);
    if (m !== null) kept.name = c.name.slice(m[0].length);
    children.push(kept);
  }
  return { name: e.name, attrs, children, text: e.text };
}
