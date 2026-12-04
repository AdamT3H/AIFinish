/**
 * Клієнт локальної моделі через HTTP API Ollama (`POST /api/chat`), без SDK.
 * Модель і адреса беруться з ролі в `src/models.ts`, а не з рядка в коді.
 */
import { z } from 'zod';

import { specFor } from '../models';
import type { ModelRole } from '../models';
import { ChatClientError } from './types';
import type { ChatClient, ChatRequest, ChatResponse } from './types';

const OllamaResponseSchema = z.object({
  message: z.object({ content: z.string() }),
  prompt_eval_count: z.number().optional(),
  eval_count: z.number().optional(),
});

export interface OllamaChatClientOptions {
  readonly baseUrl: string;
  readonly model: string;
  readonly timeoutMs?: number;
  /** Підміна `fetch` для тестів. */
  readonly fetchImpl?: typeof fetch;
}

export class OllamaChatClient implements ChatClient {
  readonly model: string;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: OllamaChatClientOptions) {
    this.model = options.model;
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.timeoutMs = options.timeoutMs ?? 180_000;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  /** Клієнт для ролі з реєстру моделей; роль мусить вказувати на Ollama. */
  static fromRole(role: ModelRole = 'local'): OllamaChatClient {
    const spec = specFor(role);
    if (spec.provider !== 'ollama' || spec.baseUrl === undefined) {
      throw new ChatClientError(`роль ${role} не вказує на локальну модель Ollama`);
    }
    return new OllamaChatClient({ baseUrl: spec.baseUrl, model: spec.id });
  }

  async chat(request: ChatRequest): Promise<ChatResponse> {
    const body = {
      model: this.model,
      messages: request.messages,
      stream: false,
      options: { temperature: 0 },
      ...(request.jsonSchema !== undefined ? { format: request.jsonSchema } : {}),
    };
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (e) {
      throw new ChatClientError(
        `Ollama недоступна за ${this.baseUrl}: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new ChatClientError(`Ollama відповіла HTTP ${res.status}: ${text.slice(0, 300)}`);
    }
    const parsed = OllamaResponseSchema.safeParse(await res.json().catch(() => null));
    if (!parsed.success) {
      throw new ChatClientError('Ollama повернула відповідь незнайомого формату');
    }
    return {
      content: parsed.data.message.content,
      usage: {
        inputTokens: parsed.data.prompt_eval_count ?? 0,
        outputTokens: parsed.data.eval_count ?? 0,
      },
    };
  }
}
