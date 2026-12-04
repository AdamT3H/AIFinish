import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { flagKey, scoreFlags } from '../src/evals/metrics';
import { MileageHistorySchema } from '../src/mileage/schema';
import { ANOMALY_KINDS, generateDataset, TRAP_KINDS } from '../src/synthetic/generate';
import type { RecordLabel } from '../src/synthetic/generate';

describe('generateDataset', () => {
  const ds = generateDataset(20261204, 40);

  it('детермінований: той самий seed — той самий набір', () => {
    expect(generateDataset(20261204, 40)).toEqual(ds);
    expect(generateDataset(1, 40)).not.toEqual(ds);
  });

  it('збігається із закоміченим data/synthetic/dataset.json', () => {
    expect(JSON.parse(readFileSync('data/synthetic/dataset.json', 'utf8'))).toEqual(ds);
  });

  it('кожна історія проходить ту саму схему, що й вхід користувача', () => {
    for (const h of ds.histories) expect(MileageHistorySchema.safeParse(h.history).success).toBe(true);
  });

  it('містить кожен вид аномалії і пастки, мітки посилаються на наявні записи', () => {
    const labels = ds.histories.flatMap((h) => h.labels);
    for (const k of [...ANOMALY_KINDS, ...TRAP_KINDS]) expect(labels.some((l) => l.kind === k)).toBe(true);
    for (const h of ds.histories) {
      const ids = new Set(h.history.records.map((r) => r.id));
      for (const l of h.labels) expect(ids.has(l.recordId)).toBe(true);
    }
  });

  it('скручування дає показ, менший за попередній; тихе — ні', () => {
    for (const h of ds.histories) {
      for (const l of h.labels) {
        const i = h.history.records.findIndex((r) => r.id === l.recordId);
        const prev = h.history.records[i - 1]!.odometer;
        const cur = h.history.records[i]!.odometer;
        if (l.kind === 'rollback') expect(cur).toBeLessThan(prev);
        if (l.kind === 'stealth_rollback') expect(cur).toBeGreaterThan(prev);
      }
    }
  });
});

describe('scoreFlags', () => {
  const labels: RecordLabel[] = [
    { vehicleId: 'V', recordId: 'a', kind: 'rollback', anomaly: true },
    { vehicleId: 'V', recordId: 'b', kind: 'unit_mismatch', anomaly: true },
    { vehicleId: 'V', recordId: 't', kind: 'odometer_replaced', anomaly: false },
  ];

  it('рахує precision, recall, F1 і хибні тривоги на пастках', () => {
    const s = scoreFlags(new Set([flagKey('V', 'a'), flagKey('V', 't'), flagKey('V', 'x')]), labels);
    expect(s).toMatchObject({ truePositives: 1, falsePositives: 2, falseNegatives: 1, trapFalseAlarmRate: 1 });
    expect(s.precision).toBeCloseTo(1 / 3);
    expect(s.recall).toBeCloseTo(1 / 2);
    expect(s.f1).toBeCloseTo(0.4);
    expect(s.recallByKind).toEqual({ rollback: { found: 1, total: 1 }, unit_mismatch: { found: 0, total: 1 } });
  });

  it('порожнє передбачення — нулі, а не NaN', () => {
    expect(scoreFlags(new Set(), labels)).toMatchObject({ precision: 0, recall: 0, f1: 0 });
  });
});
