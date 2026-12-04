/**
 * Детермінований генератор синтетичних історій пробігу з розміткою.
 *
 * Кожна історія — справжній пробіг (росте з випадковим, але сталим для авто
 * темпом) плюс показ, який бачить система. У показ вносяться сценарії:
 * аномалії (їх треба знайти) і пастки (легітимні дивності, які не можна позначати).
 * Розмітка — на рівні запису, див. docs/decisions.md, D2.
 */
import { KM_PER_MILE, MAX_ODOMETER } from '../mileage/schema';
import type { MileageHistory, MileageRecord } from '../mileage/schema';

export const ANOMALY_KINDS = [
  'rollback',
  'stealth_rollback',
  'typo_missing_digit',
  'typo_extra_digit',
  'unit_mismatch',
] as const;
export const TRAP_KINDS = ['odometer_replaced', 'long_gap'] as const;

export type AnomalyKind = (typeof ANOMALY_KINDS)[number];
export type TrapKind = (typeof TRAP_KINDS)[number];
export type ScenarioKind = AnomalyKind | TrapKind;

export interface RecordLabel {
  readonly vehicleId: string;
  readonly recordId: string;
  readonly kind: ScenarioKind;
  readonly anomaly: boolean;
}

export interface LabeledHistory {
  readonly history: MileageHistory;
  readonly labels: readonly RecordLabel[];
}

export interface LabeledDataset {
  readonly seed: number;
  readonly histories: readonly LabeledHistory[];
}

/** mulberry32: маленький детермінований PRNG, щоб набір відтворювався з seed. */
export function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ALL_KINDS: readonly ScenarioKind[] = [...ANOMALY_KINDS, ...TRAP_KINDS];
const CUMULATIVE: ReadonlySet<ScenarioKind> = new Set(['rollback', 'stealth_rollback', 'odometer_replaced']);
const POINT_KINDS: readonly ScenarioKind[] = ['typo_missing_digit', 'typo_extra_digit', 'unit_mismatch'];

