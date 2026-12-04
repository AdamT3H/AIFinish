import type { MileageHistory, MileageRecord } from '../mileage/schema';
import type { MileageStore, StoreWriteResult } from './types';

/** Сховище в памʼяті: для CLI, тестів і прогонів evals. */
export class MemoryMileageStore implements MileageStore {
  private readonly histories = new Map<string, MileageHistory>();

  async get(vehicleId: string): Promise<MileageHistory | undefined> {
    const h = this.histories.get(vehicleId);
    // Копія: викликач не може змінити вміст сховища в обхід `add`.
    return h === undefined ? undefined : structuredClone(h);
  }

  async put(history: MileageHistory): Promise<void> {
    this.histories.set(history.vehicleId, structuredClone(history));
  }

  async add(vehicleId: string, record: MileageRecord): Promise<StoreWriteResult> {
    const h = this.histories.get(vehicleId);
    if (h === undefined) return { ok: false, code: 'not_found' };
    if (h.records.some((r) => r.id === record.id)) return { ok: false, code: 'duplicate_id' };
    h.records.push(structuredClone(record));
    return { ok: true };
  }
}
