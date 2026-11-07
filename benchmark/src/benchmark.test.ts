// Everything in the benchmark that doesn't call the model (docs/plans/benchmark.md §6).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { metabaseSampleModel } from "@s2ac/core/testing";
import { runAgent } from "./agent.ts";
import { sampleContext, systemPrompt } from "./conditions.ts";
import { createSampleDb, type Db, type Result } from "./db.ts";
import { type Completion, Gateway, type GatewayId, type ToolCall } from "./gateway.ts";
import { loadQuestions, type Question } from "./questions.ts";
import { score, summarize, type Verdict } from "./run.ts";
import { contains } from "./score.ts";

let db: Db;
let questions: Question[];
beforeAll(async () => {
  db = await createSampleDb();
  questions = await loadQuestions();
});
afterAll(() => db.close());

describe("data and questions", () => {
  test("the data is the same on every run", async () => {
    const other = await createSampleDb();
    const sql = 'SELECT COUNT(*), SUM("TOTAL"), MAX("CREATED_AT") FROM "PUBLIC"."ORDERS"';
    expect(await other.query(sql)).toEqual(await db.query(sql));
    other.close();
  });

  test("every gold query runs and returns rows", async () => {
    expect(questions.length).toBeGreaterThanOrEqual(40);
    for (const q of questions.filter((x) => x.answerable)) {
      const result = await db.query(q.gold ?? "");
      expect(`${q.id}: ${result.rows.length > 0}`).toBe(`${q.id}: true`);
    }
  });

  test("gold equals what Metabase's own compiled SQL returns on the same data", async () => {
    const metrics = new Map(metabaseSampleModel().metrics.map((m) => [m.id, m]));
    const checked = questions.filter((q) => q.bi_query !== undefined);
    expect(checked.length).toBeGreaterThanOrEqual(5);
    for (const q of checked) {
      const bi = metrics.get(q.bi_query ?? "")?.native_query?.text ?? "";
      const [biResult, gold] = [await db.query(bi), await db.query(q.gold ?? "")];
      expect(`${q.id}: ${contains(biResult, gold) && contains(gold, biResult)}`).toBe(
        `${q.id}: true`,
      );
    }
  });
});

describe("scoring", () => {
  const r = (columns: string[], rows: Result["rows"]): Result => ({ columns, rows });
  const gold = r(
    ["cat", "rev"],
    [
      ["A", 10.004],
      ["B", 20],
    ],
  );

  test("column order, row order, extra columns and rounding don't matter", () => {
    expect(
      contains(
        r(
          ["revenue", "category"],
          [
            [20, "B"],
            [10, "A"],
          ],
        ),
        gold,
      ),
    ).toBe(true);
    expect(
      contains(
        r(
          ["c", "n", "r"],
          [
            ["A", 3, "10.00"],
            ["B", 4, 20],
          ],
        ),
        gold,
      ),
    ).toBe(true);
  });

  test("different values, missing rows and missing columns do", () => {
    expect(
      contains(
        r(
          ["c", "r"],
          [
            ["A", 10.1],
            ["B", 20],
          ],
        ),
        gold,
      ),
    ).toBe(false);
    expect(contains(r(["c", "r"], [["A", 10]]), gold)).toBe(false);
    expect(contains(r(["r"], [[10], [20]]), gold)).toBe(false);
    // A ratio given as a percentage is a different number.
    expect(contains(r(["x"], [[90.5]]), r(["x"], [[0.905]]))).toBe(false);
  });

  test("dates compare by their ISO form", () => {
    expect(contains(r(["d"], [["2025-01-01"]]), r(["d"], [["2025-01-01T00:00:00"]]))).toBe(true);
  });

  test("unanswerable questions need cannot_answer; SQL errors are wrong", async () => {
    const base = {
      turns: 1,
      tool_calls: {},
      usage: { input: 0, output: 0, cache_read: 0, cache_write: 0 },
      ms: 0,
    };
    const unanswerable = questions.find((q) => !q.answerable) as Question;
    const revenue = questions.find((q) => q.id === "m_revenue") as Question;
    expect(
      await score(unanswerable, { ...base, outcome: "cannot_answer", reason: "no cost data" }, db),
    ).toEqual({ correct: true });
    expect(
      (await score(unanswerable, { ...base, outcome: "sql", sql: "SELECT 1" }, db)).correct,
    ).toBe(false);
    expect(
      await score(revenue, { ...base, outcome: "sql", sql: "SELECT SUM(total) FROM orders" }, db),
    ).toEqual({ correct: true });
    expect(
      (await score(revenue, { ...base, outcome: "sql", sql: "SELECT nope" }, db)).why,
    ).toStartWith("SQL error");
    // A failed request shows the gateway's reason, so a billing or key problem is obvious.
    const failed = { ...base, outcome: "error" as const, error: "vercel POST → 402: no credit" };
    expect((await score(revenue, failed, db)).why).toBe("error: vercel POST → 402: no credit");
  });
});

