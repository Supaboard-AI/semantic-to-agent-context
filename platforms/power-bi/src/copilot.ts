/**
 * The `Copilot/` folder of a semantic model (docs/plans/platforms.md §10): AI instructions,
 * example prompts and the AI data schema (synonyms and AI visibility). Verified answers are
 * PBIR visual definitions we don't map; they are reported as a gap.
 */
import { type Synonyms, synonymKey } from "./linguistic.ts";

export interface CopilotContext {
  instructions?: string;
  examples: string[];
  synonyms: Synonyms;
  /** Keys (see `synonymKey`) the author hid from AI. */
  hidden: Set<string>;
  /** Verified-answer files, kept out. */
  verifiedAnswers: string[];
  /** Files that weren't valid JSON. */
  unreadable: string[];
}

interface SchemaObject {
  name?: string;
  visibility?: string;
  synonyms?: string[];
}
interface SchemaTable extends SchemaObject {
  columns?: SchemaObject[];
  measures?: SchemaObject[];
  hierarchies?: SchemaObject[];
}

/** `files` is keyed by path relative to the semantic model folder. */
export function readCopilot(files: Readonly<Record<string, string>>): CopilotContext | undefined {
  const paths = Object.keys(files).filter((p) => p.startsWith("Copilot/"));
  if (paths.length === 0) return undefined;
  const out: CopilotContext = {
    examples: [],
    synonyms: new Map(),
    hidden: new Set(),
    verifiedAnswers: [],
    unreadable: [],
  };
  const json = <T>(path: string): T | undefined => {
    const text = files[path];
    if (text === undefined) return undefined;
    try {
      return JSON.parse(text) as T;
    } catch {
      out.unreadable.push(path);
      return undefined;
    }
  };
  const instructions = files["Copilot/Instructions/instructions.md"]?.trim();
  if (instructions) out.instructions = instructions;
  const prompts = json<{ prompts?: unknown[] }>("Copilot/examplePrompts.json")?.prompts ?? [];
  out.examples = prompts.filter((p): p is string => typeof p === "string" && p.trim() !== "");
  const schema = json<{ tables?: SchemaTable[] }>("Copilot/schema.json");
  for (const table of schema?.tables ?? []) {
    if (table.name === undefined) continue;
    add(out, synonymKey(table.name), table);
    for (const child of [...(table.columns ?? []), ...(table.measures ?? [])]) {
      if (child.name !== undefined) add(out, synonymKey(table.name, child.name), child);
    }
  }
  out.verifiedAnswers = paths
    .filter((p) => p.startsWith("Copilot/VerifiedAnswers/definitions/"))
    .sort();
  return out;
}

function add(out: CopilotContext, key: string, o: SchemaObject): void {
  const synonyms = (o.synonyms ?? []).filter((s) => typeof s === "string" && s.trim() !== "");
  if (synonyms.length > 0) out.synonyms.set(key, [...new Set(synonyms)].sort());
  if (o.visibility === "Hidden") out.hidden.add(key);
}
