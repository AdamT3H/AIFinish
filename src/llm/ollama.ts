/**
 * Клієнт локальної моделі через HTTP API Ollama (`POST /api/chat`), без SDK.
 * Модель і адреса беруться з реєстру `src/models.ts`, а не з рядка в коді.
 */
import { z } from 'zod';

import { specFor } from '../models';
import type { ModelRole, ModelSpec } from '../models';
import { ChatClientError } from './types';
import type { ChatClient, ChatMessage, ChatRequest, ChatResponse, ToolCall } from './types';

const OllamaResponseSchema = z.object({
  message: z.object({
    content: z.string(),
    tool_calls: z
      .array(z.object({ function: z.object({ name: z.string(), arguments: z.unknown() }) }))
      .optional(),
  }),
  prompt_eval_count: z.number().optional(),
  eval_count: z.number().optional(),
});

export interface OllamaChatClientOptions {
  readonly baseUrl: string;
  readonly model: string;
  readonly timeoutMs?: number;
  /** Режим міркувань моделі. За замовчуванням вимкнено: див. D9 у docs/decisions.md. */
  readonly think?: boolean;
  /** Підміна `fetch` для тестів. */
  readonly fetchImpl?: typeof fetch;
}

function toOllamaMessage(m: ChatMessage): Record<string, unknown> {
  if (m.role === 'assistant' && m.toolCalls !== undefined && m.toolCalls.length > 0) {
    return {
      role: 'assistant',
      content: m.content,
      tool_calls: m.toolCalls.map((c) => ({ function: { name: c.name, arguments: c.arguments } })),
    };
  }
  if (m.role === 'tool') return { role: 'tool', content: m.content, tool_name: m.toolName ?? '' };
  return { role: m.role, content: m.content };
}

export class OllamaChatClient implements ChatClient {
  readonly model: string;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly think: boolean;
  private readonly fetchImpl: typeof fetch;

  constructor(options: OllamaChatClientOptions) {
    this.model = options.model;
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.timeoutMs = options.timeoutMs ?? 180_000;
    this.think = options.think ?? false;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  /** Клієнт для моделі з реєстру; вона мусить обслуговуватися Ollama. */
  static fromSpec(spec: ModelSpec): OllamaChatClient {
    if (spec.provider !== 'ollama' || spec.baseUrl === undefined) {
      throw new ChatClientError(`модель ${spec.id} не є локальною моделлю Ollama`);
    }
    return new OllamaChatClient({ baseUrl: spec.baseUrl, model: spec.id });
  }

  static fromRole(role: ModelRole = 'local'): OllamaChatClient {
    return OllamaChatClient.fromSpec(specFor(role));
  }

  async chat(request: ChatRequest): Promise<ChatResponse> {
    const body = {
      model: this.model,
      messages: request.messages.map(toOllamaMessage),
      stream: false,
      think: this.think,
      options: { temperature: 0 },
      ...(request.jsonSchema !== undefined ? { format: request.jsonSchema } : {}),
      ...(request.tools !== undefined && request.tools.length > 0
        ? { tools: request.tools.map((t) => ({ type: 'function', function: t })) }
        : {}),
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
      throw new ChatClientError(
        `Ollama відповіла HTTP ${res.status}: ${text.slice(0, 300)}`,
        res.status === 429 ? 'quota' : 'unavailable',
      );
    }
    const parsed = OllamaResponseSchema.safeParse(await res.json().catch(() => null));
    if (!parsed.success) {
      throw new ChatClientError('Ollama повернула відповідь незнайомого формату');
    }
    const toolCalls: ToolCall[] = (parsed.data.message.tool_calls ?? []).map((c) => ({
      name: c.function.name,
      arguments: c.function.arguments,
    }));
    return {
      content: parsed.data.message.content,
      ...(toolCalls.length > 0 ? { toolCalls } : {}),
      usage: {
        inputTokens: parsed.data.prompt_eval_count ?? 0,
        outputTokens: parsed.data.eval_count ?? 0,
      },
      // Ollama не повідомляє кешовані токени окремо.
      reported: {
        inputTokens: parsed.data.prompt_eval_count ?? null,
        outputTokens: parsed.data.eval_count ?? null,
        cachedInputTokens: null,
      },
    };
  }
}
