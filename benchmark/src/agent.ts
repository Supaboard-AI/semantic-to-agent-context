/**
 * The agent under test: a tool loop over an AI gateway (docs/plans/benchmark.md §2). Each question
 * gets a hard turn cap, and its tokens and tool calls are counted. No model fallbacks: a fallback
 * would change the model being measured.
 */
import type { Condition } from "./conditions.ts";
import type { Db } from "./db.ts";
import type { ChatMessage, Effort, Gateway, ToolCall, ToolSpec } from "./gateway.ts";

export const MAX_TURNS = 10;
const ROWS_SHOWN = 50;

export interface AgentRun {
  outcome: "sql" | "cannot_answer" | "no_answer" | "refusal" | "error";
  sql?: string;
  reason?: string;
  turns: number;
  tool_calls: Record<string, number>;
  usage: { input: number; output: number; cache_read: number; cache_write: number };
  ms: number;
  error?: string;
}

const tool = (
  name: string,
  description: string,
  arg: string,
  argDescription: string,
): ToolSpec => ({
  type: "function",
  function: {
    name,
    description,
    strict: true,
    parameters: {
      type: "object",
      properties: { [arg]: { type: "string", description: argDescription } },
      required: [arg],
      additionalProperties: false,
    },
  },
});

const RUN_SQL = tool(
  "run_sql",
  `Run a read-only DuckDB SQL query and see up to ${ROWS_SHOWN} rows of its result.`,
  "sql",
  "DuckDB SQL",
);
const SUBMIT = tool(
  "submit_answer",
  "Give your final answer: the one SQL query whose result answers the question.",
  "sql",
  "DuckDB SQL",
);
const CANNOT = tool(
  "cannot_answer",
  "Say that the data can't answer the question, and why. Use instead of guessing.",
  "reason",
  "Why it can't be answered",
);
const READ = tool(
  "read_context_file",
  "Read a business context file, by its path relative to INDEX.md.",
  "path",
  "e.g. metrics/sample/revenue.md",
);

export interface AgentInput {
  gateway: Gateway;
  model: string;
  effort: Effort;
  condition: Condition;
  system: string;
  question: string;
  db: Db;
  context: ReadonlyMap<string, string>;
}

export async function runAgent(input: AgentInput): Promise<AgentRun> {
  const tools = [RUN_SQL, SUBMIT, CANNOT, ...(input.condition === "tree" ? [READ] : [])];
  const messages: ChatMessage[] = [
    { role: "system", content: input.system },
    { role: "user", content: input.question },
  ];
  const run: AgentRun = {
    outcome: "no_answer",
    turns: 0,
    tool_calls: {},
    usage: { input: 0, output: 0, cache_read: 0, cache_write: 0 },
    ms: 0,
  };
  const start = performance.now();
  let nudged = false;
  try {
    while (run.turns < MAX_TURNS) {
      run.turns++;
      const completion = await input.gateway.complete({
        model: input.model,
        effort: input.effort,
        messages,
        tools,
      });
      const u = completion.usage ?? {};
      const cached = u.prompt_tokens_details?.cached_tokens ?? 0;
      const written = u.prompt_tokens_details?.cache_write_tokens ?? 0;
      // prompt_tokens includes cached tokens in the Chat Completions format.
      run.usage.input += (u.prompt_tokens ?? 0) - cached - written;
      run.usage.cache_read += cached;
      run.usage.cache_write += written;
      run.usage.output += u.completion_tokens ?? 0;

      const choice = completion.choices[0];
      if (choice === undefined) throw new Error("the gateway returned no choices");
      if (choice.finish_reason === "content_filter") {
        run.outcome = "refusal";
        run.reason = "content_filter";
        break;
      }
      const message = choice.message;
      messages.push({
        role: "assistant",
        content: message.content ?? null,
        ...(message.tool_calls?.length ? { tool_calls: message.tool_calls } : {}),
        ...(message.reasoning_details !== undefined
          ? { reasoning_details: message.reasoning_details }
          : {}),
      });
      const calls = message.tool_calls ?? [];
      if (calls.length === 0) {
        if (nudged) break;
        nudged = true;
        messages.push({
          role: "user",
          content: "Give your final answer by calling submit_answer or cannot_answer.",
        });
        continue;
      }

      for (const call of calls) {
        const name = call.function.name;
        run.tool_calls[name] = (run.tool_calls[name] ?? 0) + 1;
        const args = parseArgs(call);
        if (name === "submit_answer" && typeof args?.sql === "string") {
          run.outcome = "sql";
          run.sql = args.sql;
        } else if (name === "cannot_answer") {
          run.outcome = "cannot_answer";
          run.reason = args?.reason ?? "";
        }
        messages.push({
          role: "tool",
          tool_call_id: call.id,
          content: await execute(name, args, input),
        });
      }
      if (run.outcome === "sql" || run.outcome === "cannot_answer") break;
    }
  } catch (error) {
    run.outcome = "error";
    run.error = error instanceof Error ? error.message : String(error);
  }
  run.ms = Math.round(performance.now() - start);
  return run;
}

/** Tool arguments arrive as a JSON string; a model can produce invalid JSON. */
function parseArgs(call: ToolCall): { sql?: string; reason?: string; path?: string } | undefined {
  try {
    const value = JSON.parse(call.function.arguments || "{}");
    return typeof value === "object" && value !== null ? value : undefined;
  } catch {
    return undefined;
  }
}

async function execute(
  name: string,
  args: { sql?: string; path?: string } | undefined,
  input: AgentInput,
): Promise<string> {
  if (args === undefined) return "error: the arguments were not valid JSON";
  if (name === "run_sql") {
    try {
      const result = await input.db.query(args.sql ?? "");
      return JSON.stringify({
        columns: result.columns,
        rows: result.rows.slice(0, ROWS_SHOWN),
        total_rows: result.rows.length,
      });
    } catch (error) {
      return `error: ${error instanceof Error ? error.message : String(error)}`;
    }
  }
  if (name === "read_context_file") {
    const text = input.context.get(args.path ?? "");
    if (text !== undefined) return text;
    return `error: no such file; available: ${[...input.context.keys()].filter((p) => p.endsWith(".md")).join(", ")}`;
  }
  return "recorded";
}
