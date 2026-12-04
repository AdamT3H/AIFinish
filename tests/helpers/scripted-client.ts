import type { ChatClient, ChatRequest, ChatResponse } from '../../src/llm/types';

/** Фейкова модель: віддає заздалегідь задані відповіді по черзі і запамʼятовує запити. */
export class ScriptedClient implements ChatClient {
  readonly model = 'scripted-test-model';
  readonly requests: ChatRequest[] = [];
  private readonly replies: Array<string | Error>;

  constructor(replies: Array<string | Error>) {
    this.replies = [...replies];
  }

  async chat(request: ChatRequest): Promise<ChatResponse> {
    this.requests.push({ ...request, messages: [...request.messages] });
    const next = this.replies.shift();
    if (next === undefined) throw new Error('ScriptedClient: відповіді скінчилися');
    if (next instanceof Error) throw next;
    return { content: next, usage: { inputTokens: 100, outputTokens: 20 } };
  }
}
