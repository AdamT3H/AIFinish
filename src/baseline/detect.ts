/**
 * Базовий варіант без моделі — два правила з README:
 *  1) показ не може зменшуватися з часом;
 *  2) понад MAX_KM_PER_DAY км на добу між записами — аномалія.
 */
import { daysBetween, sortRecords, toKm } from '../mileage/schema';
import type { MileageHistory } from '../mileage/schema';

export const MAX_KM_PER_DAY = 1000;

export interface BaselineFlag {
  readonly recordId: string;
  readonly rule: 'decrease' | 'rate';
  readonly detail: string;
}

export function detectBaseline(history: MileageHistory): BaselineFlag[] {
  const recs = sortRecords(history.records);
  const flags: BaselineFlag[] = [];
  for (let i = 1; i < recs.length; i++) {
    const prev = recs[i - 1];
    const cur = recs[i];
    if (prev === undefined || cur === undefined) continue;
    const deltaKm = toKm(cur) - toKm(prev);
    const days = Math.max(1, daysBetween(prev.date, cur.date));
    if (deltaKm < 0) {
      flags.push({
        recordId: cur.id,
        rule: 'decrease',
        detail: `показ зменшився на ${Math.round(-deltaKm)} км відносно ${prev.id}`,
      });
    } else if (deltaKm / days > MAX_KM_PER_DAY) {
      flags.push({
        recordId: cur.id,
        rule: 'rate',
        detail: `${Math.round(deltaKm / days)} км/добу після ${prev.id} (ліміт ${MAX_KM_PER_DAY})`,
      });
    }
  }
  return flags;
}
