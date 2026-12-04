/**
 * Метрики виявлення аномалій на рівні запису.
 * Передбачення — множина ключів `vehicleId/recordId`, які система позначила.
 */
import type { RecordLabel, ScenarioKind } from '../synthetic/generate';

export interface FlagScore {
  readonly truePositives: number;
  readonly falsePositives: number;
  readonly falseNegatives: number;
  readonly precision: number;
  readonly recall: number;
  readonly f1: number;
  /** Частка пасток (легітимних дивностей), які система позначила. */
  readonly trapFalseAlarmRate: number;
  readonly traps: number;
  readonly recallByKind: Readonly<Partial<Record<ScenarioKind, { found: number; total: number }>>>;
  readonly trapsFlaggedByKind: Readonly<Partial<Record<ScenarioKind, { flagged: number; total: number }>>>;
}

export function flagKey(vehicleId: string, recordId: string): string {
  return `${vehicleId}/${recordId}`;
}

function ratio(a: number, b: number): number {
  return b === 0 ? 0 : a / b;
}

export function scoreFlags(predicted: ReadonlySet<string>, labels: readonly RecordLabel[]): FlagScore {
  const anomalies = labels.filter((l) => l.anomaly);
  const traps = labels.filter((l) => !l.anomaly);
  const anomalyKeys = new Set(anomalies.map((l) => flagKey(l.vehicleId, l.recordId)));

  let tp = 0;
  for (const key of predicted) if (anomalyKeys.has(key)) tp++;
  const fp = predicted.size - tp;
  const fn = anomalyKeys.size - tp;
  const precision = ratio(tp, tp + fp);
  const recall = ratio(tp, tp + fn);
  const f1 = ratio(2 * precision * recall, precision + recall);

  const recallByKind: Partial<Record<ScenarioKind, { found: number; total: number }>> = {};
  for (const l of anomalies) {
    const e = recallByKind[l.kind] ?? { found: 0, total: 0 };
    recallByKind[l.kind] = {
      found: e.found + (predicted.has(flagKey(l.vehicleId, l.recordId)) ? 1 : 0),
      total: e.total + 1,
    };
  }
  const trapsFlaggedByKind: Partial<Record<ScenarioKind, { flagged: number; total: number }>> = {};
  let trapsFlagged = 0;
  for (const l of traps) {
    const hit = predicted.has(flagKey(l.vehicleId, l.recordId));
    if (hit) trapsFlagged++;
    const e = trapsFlaggedByKind[l.kind] ?? { flagged: 0, total: 0 };
    trapsFlaggedByKind[l.kind] = { flagged: e.flagged + (hit ? 1 : 0), total: e.total + 1 };
  }

  return {
    truePositives: tp,
    falsePositives: fp,
    falseNegatives: fn,
    precision,
    recall,
    f1,
    trapFalseAlarmRate: ratio(trapsFlagged, traps.length),
    traps: traps.length,
    recallByKind,
    trapsFlaggedByKind,
  };
}
