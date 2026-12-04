/**
 * Власний агентний цикл (компонент 2): модель → виклики інструментів →
 * результати назад моделі, доки не викликано фінальний інструмент або не
 * спрацював ліміт. Ліміти перевіряються ПЕРЕД кожним викликом моделі, тому
 * прогін зупиняється сам, без ще одного платного чи довгого кроку.
 */
import { addUsage, ChatClientError, totalTokens, ZERO_USAGE } from '../llm/types';
import type { ChatClient, ChatMessage, TokenUsage, ToolSpec } from '../llm/types';
import type { ToolResult } from '../tools/mileage-tools';

export interface AgentTool {
  readonly spec: ToolSpec;
  run(args: unknown): Promise<ToolResult<unknown>>;
}

export interface AgentBudget {
  readonly maxSteps: number;
  readonly maxTokens: number;
  readonly maxWallMs: number;
}

export const DEFAULT_BUDGET: AgentBudget = { maxSteps: 8, maxTokens: 30_000, maxWallMs: 300_000 };

export type StopReason =
  | 'completed'
  | 'step_limit'
  | 'token_budget'
  | 'time_limit'
  | 'model_unavailable'
  | 'quota_exhausted';

export type AgentTraceEvent =
  | { readonly type: 'model'; readonly step: number; readonly ms: number; readonly usage: TokenUsage; readonly toolCalls: readonly string[]; readonly text: string }
  | { readonly type: 'tool'; readonly step: number; readonly ms: number; readonly tool: string; readonly ok: boolean; readonly error?: string }
  | { readonly type: 'stop'; readonly step: number; readonly reason: StopReason; readonly usage: TokenUsage; readonly elapsedMs: number; readonly detail?: string };

export interface AgentRunResult<T> {
  readonly stopReason: StopReason;
  readonly value?: T;
  readonly steps: number;
  readonly usage: TokenUsage;
  readonly elapsedMs: number;
  readonly trace: readonly AgentTraceEvent[];
}

export interface AgentLoopOptions {
  readonly client: ChatClient;
  readonly system: string;
  readonly task: string;
  readonly tools: readonly AgentTool[];
  /** Інструмент, успішний виклик якого завершує прогін; його `data` — результат. */
  readonly finalTool: string;
  readonly budget?: AgentBudget;
  /** Годинник; підміняється в тестах. */
  readonly now?: () => number;
}

const NUDGE = 'You must use the tools. Finish only by calling submitReport.';

export async function runAgentLoop<T>(options: AgentLoopOptions): Promise<AgentRunResult<T>> {
  const budget = options.budget ?? DEFAULT_BUDGET;
  const now = options.now ?? Date.now;
  const started = now();
  const tools = new Map(options.tools.map((t) => [t.spec.name, t]));
  const specs = options.tools.map((t) => t.spec);
  const messages: ChatMessage[] = [
    { role: 'system', content: options.system },
    { role: 'user', content: options.task },
  ];
  const trace: AgentTraceEvent[] = [];
  let usage: TokenUsage = ZERO_USAGE;
  let steps = 0;

  const stop = (reason: StopReason, detail?: string, value?: T): AgentRunResult<T> => {
    const elapsedMs = now() - started;
    trace.push({ type: 'stop', step: steps, reason, usage, elapsedMs, ...(detail !== undefined ? { detail } : {}) });
    return { stopReason: reason, ...(value !== undefined ? { value } : {}), steps, usage, elapsedMs, trace };
  };

  for (;;) {
    if (steps >= budget.maxSteps) return stop('step_limit', `${steps} / ${budget.maxSteps} кроків`);
    if (totalTokens(usage) >= budget.maxTokens) {
      return stop('token_budget', `${totalTokens(usage)} / ${budget.maxTokens} токенів`);
    }
    if (now() - started >= budget.maxWallMs) return stop('time_limit', `${now() - started} / ${budget.maxWallMs} мс`);

    steps++;
    const t0 = now();
    let response;
    try {
      response = await options.client.chat({ messages, tools: specs });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      return stop(e instanceof ChatClientError && e.kind === 'quota' ? 'quota_exhausted' : 'model_unavailable', message);
    }
    usage = addUsage(usage, response.usage);
    const calls = response.toolCalls ?? [];
    trace.push({
      type: 'model', step: steps, ms: now() - t0, usage: response.usage,
      toolCalls: calls.map((c) => c.name), text: response.content.slice(0, 500),
    });
    messages.push({ role: 'assistant', content: response.content, toolCalls: calls });

    if (calls.length === 0) {
      messages.push({ role: 'user', content: NUDGE });
      continue;
    }

    for (const call of calls) {
      const t1 = now();
      const tool = tools.get(call.name);
      let result: ToolResult<unknown>;
      if (tool === undefined) {
        result = { ok: false, error: { code: 'unknown_tool', message: `немає інструмента ${call.name}` } };
      } else {
        try {
          result = await tool.run(call.arguments);
        } catch (e) {
          result = { ok: false, error: { code: 'internal', message: e instanceof Error ? e.message : String(e) } };
        }
      }
      trace.push({
        type: 'tool', step: steps, ms: now() - t1, tool: call.name, ok: result.ok,
        ...(result.ok ? {} : { error: `${result.error.code}: ${result.error.message}` }),
      });
      messages.push({ role: 'tool', toolName: call.name, content: JSON.stringify(result) });
      if (call.name === options.finalTool && result.ok) return stop('completed', undefined, result.data as T);
    }
  }
}