function addDays(iso: string, days: number): string {
  return new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

function dropDigit(n: number, rng: () => number): number {
  const s = String(n);
  const i = 1 + Math.floor(rng() * (s.length - 1));
  return Number(s.slice(0, i) + s.slice(i + 1));
}

function duplicateDigit(n: number, rng: () => number): number {
  const s = String(n);
  const i = 1 + Math.floor(rng() * (s.length - 1));
  return Number(s.slice(0, i) + s.charAt(i) + s.slice(i));
}

function int(rng: () => number, min: number, max: number): number {
  return min + Math.floor(rng() * (max - min + 1));
}

function pick<T>(rng: () => number, items: readonly T[]): T {
  const item = items[Math.floor(rng() * items.length)];
  if (item === undefined) throw new Error('pick з порожнього масиву');
  return item;
}

/** План сценаріїв для історії `index`: рівномірно по всіх видах, частина історій — чисті. */
function planScenarios(index: number, rng: () => number): ScenarioKind[] {
  if (index % 8 === 7) return [];
  const main = ALL_KINDS[index % ALL_KINDS.length];
  if (main === undefined) return [];
  const plan: ScenarioKind[] = [main];
  if (rng() < 0.35) plan.push(pick(rng, POINT_KINDS));
  return plan;
}

export function generateHistory(index: number, rng: () => number): LabeledHistory {
  const vehicleId = `SYN-${String(index + 1).padStart(3, '0')}`;
  const n = int(rng, 10, 18);
  const plan = planScenarios(index, rng);

  // Позиції сценаріїв: 2..n-2, різні й не сусідні, щоб мітки не перекривалися.
  const positions: number[] = [];
  for (let s = 0; s < plan.length; s++) {
    let k = 0;
    for (let tries = 0; tries < 50; tries++) {
      k = int(rng, 2, n - 2);
      if (positions.every((p) => Math.abs(p - k) > 1)) break;
    }
    positions.push(k);
  }
  const at = new Map<number, ScenarioKind>();
  plan.forEach((kind, s) => {
    const k = positions[s];
    if (k !== undefined) at.set(k, kind);
  });

  // Справжній пробіг і дати.
  const kmPerDay = int(rng, 8_000, 25_000) / 365;
  const dates: string[] = [addDays('2016-01-01', int(rng, 0, 365 * 5))];
  const actual: number[] = [int(rng, 0, 80_000)];
  for (let i = 1; i < n; i++) {
    const gap = at.get(i) === 'long_gap';
    const days = gap ? int(rng, 300, 500) : int(rng, 30, 180);
    const driven = gap ? int(rng, 100, 800) : Math.round(kmPerDay * days * (0.7 + rng() * 0.6));
    dates.push(addDays(dates[i - 1] ?? '2016-01-01', days));
    actual.push((actual[i - 1] ?? 0) + driven);
  }

  // Показ = справжній пробіг + накопичені зсуви від скручування / заміни одометра.
  const shown: number[] = [...actual];
  const notes = new Map<number, string>();
  const sources = new Map<number, MileageRecord['source']>();
  const units = new Map<number, MileageRecord['unit']>();
  const labels: RecordLabel[] = [];

  for (const [k, kind] of [...at.entries()].sort((a, b) => a[0] - b[0])) {
    if (!CUMULATIVE.has(kind)) continue;
    const prevShown = shown[k - 1] ?? 0;
    const step = (actual[k] ?? 0) - (actual[k - 1] ?? 0);
    let offset = 0;
    if (kind === 'rollback') {
      // Більше за пробіг кроку — показ стає меншим за попередній.
      // Обмеження половиною попереднього показу — щоб показ не впав нижче нуля.
      offset = step + Math.min(int(rng, 20_000, 70_000), Math.max(1_000, Math.floor(prevShown / 2)));
    } else if (kind === 'stealth_rollback') {
      offset = Math.round(step * (0.6 + rng() * 0.25));
    } else {
      // Заміна одометра: новий лічильник стартує майже з нуля.
      const newStart = int(rng, 0, 50);
      offset = (shown[k] ?? 0) - newStart;
      sources.set(k, 'service');
      notes.set(k, `Заміна панелі приладів. Показ старого одометра перед заміною: ${prevShown + int(rng, 10, 300)} км, новий лічильник з 0.`);
    }
    for (let j = k; j < n; j++) shown[j] = Math.max(0, (shown[j] ?? 0) - offset);
  }

  for (const [k, kind] of at.entries()) {
    const v = shown[k] ?? 0;
    if (kind === 'typo_missing_digit' && v >= 1_000) {
      shown[k] = dropDigit(v, rng);
      sources.set(k, 'owner');
    } else if (kind === 'typo_extra_digit' || (kind === 'typo_missing_digit' && v < 1_000)) {
      const typed = duplicateDigit(v, rng);
      shown[k] = typed <= MAX_ODOMETER ? typed : dropDigit(v, rng);
      sources.set(k, 'owner');
    } else if (kind === 'unit_mismatch') {
      shown[k] = Math.round(v / KM_PER_MILE);
      sources.set(k, 'owner');
      units.set(k, 'km');
    }
    labels.push({
      vehicleId,
      recordId: `${vehicleId}-r${String(k + 1).padStart(2, '0')}`,
      kind,
      anomaly: (ANOMALY_KINDS as readonly string[]).includes(kind),
    });
  }

  const records: MileageRecord[] = shown.map((odo, i) => {
    const note = notes.get(i) ?? (rng() < 0.15 ? 'Планове ТО, заміна оливи.' : undefined);
    const source = sources.get(i) ?? pick(rng, ['owner', 'owner', 'service', 'inspection'] as const);
    return {
      id: `${vehicleId}-r${String(i + 1).padStart(2, '0')}`,
      date: dates[i] ?? '2016-01-01',
      odometer: Math.min(MAX_ODOMETER, Math.max(0, Math.round(odo))),
      unit: units.get(i) ?? 'km',
      source,
      ...(note !== undefined ? { note } : {}),
    };
  });

  labels.sort((a, b) => (a.recordId < b.recordId ? -1 : 1));
  return { history: { vehicleId, records }, labels };
}

export function generateDataset(seed: number, count: number): LabeledDataset {
  const rng = makeRng(seed);
  const histories: LabeledHistory[] = [];
  for (let i = 0; i < count; i++) histories.push(generateHistory(i, rng));
  return { seed, histories };
}
