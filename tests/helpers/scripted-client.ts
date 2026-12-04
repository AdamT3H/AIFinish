import type { ChatClient, ChatRequest, ChatResponse, TokenUsage, ToolCall } from '../../src/llm/types';

export type ScriptedReply =
  | string
  | Error
  | { readonly content?: string; readonly toolCalls?: readonly ToolCall[]; readonly usage?: TokenUsage };

/** Фейкова модель: віддає заздалегідь задані відповіді по черзі і запамʼятовує запити. */
export class ScriptedClient implements ChatClient {
  readonly model: string;
  readonly requests: ChatRequest[] = [];
  private readonly replies: ScriptedReply[];

  constructor(replies: ScriptedReply[], model = 'scripted-test-model') {
    this.replies = [...replies];
    this.model = model;
  }

  async chat(request: ChatRequest): Promise<ChatResponse> {
    this.requests.push({ ...request, messages: [...request.messages] });
    const next = this.replies.shift();
    if (next === undefined) throw new Error('ScriptedClient: відповіді скінчилися');
    if (next instanceof Error) throw next;
    if (typeof next === 'string') return { content: next, usage: { inputTokens: 100, outputTokens: 20 } };
    return {
      content: next.content ?? '',
      ...(next.toolCalls !== undefined ? { toolCalls: next.toolCalls } : {}),
      usage: next.usage ?? { inputTokens: 100, outputTokens: 20 },
    };
  }
}

/** Скорочення: відповідь моделі з одним викликом інструмента. */
export function call(name: string, args: unknown, usage?: TokenUsage): ScriptedReply {
  return { toolCalls: [{ name, arguments: args }], ...(usage !== undefined ? { usage } : {}) };
}
