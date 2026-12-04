/**
 * Структурований вивід із валідацією і повтором.
 *
 * Відповідь моделі — недовірений текст. Вона проходить JSON.parse, zod-схему
 * і додаткову предметну перевірку (`validate`). Якщо щось не так — модель
 * отримує перелік помилок і ще одну спробу, але не більше `maxAttempts`.
 */
import { z } from 'zod';

import { formatZodIssues } from '../mileage/schema';
import { addUsage, ChatClientError, ZERO_USAGE } from '../llm/types';
import type { ChatClient, ChatMessage, TokenUsage } from '../llm/types';

export const DEFAULT_MAX_ATTEMPTS = 3;

export interface StructuredCallOptions<T> {
  readonly client: ChatClient;
  readonly messages: readonly ChatMessage[];
  readonly schema: z.ZodType<T>;
  /** Перевірки, яких схема не виражає. Порожній масив — усе гаразд. */
  readonly validate?: (value: T) => string[];
  readonly maxAttempts?: number;
}

export interface StructuredCallError {
  readonly code: 'invalid_model_output' | 'model_unavailable' | 'quota_exhausted';
  readonly message: string;
  readonly attempts: number;
  readonly issues: readonly string[];
}

export type StructuredResult<T> =
  | { readonly ok: true; readonly value: T; readonly attempts: number; readonly usage: TokenUsage }
  | { readonly ok: false; readonly error: StructuredCallError; readonly usage: TokenUsage };

/** Дістає JSON із відповіді: прямо або з першої `{` до останньої `}` (якщо модель додала обгортку). */
export function extractJson(text: string): unknown {
  const trimmed = text.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start === -1 || end <= start) throw new Error('у відповіді немає JSON-обʼєкта');
    return JSON.parse(trimmed.slice(start, end + 1));
  }
}

function check<T>(content: string, schema: z.ZodType<T>, validate?: (v: T) => string[]):
  { ok: true; value: T } | { ok: false; issues: string[] } {
  let json: unknown;
  try {
    json = extractJson(content);
  } catch (e) {
    return { ok: false, issues: [`невалідний JSON: ${e instanceof Error ? e.message : String(e)}`] };
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) return { ok: false, issues: formatZodIssues(parsed.error) };
  const extra = validate?.(parsed.data) ?? [];
  return extra.length > 0 ? { ok: false, issues: extra } : { ok: true, value: parsed.data };
}

export async function callStructured<T>(options: StructuredCallOptions<T>): Promise<StructuredResult<T>> {
  const maxAttempts = Math.max(1, options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS);
  const jsonSchema = z.toJSONSchema(options.schema) as Record<string, unknown>;
  const messages: ChatMessage[] = [...options.messages];
  let usage: TokenUsage = ZERO_USAGE;
  let issues: string[] = [];

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let content: string;
    try {
      const res = await options.client.chat({ messages, jsonSchema });
      usage = addUsage(usage, res.usage);
      content = res.content;
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      const code = e instanceof ChatClientError && e.kind === 'quota' ? 'quota_exhausted' : 'model_unavailable';
      return {
        ok: false,
        error: { code, message, attempts: attempt, issues: [] },
        usage,
      };
    }
    const result = check(content, options.schema, options.validate);
    if (result.ok) return { ok: true, value: result.value, attempts: attempt, usage };
    issues = result.issues;
    messages.push(
      { role: 'assistant', content },
      {
        role: 'user',
        content:
          'Your previous answer failed validation:\n'
          + issues.map((i) => `- ${i}`).join('\n')
          + '\nReturn the corrected JSON object only, matching the schema.',
      },
    );
  }
  return {
    ok: false,
    error: {
      code: 'invalid_model_output',
      message: `відповідь моделі не пройшла перевірку за ${maxAttempts} спроб`,
      attempts: maxAttempts,
      issues,
    },
    usage,
  };
}
