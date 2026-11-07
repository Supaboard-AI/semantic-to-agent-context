/** Question sets (docs/plans/benchmark.md §3), validated on load. */
import { join } from "node:path";

export const CATEGORIES = [
  "metric",
  "opaque",
  "breakdown",
  "filtered",
  "wording",
  "model",
  "unanswerable",
] as const;
export type Category = (typeof CATEGORIES)[number];

export interface Question {
  id: string;
  category: Category;
  question: string;
  /** DuckDB SQL; absent when `answerable` is false. */
  gold?: string;
  answerable: boolean;
  /** A fixture metric whose Metabase-compiled query must match the gold answer. */
  bi_query?: string;
}

export const SAMPLE_QUESTIONS = join(import.meta.dir, "../questions/metabase-sample.yaml");

export async function loadQuestions(file = SAMPLE_QUESTIONS): Promise<Question[]> {
  const raw = Bun.YAML.parse(await Bun.file(file).text()) as {
    version: number;
    questions: Record<string, unknown>[];
  };
  if (raw.version !== 1) throw new Error(`${file}: version must be 1`);
  const seen = new Set<string>();
  return raw.questions.map((q, i) => {
    const at = `${file}: questions[${i}]`;
    const id = q["id"];
    if (typeof id !== "string" || !/^[a-z0-9_]+$/.test(id) || seen.has(id)) {
      throw new Error(`${at}: needs a unique snake_case id`);
    }
    seen.add(id);
    if (!(CATEGORIES as readonly unknown[]).includes(q["category"]))
      throw new Error(`${at}: unknown category`);
    if (typeof q["question"] !== "string") throw new Error(`${at}: needs a question`);
    const answerable = q["answerable"] !== false;
    if (answerable !== (typeof q["gold"] === "string")) {
      throw new Error(`${at}: answerable questions need gold SQL, and unanswerable ones none`);
    }
    return {
      id,
      category: q["category"] as Category,
      question: q["question"],
      answerable,
      ...(typeof q["gold"] === "string" ? { gold: q["gold"] } : {}),
      ...(typeof q["bi_query"] === "string" ? { bi_query: q["bi_query"] } : {}),
    };
  });
}