describe("conditions and the agent loop", () => {
  test("each condition adds context to the same instructions", async () => {
    const schema = await db.schema();
    const context = sampleContext();
    const [s, i, t] = (["schema", "index", "tree"] as const).map((c) =>
      systemPrompt(c, schema, context),
    );
    expect(s).toContain('"PUBLIC"."ORDERS"');
    expect(s).not.toContain("INDEX.md");
    expect(i).toContain("## Business context (INDEX.md)");
    expect(i).toContain("[Revenue](metrics/sample/revenue.md)");
    expect(t).toContain("read_context_file");
  });

  /** A gateway whose `fetch` returns scripted completions and records each request body. */
  function scripted(id: GatewayId, replies: Array<Partial<Completion["choices"][number]>>) {
    const bodies: Record<string, unknown>[] = [];
    const fetchFn = async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      const reply = replies.shift() ?? {};
      return Response.json({
        choices: [{ finish_reason: "tool_calls", message: { content: null }, ...reply }],
        usage: {
          prompt_tokens: 150,
          completion_tokens: 10,
          prompt_tokens_details: { cached_tokens: 50 },
        },
      });
    };
    return { gateway: new Gateway(id, "key", fetchFn), bodies };
  }
  const call = (name: string, args: object, id = name): ToolCall => ({
    id,
    type: "function",
    function: { name, arguments: JSON.stringify(args) },
  });
  const message = (...tool_calls: ToolCall[]) => ({
    message: {
      content: null,
      tool_calls,
      reasoning_details: [{ type: "reasoning.encrypted", data: "x" }],
    },
  });

  test("explores with run_sql, reads context in the tree condition, then submits", async () => {
    const { gateway, bodies } = scripted("openrouter", [
      message(
        call("read_context_file", { path: "metrics/sample/revenue.md" }, "a"),
        call("run_sql", { sql: "SELECT SUM(total) FROM orders" }, "b"),
      ),
      message(call("submit_answer", { sql: "SELECT SUM(total) FROM orders" })),
    ]);
    const run = await runAgent({
      gateway,
      model: "anthropic/m",
      effort: "medium",
      condition: "tree",
      system: "S",
      question: "Revenue?",
      db,
      context: sampleContext(),
    });
    expect(run).toMatchObject({
      outcome: "sql",
      sql: "SELECT SUM(total) FROM orders",
      turns: 2,
      tool_calls: { read_context_file: 1, run_sql: 1, submit_answer: 1 },
    });
    expect(run.usage).toEqual({ input: 200, output: 20, cache_read: 100, cache_write: 0 });

    const [first, second] = bodies as Array<{
      messages: Array<Record<string, unknown>>;
      tools: Array<{ function: { name: string } }>;
    }>;
    expect(first).toMatchObject({
      model: "anthropic/m",
      tool_choice: "auto",
      reasoning: { effort: "medium" },
      cache_control: { type: "ephemeral" },
    });
    expect(first?.tools.map((t) => t.function.name)).toContain("read_context_file");
    // The assistant turn (with its reasoning) goes back, then one tool message per call, in order.
    const tail = second?.messages.slice(-3) ?? [];
    expect(tail[0]).toMatchObject({
      role: "assistant",
      reasoning_details: [{ type: "reasoning.encrypted" }],
    });
    expect(tail.slice(1).map((m) => m["tool_call_id"])).toEqual(["a", "b"]);
    expect(String(tail[1]?.["content"])).toContain("# Metric: Revenue");
  });

  test("Vercel takes the cache marker on the system message, not the request", async () => {
    const { gateway, bodies } = scripted("vercel", [
      message(call("cannot_answer", { reason: "no cost data" })),
    ]);
    await runAgent({
      gateway,
      model: "openai/m",
      effort: "low",
      condition: "schema",
      system: "S",
      question: "Profit?",
      db,
      context: new Map(),
    });
    const body = bodies[0] as {
      cache_control?: unknown;
      messages: Array<Record<string, unknown>>;
      tools: Array<{ function: { name: string } }>;
    };
    expect(body.cache_control).toBeUndefined();
    expect(body.messages[0]).toEqual({
      role: "system",
      content: "S",
      cache_control: { type: "ephemeral" },
    });
    expect(body.tools.map((t) => t.function.name)).not.toContain("read_context_file");
  });

  test("a turn without a tool call gets one nudge; a content filter stops the run; bad JSON is reported", async () => {
    const nudged = scripted("openrouter", [
      { finish_reason: "stop", message: { content: "It's 42." } },
      message({ id: "x", type: "function", function: { name: "run_sql", arguments: "{not json" } }),
      message(call("cannot_answer", { reason: "no cost data" })),
    ]);
    const run = await runAgent({
      gateway: nudged.gateway,
      model: "m",
      effort: "medium",
      condition: "schema",
      system: "S",
      question: "Profit?",
      db,
      context: new Map(),
    });
    expect(run).toMatchObject({ outcome: "cannot_answer", reason: "no cost data", turns: 3 });
    const third = nudged.bodies[2] as { messages: Array<Record<string, unknown>> };
    expect(third.messages.at(-1)).toMatchObject({
      role: "tool",
      tool_call_id: "x",
      content: "error: the arguments were not valid JSON",
    });

    const filtered = scripted("openrouter", [
      { finish_reason: "content_filter", message: { content: null } },
    ]);
    const stopped = await runAgent({
      gateway: filtered.gateway,
      model: "m",
      effort: "medium",
      condition: "schema",
      system: "S",
      question: "?",
      db,
      context: new Map(),
    });
    expect(stopped).toMatchObject({ outcome: "refusal", reason: "content_filter", turns: 1 });
  });

  test("gateway errors stop the run with the status, never the key", async () => {
    const gateway = new Gateway(
      "vercel",
      "secret-gateway-key",
      async () => new Response('{"error":{"message":"bad model"}}', { status: 404 }),
    );
    const run = await runAgent({
      gateway,
      model: "nope",
      effort: "medium",
      condition: "schema",
      system: "S",
      question: "?",
      db,
      context: new Map(),
    });
    expect(run.outcome).toBe("error");
    expect(run.error).toContain("vercel POST /chat/completions → 404");
    expect(run.error).not.toContain("secret-gateway-key");
  });

  test("the summary reports accuracy per condition and category, and lists wrong answers", () => {
    const v = (condition: Verdict["condition"], correct: boolean): Verdict => ({
      id: "m_revenue",
      category: "metric",
      condition,
      correct,
      outcome: "sql",
      turns: 2,
      tool_calls: {},
      usage: { input: 10, output: 5, cache_read: 0, cache_write: 0 },
      ms: 1500,
      ...(correct ? {} : { why: "different result" }),
    });
    const md = summarize([v("schema", false), v("index", true)], "test");
    expect(md).toContain("| schema | 0% (0/1) | 0% |");
    expect(md).toContain("| index | 100% (1/1) | 100% |");
    expect(md).toContain("- schema m_revenue: different result");
  });
});
