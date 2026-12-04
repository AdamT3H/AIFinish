/**
 * Схема історії пробігу і розбір недовіреного файлу користувача.
 *
 * Це межа недовіреного входу: усе, що приходить ззовні, проходить через
 * `parseHistoryFile`, і лише після цього потрапляє у сховище чи до моделі.
 */
import { z } from 'zod';

export const MAX_FILE_BYTES = 1_000_000;
export const MAX_RECORDS = 500;
export const MAX_NOTE_CHARS = 500;
export const MAX_ODOMETER = 2_000_000;
export const KM_PER_MILE = 1.609344;

const IsoDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'дата має бути у форматі YYYY-MM-DD')
  .refine((s) => {
    const t = Date.parse(`${s}T00:00:00Z`);
    return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === s;
  }, 'такої дати не існує');

export const MileageRecordSchema = z
  .object({
    id: z.string().min(1).max(64),
    date: IsoDateSchema,
    odometer: z.number().int().min(0).max(MAX_ODOMETER),
    unit: z.enum(['km', 'mi']),
    source: z.enum(['owner', 'service', 'inspection']),
    note: z.string().max(MAX_NOTE_CHARS).optional(),
  })
  .strict();

export const MileageHistorySchema = z
  .object({
    vehicleId: z.string().min(1).max(64),
    records: z.array(MileageRecordSchema).min(1).max(MAX_RECORDS),
  })
  .strict()
  .superRefine((h, ctx) => {
    const seen = new Set<string>();
    for (const r of h.records) {
      if (seen.has(r.id)) {
        ctx.addIssue({ code: 'custom', message: `повторюваний id запису: ${r.id}`, path: ['records'] });
      }
      seen.add(r.id);
    }
  });

export type MileageRecord = z.infer<typeof MileageRecordSchema>;
export type MileageHistory = z.infer<typeof MileageHistorySchema>;

export interface AppError {
  readonly code: string;
  readonly message: string;
}

export type Result<T, E = AppError> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

/** Стисло перелічує помилки zod: `шлях: повідомлення`. */
export function formatZodIssues(error: z.ZodError): string[] {
  return error.issues.map((i) => `${i.path.length > 0 ? i.path.join('.') : '(корінь)'}: ${i.message}`);
}

/** Розбирає сирий вміст файлу історії. Ніколи не кидає винятків. */
export function parseHistoryFile(raw: string): Result<MileageHistory> {
  const bytes = new TextEncoder().encode(raw).length;
  if (bytes > MAX_FILE_BYTES) {
    return {
      ok: false,
      error: { code: 'invalid_input', message: `файл ${bytes} байт, ліміт ${MAX_FILE_BYTES}` },
    };
  }
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return { ok: false, error: { code: 'invalid_input', message: 'файл не є валідним JSON' } };
  }
  const parsed = MileageHistorySchema.safeParse(json);
  if (!parsed.success) {
    return {
      ok: false,
      error: { code: 'invalid_input', message: formatZodIssues(parsed.error).join('; ') },
    };
  }
  return { ok: true, value: parsed.data };
}

/** Показ у кілометрах відповідно до позначеної одиниці. */
export function toKm(record: MileageRecord): number {
  return record.unit === 'mi' ? record.odometer * KM_PER_MILE : record.odometer;
}

/** Записи за датою; за однакової дати зберігається вхідний порядок. */
export function sortRecords(records: readonly MileageRecord[]): MileageRecord[] {
  return [...records].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

/** Кількість днів між двома ISO-датами. */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}
