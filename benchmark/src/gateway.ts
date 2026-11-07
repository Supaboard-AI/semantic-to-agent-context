/**
 * Model access through an AI gateway (docs/plans/benchmark.md §1): OpenRouter or Vercel AI Gateway,
 * both OpenAI-compatible Chat Completions APIs that route to Anthropic and OpenAI models alike.
 * Plain `fetch`, no SDK: the request is small and the same for both gateways.
 */

export const GATEWAYS = {
  openrouter: { base: "https://openrouter.ai/api/v1", keyEnv: "OPENROUTER_API_KEY" },
  vercel: { base: "https://ai-gateway.vercel.sh/v1", keyEnv: "AI_GATEWAY_API_KEY" },
} as const;
export type GatewayId = keyof typeof GATEWAYS;

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

/** The Chat Completions shapes the benchmark uses. */
export interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}
export type ChatMessage =
  | { role: "system" | "user"; content: string; cache_control?: { type: "ephemeral" } }
  | {
      role: "assistant";
      content: string | null;
      tool_calls?: ToolCall[];
      /** Kept and sent back, so the model resumes its reasoning after tool results. */
      reasoning_details?: unknown;
    }
  | { role: "tool"; tool_call_id: string; content: string };
export interface ToolSpec {
  type: "function";
  function: { name: string; description: string; parameters: object; strict: true };
}
export interface Completion {
  choices: Array<{
    message: { content: string | null; tool_calls?: ToolCall[]; reasoning_details?: unknown };
    finish_reason: string | null;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    prompt_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number };
  };
}

export class GatewayError extends Error {
  override name = "GatewayError";
}

type Fetch = (input: string, init: RequestInit) => Promise<Response>;

export class Gateway {
  readonly #base: string;

  constructor(
    readonly id: GatewayId,
    private readonly apiKey: string,
    private readonly fetchFn: Fetch = fetch,
  ) {
    this.#base = GATEWAYS[id].base;
  }

  async complete(request: {
    model: string;
    effort: Effort;
    messages: ChatMessage[];
    tools: ToolSpec[];
  }): Promise<Completion> {
    const body: Record<string, unknown> = {
      model: request.model,
      messages: request.messages,
      tools: request.tools,
      tool_choice: "auto",
      max_tokens: 16000,
      reasoning: { effort: request.effort },
    };
    // Cache the system prompt, which is the same for every question in a condition. OpenRouter
    // places a breakpoint itself from a top-level marker; Vercel takes it on the message.
    if (this.id === "openrouter") body["cache_control"] = { type: "ephemeral" };
    else {
      body["messages"] = request.messages.map((m, i) =>
        i === 0 && m.role === "system" ? { ...m, cache_control: { type: "ephemeral" } } : m,
      );
    }
    return (await this.#call("POST", "/chat/completions", body)) as Completion;
  }

  /** Model IDs the gateway serves, e.g. `anthropic/claude-…`, `openai/gpt-…`. */
  async models(): Promise<string[]> {
    const body = (await this.#call("GET", "/models")) as { data?: Array<{ id: string }> };
    return (body.data ?? []).map((m) => m.id).sort();
  }

  async #call(method: string, path: string, body?: unknown): Promise<unknown> {
    const response = await this.fetchFn(`${this.#base}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${this.apiKey}`,
        "content-type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    if (!response.ok) {
      // Gateway errors are short JSON messages; never include the request.
      throw new GatewayError(
        `${this.id} ${method} ${path} → ${response.status}: ${text.slice(0, 300)}`,
      );
    }
    return JSON.parse(text);
  }
}
