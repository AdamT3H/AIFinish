import type { MileageHistory, MileageRecord } from '../mileage/schema';

export type StoreWriteResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: 'not_found' | 'duplicate_id' };

/**
 * Сховище історій пробігу. Асинхронне, бо друга реалізація — Supabase.
 * Помилки, які можна передбачити, повертаються як результат, а не винятком.
 */
export interface MileageStore {
  get(vehicleId: string): Promise<MileageHistory | undefined>;
  put(history: MileageHistory): Promise<void>;
  add(vehicleId: string, record: MileageRecord): Promise<StoreWriteResult>;
}
