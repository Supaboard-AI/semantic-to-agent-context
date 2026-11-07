/**
 * Runs the benchmark (docs/plans/benchmark.md): every question under every condition, scored by
 * executing the agent's SQL. Calls a model through an AI gateway and costs money, so a person
 * starts it; CI never does.
 *
 * Usage: bun run bench --gateway openrouter|vercel [--model <id>] [--conditions schema,index,tree]
 *                      [--effort medium] [--limit N] [--only id1,id2] [--concurrency 4]
 *        bun run bench --gateway openrouter --list-models [anthropic/]
 * The key comes from OPENROUTER_API_KEY or AI_GATEWAY_API_KEY, and the model from --model or else
 * S2AC_BENCH_MODEL (both can live in .env).
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { type AgentRun, runAgent } from "./agent.ts";
import { CONDITIONS, type Condition, sampleContext, systemPrompt } from "./conditions.ts";
import { createSampleDb, type Db } from "./db.ts";
import { type Effort, GATEWAYS, Gateway, type GatewayId } from "./gateway.ts";
import { CATEGORIES, loadQuestions, type Question } from "./questions.ts";
import { contains } from "./score.ts";

export interface Verdict extends AgentRun {
  id: string;
  category: Question["category"];
  condition: Condition;
  correct: boolean;
  /** Why it was scored wrong, when it was. */
  why?: string;
}

/** Scores one run: SQL against the gold result, or `cannot_answer` on an unanswerable question. */
export async function score(
  q: Question,
  run: AgentRun,
  db: Db,
): Promise<Pick<Verdict, "correct" | "why">> {
  if (!q.answerable) {
    return run.outcome === "cannot_answer"
      ? { correct: true }
      : { correct: false, why: `expected cannot_answer, got ${run.outcome}` };
  }
  if (run.outcome === "error") return { correct: false, why: `error: ${run.error ?? "unknown"}` };
  if (run.outcome !== "sql" || run.sql === undefined) return { correct: false, why: run.outcome };
  try {
    const [got, gold] = [await db.query(run.sql), await db.query(q.gold ?? "")];
    return contains(got, gold) ? { correct: true } : { correct: false, why: "different result" };
  } catch (error) {
    return {
      correct: false,
      why: `SQL error: ${error instanceof Error ? error.message.split("\n")[0] : error}`,
    };
  }
}

export function summarize(verdicts: Verdict[], header: string): string {
  const pct = (xs: Verdict[]) =>
    xs.length === 0
      ? "–"
      : `${Math.round((100 * xs.filter((v) => v.correct).length) / xs.length)}%`;
  const mean = (xs: Verdict[], f: (v: Verdict) => number) =>
    xs.length === 0 ? 0 : xs.reduce((n, v) => n + f(v), 0) / xs.length;
  const rows = CONDITIONS.filter((c) => verdicts.some((v) => v.condition === c)).map((c) => {
    const vs = verdicts.filter((v) => v.condition === c);
    return [
      c,
      `${pct(vs)} (${vs.filter((v) => v.correct).length}/${vs.length})`,
      ...CATEGORIES.map((cat) => pct(vs.filter((v) => v.category === cat))),
      Math.round(
        mean(vs, (v) => v.usage.input + v.usage.cache_read + v.usage.cache_write),
      ).toString(),
      Math.round(mean(vs, (v) => v.usage.output)).toString(),
      (mean(vs, (v) => v.ms) / 1000).toFixed(1),
      mean(vs, (v) => v.turns).toFixed(1),
    ];
  });
  const head = [
    "condition",
    "accuracy",
    ...CATEGORIES,
    "input tokens",
    "output tokens",
    "seconds",
    "turns",
  ];
  const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
  const wrong = verdicts.filter((v) => !v.correct).map((v) => `- ${v.condition} ${v.id}: ${v.why}`);
  return [
    `# Benchmark: ${header}`,
    "",
    line(head),
    line(head.map(() => "---")),
    ...rows.map(line),
    "",
    "Tokens and seconds are means per question; input tokens include cached ones.",
    "",
    "## Wrong answers",
    "",
    ...(wrong.length > 0 ? wrong : ["None."]),
    "",
  ].join("\n");
}

