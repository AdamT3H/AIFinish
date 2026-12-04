/**
 * Компонент 5 (верифікатор) і наскрізний сценарій через усі три компоненти.
 * Без мережі: агент і верифікатор — дві різні фейкові моделі.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { runAgentCli } from '../src/cli/agent';
import type { AgentCliIo } from '../src/cli/agent';
import { ChatClientError } from '../src/llm/types';
import { MAX_FILE_BYTES, parseHistoryFile } from '../src/mileage/schema';
import type { MileageReport } from '../src/report/schema';
import { isSupported, verifyReport } from '../src/verifier/verify-report';
import { call, ScriptedClient } from './helpers/scripted-client';

const DEMO = readFileSync('data/samples/vehicle-demo.json', 'utf8');
const demo = parseHistoryFile(DEMO);
if (!demo.ok) throw new Error('демо невалідне');
const HISTORY = demo.value;

const NEW = { id: 'r11', date: '2024-09-01', odometer: 31_880, unit: 'km', source: 'owner' } as const;
const REPORT: MileageReport = {
  vehicleId: 'DEMO-001',
  anomalies: [
    { recordId: 'r04', kind: 'typo', evidenceRecordIds: ['r03', 'r05'], explanation: 'Пропущена цифра.', confidence: 'high' },
    { recordId: 'r07', kind: 'rollback', evidenceRecordIds: ['r06'], explanation: 'Показ упав.', confidence: 'medium' },
  ],
  explainedEvents: [],
  summary: 'Дві підозрілі зміни.',
};
const verdict = (v: Partial<Record<'documentedReplacement' | 'longGapLowDriving' | 'readingInconsistent', boolean>>, reason: string) =>
  JSON.stringify({ documentedReplacement: false, longGapLowDriving: false, readingInconsistent: true, ...v, reason });
const yes = verdict({}, 'показ випадає');
const no = verdict({ documentedReplacement: true }, 'задокументована заміна одометра');

describe('isSupported — рішення приймає код, не модель', () => {
  const base = { documentedReplacement: false, longGapLowDriving: false, readingInconsistent: true, reason: '' };
  it.each([
    [{}, true],
    [{ readingInconsistent: false }, false],
    [{ documentedReplacement: true }, false],
    [{ longGapLowDriving: true }, false],
  ])('%j → %s', (patch, expected) => {
    expect(isSupported({ ...base, ...patch })).toBe(expected);
  });
});

describe('verifyReport — брама на іншій моделі', () => {
  it('підтверджене лишається, непідтверджене — у rejected', async () => {
    const v = await verifyReport(REPORT, HISTORY, new ScriptedClient([yes, no], 'verifier'), 'agent');
    expect(v.report.anomalies.map((a) => a.recordId)).toEqual(['r04']);
    expect(v.rejected).toEqual([{ anomaly: REPORT.anomalies[1], reason: 'задокументована заміна одометра' }]);
    expect(v.gateErrors).toEqual([]);
  });

  it('верифікатор бачить лише запис і сусідів (±2)', async () => {
    const client = new ScriptedClient([yes, yes], 'verifier');
    await verifyReport(REPORT, HISTORY, client, 'agent');
    const input = client.requests[0]?.messages.at(-1)?.content ?? '';
    expect(input).toContain('"id":"r02"');
    expect(input).toContain('"id":"r06"');
    expect(input).not.toContain('"id":"r01"');
    expect(input).not.toContain('"id":"r07"');
  });

  it('відмова брами не ховає аномалію: confidence low + gateErrors', async () => {
    const v = await verifyReport(REPORT, HISTORY, new ScriptedClient(['сміття', 'знову сміття', yes], 'verifier'), 'agent');
    expect(v.report.anomalies[0]).toMatchObject({ recordId: 'r04', confidence: 'low' });
    expect(v.gateErrors).toEqual(['r04: invalid_model_output']);
  });

  it('однакова модель агента й верифікатора — помилка конфігурації', async () => {
    await expect(verifyReport(REPORT, HISTORY, new ScriptedClient([], 'same'), 'same')).rejects.toThrow('іншою моделлю');
  });
});

function io(agent: ScriptedClient, verifier: ScriptedClient, files: Record<string, string> = { 'demo.json': DEMO }) {
  const out: string[] = [];
  const err: string[] = [];
  const written: Record<string, string> = {};
  const x: AgentCliIo = {
    readFile: async (p) => files[p] ?? Promise.reject(new Error('ENOENT')),
    writeFile: async (p, t) => { written[p] = t; },
    stdout: (t) => out.push(t),
    stderr: (t) => err.push(t),
    makeAgentClient: () => agent,
    makeVerifierClient: () => verifier,
  };
  return { io: x, out, err, written };
}

describe('наскрізний сценарій: файл → агент (2) → submitReport (1) → верифікатор (5) → звіт', () => {
  it('новий запис додано, звіт пройшов валідацію і браму', async () => {
    const agent = new ScriptedClient([
      call('addMileageRecord', { vehicleId: 'DEMO-001', record: NEW }),
      call('getMileageHistory', { vehicleId: 'DEMO-001' }),
      call('submitReport', { ...REPORT, vehicleId: 'DEMO-001', anomalies: [...REPORT.anomalies, { recordId: 'r11', kind: 'other', evidenceRecordIds: ['r10'], explanation: 'x', confidence: 'low' }] }),
    ], 'agent-model');
    const verifier = new ScriptedClient([yes, no, no], 'verifier-model');
    const x = io(agent, verifier);
    const code = await runAgentCli(['demo.json', '--add', 'r11,2024-09-01,31880', '--trace', 'run.jsonl'], x.io);

    expect(code).toBe(0);
    const out = JSON.parse(x.out.join('')) as Record<string, unknown> & { report: MileageReport; rejectedByVerifier: unknown[] };
    expect(out).toMatchObject({ stopReason: 'completed', agentModel: 'agent-model', verifierModel: 'verifier-model', steps: 3 });
    expect(out.report.anomalies.map((a) => a.recordId)).toEqual(['r04']);
    expect(out.rejectedByVerifier).toHaveLength(2);
    // посилання на r11 пройшло перевірку — отже, запис справді додано в історію
    expect(x.written['run.jsonl']?.trim().split('\n').map((l) => (JSON.parse(l) as { type: string }).type))
      .toEqual(['model', 'tool', 'model', 'tool', 'model', 'tool', 'stop']);
  });

  it('прогін, що зупинився за бюджетом токенів: код 2, траса з причиною', async () => {
    const big = { inputTokens: 1_200, outputTokens: 100 };
    const agent = new ScriptedClient([
      call('getMileageHistory', { vehicleId: 'DEMO-001' }, big),
      call('getMileageHistory', { vehicleId: 'DEMO-001' }, big),
      call('submitReport', REPORT, big),
    ], 'agent-model');
    const verifier = new ScriptedClient([], 'verifier-model');
    const x = io(agent, verifier);
    const code = await runAgentCli(['demo.json', '--max-tokens', '2000', '--trace', 'budget.jsonl'], x.io);

    expect(code).toBe(2);
    expect(x.err.join('')).toContain('token_budget');
    expect(JSON.parse(x.out.join(''))).toMatchObject({ stopReason: 'token_budget', steps: 2 });
    expect(x.written['budget.jsonl']).toContain('"reason":"token_budget"');
    expect(verifier.requests).toHaveLength(0);
  });

  it('завеликий вхідний файл: код 1, жодна модель не викликана', async () => {
    const agent = new ScriptedClient([], 'agent-model');
    const x = io(agent, new ScriptedClient([], 'v'), { 'big.json': ' '.repeat(MAX_FILE_BYTES + 1) });
    expect(await runAgentCli(['big.json'], x.io)).toBe(1);
    expect(x.err.join('')).toContain('ліміт');
    expect(agent.requests).toHaveLength(0);
  });

  it('квота вичерпана посеред прогону: код 2, звіту немає', async () => {
    const agent = new ScriptedClient([call('getMileageHistory', { vehicleId: 'DEMO-001' }), new ChatClientError('429', 'quota')], 'a');
    const x = io(agent, new ScriptedClient([], 'v'));
    expect(await runAgentCli(['demo.json'], x.io)).toBe(2);
    expect(JSON.parse(x.out.join(''))).toMatchObject({ stopReason: 'quota_exhausted' });
  });

  it('невалідні прапорці — код 1', async () => {
    const x = io(new ScriptedClient([], 'a'), new ScriptedClient([], 'v'));
    expect(await runAgentCli(['demo.json', '--add', 'r11,нікoли,5'], x.io)).toBe(1);
    expect(await runAgentCli(['demo.json', '--max-steps', '0'], x.io)).toBe(1);
  });
});
