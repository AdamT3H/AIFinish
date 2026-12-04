/**
 * Трасування викликів моделі: обгортка над будь-яким ChatClient.
 * Кожен виклик — окремий запис: модель, токени входу/виходу/кешовані, час.
 * Те, що провайдер не повідомив, лишається `null` («не повідомлено»).
 */
import type { ChatClient, ChatRequest, ChatResponse } from './types';

export interface ModelCallTrace {
  readonly ts: string;
  readonly label: string;
  readonly model: string;
  readonly ms: number;
  readonly ok: boolean;
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly cachedInputTokens: number | null;
  readonly toolCalls: number;
  readonly error?: string;
}

export class TracingChatClient implements ChatClient {
  readonly model: string;
  readonly calls: ModelCallTrace[] = [];
  private readonly inner: ChatClient;
  private readonly label: string;
  private readonly now: () => number;

  constructor(inner: ChatClient, label: string, now: () => number = Date.now) {
    this.inner = inner;
    this.model = inner.model;
    this.label = label;
    this.now = now;
  }

  async chat(request: ChatRequest): Promise<ChatResponse> {
    const t0 = this.now();
    const ts = new Date().toISOString();
    try {
      const res = await this.inner.chat(request);
      this.calls.push({
        ts, label: this.label, model: this.model, ms: this.now() - t0, ok: true,
        inputTokens: res.reported?.inputTokens ?? null,
        outputTokens: res.reported?.outputTokens ?? null,
        cachedInputTokens: res.reported?.cachedInputTokens ?? null,
        toolCalls: res.toolCalls?.length ?? 0,
      });
      return res;
    } catch (e) {
      this.calls.push({
        ts, label: this.label, model: this.model, ms: this.now() - t0, ok: false,
        inputTokens: null, outputTokens: null, cachedInputTokens: null, toolCalls: 0,
        error: e instanceof Error ? e.message : String(e),
      });
      throw e;
    }
  }
}
