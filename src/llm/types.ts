export interface ToolCall {
  readonly name: string;
  /** Аргументи від моделі — недовірені, кожен інструмент валідує їх сам. */
  readonly arguments: unknown;
}

export interface ChatMessage {
  readonly role: 'system' | 'user' | 'assistant' | 'tool';
  readonly content: string;
  /** Виклики інструментів, які зробила модель (role = 'assistant'). */
  readonly toolCalls?: readonly ToolCall[];
  /** Чий результат у `content` (role = 'tool'). */
  readonly toolName?: string;
}

export interface ToolSpec {
  readonly name: string;
  readonly description: string;
  /** JSON Schema аргументів. */
  readonly parameters: Record<string, unknown>;
}

export interface ChatRequest {
  readonly messages: readonly ChatMessage[];
  /** JSON Schema для структурованого виводу; провайдер може її ігнорувати. */
  readonly jsonSchema?: Record<string, unknown>;
  readonly tools?: readonly ToolSpec[];
}

export interface TokenUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
}

/** Токени так, як їх повідомив провайдер; `null` — не повідомлено (а не 0). */
export interface ReportedUsage {
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly cachedInputTokens: number | null;
}

export interface ChatResponse {
  readonly content: string;
  readonly toolCalls?: readonly ToolCall[];
  /** Для бюджету: неповідомлене рахується як 0. */
  readonly usage: TokenUsage;
  /** Для трас: як повідомив провайдер. */
  readonly reported?: ReportedUsage;
}

/** Мінімальний контракт до будь-якої моделі. У тестах — фейк без мережі. */
export interface ChatClient {
  readonly model: string;
  chat(request: ChatRequest): Promise<ChatResponse>;
}

/**
 * Модель недоступна. `kind: 'quota'` — провайдер відмовив через ліміт (HTTP 429):
 * окрема причина зупинки, бо повтор до скидання квоти не допоможе.
 */
export class ChatClientError extends Error {
  override readonly name = 'ChatClientError';
  readonly kind: 'unavailable' | 'quota';

  constructor(message: string, kind: 'unavailable' | 'quota' = 'unavailable') {
    super(message);
    this.kind = kind;
  }
}

export function addUsage(a: TokenUsage, b: TokenUsage): TokenUsage {
  return { inputTokens: a.inputTokens + b.inputTokens, outputTokens: a.outputTokens + b.outputTokens };
}

export function totalTokens(u: TokenUsage): number {
  return u.inputTokens + u.outputTokens;
}

export const ZERO_USAGE: TokenUsage = { inputTokens: 0, outputTokens: 0 };