async function pool<T, R>(items: T[], size: number, f: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await f(items[i] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
  return out;
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({
    args: Bun.argv.slice(2),
    allowPositionals: true,
    options: {
      gateway: { type: "string", default: "openrouter" },
      model: { type: "string" },
      "list-models": { type: "boolean" },
      conditions: { type: "string", default: CONDITIONS.join(",") },
      effort: { type: "string", default: "medium" },
      limit: { type: "string" },
      only: { type: "string" },
      concurrency: { type: "string", default: "4" },
    },
  });
  const gatewayId = values.gateway as GatewayId;
  if (!(gatewayId in GATEWAYS))
    throw new Error(`--gateway must be one of: ${Object.keys(GATEWAYS).join(", ")}`);
  const keyEnv = GATEWAYS[gatewayId].keyEnv;
  const apiKey = Bun.env[keyEnv];
  if (!apiKey) {
    console.error(`set ${keyEnv} (for example in .env) to use --gateway ${gatewayId}`);
    process.exit(2);
  }
  const gateway = new Gateway(gatewayId, apiKey);
  const available = await gateway.models();
  if (values["list-models"]) {
    const prefix = positionals[0] ?? "";
    console.log(available.filter((m) => m.startsWith(prefix)).join("\n"));
    process.exit(0);
  }
  const model = values.model ?? (Bun.env["S2AC_BENCH_MODEL"] || undefined);
  if (model === undefined || !available.includes(model)) {
    const vendor = model?.split("/")[0] ?? "anthropic";
    console.error(
      `${model === undefined ? "set --model or S2AC_BENCH_MODEL" : `${gatewayId} doesn't serve "${model}"`}. Some ${vendor}/ models it does serve:\n  ${available
        .filter((m) => m.startsWith(`${vendor}/`))
        .slice(-15)
        .join("\n  ")}\n(all of them: --list-models ${vendor}/)`,
    );
    process.exit(2);
  }
  const conditions = values.conditions.split(",") as Condition[];
  for (const c of conditions)
    if (!(CONDITIONS as readonly string[]).includes(c)) throw new Error(`unknown condition ${c}`);
  let questions = await loadQuestions();
  if (values.only) questions = questions.filter((q) => values.only?.split(",").includes(q.id));
  if (values.limit) questions = questions.slice(0, Number(values.limit));

  const db = await createSampleDb();
  const schema = await db.schema();
  const context = sampleContext();
  const runId = new Date().toISOString().replace(/[:.]/g, "-");
  const dir = join(import.meta.dir, "../results", runId);
  await mkdir(dir, { recursive: true });
  const header = `${model} via ${gatewayId}, effort ${values.effort}, ${questions.length} question(s), run ${runId}`;
  console.error(`benchmark: ${header} → ${dir}`);

  const jobs = conditions.flatMap((condition) => questions.map((q) => ({ condition, q })));
  let done = 0;
  const verdicts = await pool(jobs, Number(values.concurrency), async ({ condition, q }) => {
    const run = await runAgent({
      gateway,
      model,
      effort: values.effort as Effort,
      condition,
      system: systemPrompt(condition, schema, context),
      question: q.question,
      db,
      context,
    });
    const verdict: Verdict = {
      id: q.id,
      category: q.category,
      condition,
      ...run,
      ...(await score(q, run, db)),
    };
    console.error(
      `[${++done}/${jobs.length}] ${condition} ${q.id}: ${verdict.correct ? "ok" : `wrong (${verdict.why})`}`,
    );
    return verdict;
  });

  await Bun.write(
    join(dir, "verdicts.jsonl"),
    verdicts.map((v) => JSON.stringify(v)).join("\n") + "\n",
  );
  const summary = summarize(verdicts, header);
  await Bun.write(join(dir, "summary.md"), summary);
  console.log(summary);
  db.close();
}
