/**
 * Інструменти над сховищем. Аргументи — `unknown`, бо з компонентом 2 їх
 * передаватиме модель. Жоден інструмент не кидає винятків: помилка — це
 * результат, який можна показати моделі.
 */
import { z } from 'zod';

import { formatZodIssues, MileageRecordSchema } from '../mileage/schema';
import type { MileageHistory, MileageRecord } from '../mileage/schema';
import type { MileageStore } from '../store/types';

export interface ToolError {
  readonly code: 'invalid_args' | 'not_found' | 'duplicate_id' | 'internal' | 'forbidden' | 'unknown_tool';
  readonly message: string;
}

export type ToolResult<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly error: ToolError };

const GetArgsSchema = z.object({ vehicleId: z.string().min(1).max(64) }).strict();
const AddArgsSchema = z
  .object({ vehicleId: z.string().min(1).max(64), record: MileageRecordSchema })
  .strict();

function internal(e: unknown): ToolResult<never> {
  return { ok: false, error: { code: 'internal', message: e instanceof Error ? e.message : String(e) } };
}

export async function getMileageHistory(
  store: MileageStore,
  args: unknown,
): Promise<ToolResult<MileageHistory>> {
  const parsed = GetArgsSchema.safeParse(args);
  if (!parsed.success) {
    return { ok: false, error: { code: 'invalid_args', message: formatZodIssues(parsed.error).join('; ') } };
  }
  try {
    const h = await store.get(parsed.data.vehicleId);
    if (h === undefined) {
      return { ok: false, error: { code: 'not_found', message: `авто ${parsed.data.vehicleId} не знайдено` } };
    }
    return { ok: true, data: h };
  } catch (e) {
    return internal(e);
  }
}

export async function addMileageRecord(
  store: MileageStore,
  args: unknown,
): Promise<ToolResult<MileageRecord>> {
  const parsed = AddArgsSchema.safeParse(args);
  if (!parsed.success) {
    return { ok: false, error: { code: 'invalid_args', message: formatZodIssues(parsed.error).join('; ') } };
  }
  const { vehicleId, record } = parsed.data;
  try {
    const res = await store.add(vehicleId, record);
    if (!res.ok) {
      const message = res.code === 'not_found'
        ? `авто ${vehicleId} не знайдено`
        : `запис з id ${record.id} уже існує`;
      return { ok: false, error: { code: res.code, message } };
    }
    return { ok: true, data: record };
  } catch (e) {
    return internal(e);
  }
}
