import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { detectBaseline } from '../src/baseline/detect';
import { MAX_FILE_BYTES, parseHistoryFile, toKm } from '../src/mileage/schema';
import type { MileageHistory } from '../src/mileage/schema';
import { MemoryMileageStore } from '../src/store/memory-store';
import type { MileageStore } from '../src/store/types';
import { addMileageRecord, getMileageHistory } from '../src/tools/mileage-tools';

const DEMO = readFileSync('data/samples/vehicle-demo.json', 'utf8');

function history(records: MileageHistory['records']): MileageHistory {
  return { vehicleId: 'V1', records };
}

describe('parseHistoryFile — межа недовіреного входу', () => {
  it('приймає демо-файл', () => {
    const r = parseHistoryFile(DEMO);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.records).toHaveLength(10);
  });

  it('відхиляє невалідний JSON', () => {
    expect(parseHistoryFile('{nope')).toEqual({
      ok: false,
      error: { code: 'invalid_input', message: 'файл не є валідним JSON' },
    });
  });

  it('відхиляє файл, більший за ліміт, ще до розбору', () => {
    const r = parseHistoryFile(' '.repeat(MAX_FILE_BYTES + 1));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.message).toContain('ліміт');
  });

  it.each([
    ['повторюваний id', { vehicleId: 'V', records: [
      { id: 'a', date: '2020-01-01', odometer: 1, unit: 'km', source: 'owner' },
      { id: 'a', date: '2020-02-01', odometer: 2, unit: 'km', source: 'owner' },
    ] }],
    ['неіснуюча дата', { vehicleId: 'V', records: [{ id: 'a', date: '2020-02-30', odometer: 1, unit: 'km', source: 'owner' }] }],
    ['відʼємний показ', { vehicleId: 'V', records: [{ id: 'a', date: '2020-01-01', odometer: -5, unit: 'km', source: 'owner' }] }],
    ['задовга примітка', { vehicleId: 'V', records: [{ id: 'a', date: '2020-01-01', odometer: 1, unit: 'km', source: 'owner', note: 'x'.repeat(501) }] }],
    ['зайве поле', { vehicleId: 'V', records: [{ id: 'a', date: '2020-01-01', odometer: 1, unit: 'km', source: 'owner', vin: 'X' }] }],
    ['порожня історія', { vehicleId: 'V', records: [] }],
  ])('відхиляє: %s', (_name, value) => {
    const r = parseHistoryFile(JSON.stringify(value));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('invalid_input');
  });
});

describe('detectBaseline', () => {
  it('на демо-файлі позначає помилку введення r04 і легітимну заміну одометра r07', () => {
    const r = parseHistoryFile(DEMO);
    if (!r.ok) throw new Error('демо-файл невалідний');
    expect(detectBaseline(r.value).map((f) => [f.recordId, f.rule])).toEqual([
      ['r04', 'decrease'],
      ['r07', 'decrease'],
    ]);
  });

  it('позначає неправдоподібний темп і сортує записи за датою', () => {
    const flags = detectBaseline(history([
      { id: 'b', date: '2020-01-11', odometer: 25_000, unit: 'km', source: 'owner' },
      { id: 'a', date: '2020-01-01', odometer: 10_000, unit: 'km', source: 'owner' },
    ]));
    expect(flags).toEqual([{ recordId: 'b', rule: 'rate', detail: expect.stringContaining('1500 км/добу') }]);
  });

  it('враховує милі: 10 000 mi після 15 000 km — це не зменшення', () => {
    const h = history([
      { id: 'a', date: '2020-01-01', odometer: 15_000, unit: 'km', source: 'owner' },
      { id: 'b', date: '2020-06-01', odometer: 10_000, unit: 'mi', source: 'owner' },
    ]);
    expect(toKm(h.records[1]!)).toBeCloseTo(16_093.44);
    expect(detectBaseline(h)).toEqual([]);
  });
});

describe('інструменти: помилка — це результат, а не виняток', () => {
  const rec = { id: 'n1', date: '2024-05-01', odometer: 30_000, unit: 'km', source: 'owner' } as const;

  async function seeded(): Promise<MemoryMileageStore> {
    const s = new MemoryMileageStore();
    await s.put(history([{ id: 'a', date: '2024-01-01', odometer: 20_000, unit: 'km', source: 'owner' }]));
    return s;
  }

  it('getMileageHistory: not_found та invalid_args', async () => {
    const s = await seeded();
    expect(await getMileageHistory(s, { vehicleId: 'NOPE' })).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await getMileageHistory(s, { vehicle: 'V1' })).toMatchObject({ ok: false, error: { code: 'invalid_args' } });
    expect(await getMileageHistory(s, null)).toMatchObject({ ok: false, error: { code: 'invalid_args' } });
  });

  it('addMileageRecord змінює стан, а дублікат відхиляє', async () => {
    const s = await seeded();
    expect(await addMileageRecord(s, { vehicleId: 'V1', record: rec })).toEqual({ ok: true, data: rec });
    const after = await getMileageHistory(s, { vehicleId: 'V1' });
    expect(after.ok && after.data.records.map((r) => r.id)).toEqual(['a', 'n1']);
    expect(await addMileageRecord(s, { vehicleId: 'V1', record: rec })).toMatchObject({ ok: false, error: { code: 'duplicate_id' } });
    expect(await addMileageRecord(s, { vehicleId: 'NOPE', record: rec })).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });

  it('addMileageRecord відхиляє запис, що не проходить схему', async () => {
    const s = await seeded();
    const res = await addMileageRecord(s, { vehicleId: 'V1', record: { ...rec, odometer: 'багато' } });
    expect(res).toMatchObject({ ok: false, error: { code: 'invalid_args' } });
  });

  it('виняток сховища перетворюється на internal', async () => {
    const broken: MileageStore = {
      get: () => Promise.reject(new Error('диск відвалився')),
      put: () => Promise.resolve(),
      add: () => Promise.reject(new Error('диск відвалився')),
    };
    expect(await getMileageHistory(broken, { vehicleId: 'V1' })).toEqual({
      ok: false,
      error: { code: 'internal', message: 'диск відвалився' },
    });
  });

  it('сховище віддає копію: зміна результату не змінює сховище', async () => {
    const s = await seeded();
    const h = await s.get('V1');
    h?.records.pop();
    expect((await s.get('V1'))?.records).toHaveLength(1);
  });
});
