/**
 * What one Supaboard knowledge file may hold (backend `95c6cd87`, read-only): at most 1,000,000
 * bytes of text (`src/agents/services.go` `maxKnowledgeText`, mem1 `ingest/pipeline.ts`
 * `MAX_BYTES`) and at most 500 chunks (`MAX_CHUNKS`).
 */
export interface Limits {
  bytes: number;
  chunks: number;
}

export const SUPABOARD_LIMITS: Limits = { bytes: 1_000_000, chunks: 500 };

export function fits(text: string, limits: Limits): boolean {
  return Buffer.byteLength(text) <= limits.bytes && ingestChunks(text) <= limits.chunks;
}

const MAX_TOKENS = 512;
const approxTokens = (s: string): number => Math.ceil(s.length / 4);

/**
 * How many chunks mem1 cuts a markdown file into: a port of `sectionProse`
 * (`services/mem1-sidecar/src/knowledge/ingest/prose-section.ts`). Headings start a section, and
 * sections over 512 tokens split by paragraph, sentence, then length.
 * ponytail: a copy, so it drifts if mem1 changes its chunker; re-check it when Supaboard does.
 */
export function ingestChunks(text: string): number {
  let n = 0;
  for (const sec of pieces(text.split(/(?=^#{1,6}\s)/m))) {
    if (approxTokens(sec) <= MAX_TOKENS) {
      n++;
      continue;
    }
    for (const para of splitBy(sec.split(/\n{2,}/), "\n\n")) {
      if (approxTokens(para) <= MAX_TOKENS) {
        n++;
        continue;
      }
      for (const sent of splitBy(para.split(/(?<=[.!?])\s+/), " ")) {
        n += approxTokens(sent) <= MAX_TOKENS ? 1 : hardSplit(sent);
      }
    }
  }
  return n;
}

function pieces(parts: string[]): string[] {
  return parts.map((s) => s.trim()).filter(Boolean);
}

function splitBy(parts: string[], joiner: string): string[] {
  const out: string[] = [];
  let buf = "";
  for (const p of parts) {
    const candidate = buf ? buf + joiner + p : p;
    if (approxTokens(candidate) > MAX_TOKENS && buf) {
      out.push(buf);
      buf = p;
    } else buf = candidate;
  }
  if (buf) out.push(buf);
  // mem1 drops empty chunks at the end; an all-blank piece counts as none.
  return out.filter((c) => c.trim());
}

/** Number of pieces mem1's `hardSplit` cuts an unbroken run into. */
function hardSplit(text: string): number {
  const maxChars = MAX_TOKENS * 4;
  let n = 0;
  let start = 0;
  while (start < text.length) {
    let end = start + maxChars;
    if (end < text.length) {
      const ws = text.lastIndexOf(" ", end);
      if (ws > start) end = ws;
    }
    if (text.slice(start, end).trim()) n++;
    start = end;
    while (start < text.length && text[start] === " ") start++;
  }
  return n;
}
