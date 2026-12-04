export interface ChatMessage {
  readonly role: 'system' | 'user' | 'assistant';
  readonly content: string;
}

export interface ChatRequest {
  readonly messages: readonly ChatMessage[];
  /** JSON Schema для структурованого виводу; провайдер може її ігнорувати. */
  readonly jsonSchema?: Record<string, unknown>;
}

export interface TokenUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
}

export interface ChatResponse {
  readonly content: string;
  readonly usage: TokenUsage;
}

/** Мінімальний контракт до будь-якої моделі. У тестах — фейк без мережі. */
export interface ChatClient {
  readonly model: string;
  chat(request: ChatRequest): Promise<ChatResponse>;
}

/** Модель недоступна: мережа, таймаут, HTTP-помилка, незрозуміла відповідь сервера. */
export class ChatClientError extends Error {
  override readonly name = 'ChatClientError';
}

export function addUsage(a: TokenUsage, b: TokenUsage): TokenUsage {
  return { inputTokens: a.inputTokens + b.inputTokens, outputTokens: a.outputTokens + b.outputTokens };
}

export const ZERO_USAGE: TokenUsage = { inputTokens: 0, outputTokens: 0 };
