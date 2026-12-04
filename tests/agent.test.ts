/**
 * Компонент 2 (цикл) і межі інструментів агента. Без мережі: модель — ScriptedClient.
 */
import { describe, expect, it } from 'vitest';

import { runAgentLoop } from '../src/agent/loop';
import type { AgentTool } from '../src/agent/loop';
import { runMileageAgent } from '../src/agent/mileage-agent';
import { ChatClientError } from '../src/llm/types';
import type { MileageHistory, MileageRecord } from '../src/mileage/schema';
import type { MileageReport } from '../src/report/schema';
import { MemoryMileageStore } from '../src/store/memory-store';
import type { MileageStore } from '../src/store/types';
import { call, ScriptedClient } from './helpers/scripted-client';

const HISTORY: MileageHistory = {
  vehicleId: 'V1',
  records: [
    { id: 'a', date: '2022-01-01', odometer: 10_000, unit: 'km', source: 'service' },
    { id: 'b', date: '2022-07-01', odometer: 1_500, unit: 'km', source: 'owner' },
    { id: 'c', date: '2023-01-01', odometer: 20_000, unit: 'km', source: 'service' },
  ],
};
const NEW: MileageRecord = { id: 'd', date: '2023-07-01', odometer: 26_000, unit: 'km', source: 'owner' };
const REPORT: MileageReport = {
  vehicleId: 'V1',
  anomalies: [{ recordId: 'b', kind: 'typo', evidenceRecordIds: ['a', 'c'], explanation: 'Пропущена цифра.', confidence: 'high' }],
  explainedEvents: [],
  summary: 'Одна помилка введення.',
};

async function store(): Promise<MemoryMileageStore> {
  const s = new MemoryMileageStore();
  await s.put(HISTORY);
  return s;
}

function agent(client: ScriptedClient, s: MileageStore, extra: Partial<Parameters<typeof runMileageAgent>[0]> = {}) {
  return runMileageAgent({ vehicleId: 'V1', store: s, newRecords: [NEW], client, ...extra });
}

describe('runMileageAgent — щасливий шлях', () => {
  it('додає запис власника, читає історію, подає звіт → completed', async () => {
    const s = await store();
    const client = new ScriptedClient([
      call('addMileageRecord', { vehicleId: 'V1', record: NEW }),
      call('getMileageHistory', { vehicleId: 'V1' }),
      call('submitReport', REPORT),
    ]);
    const r = await agent(client, s);
    expect(r).toMatchObject({ stopReason: 'completed', value: REPORT, steps: 3, usage: { inputTokens: 300, outputTokens: 60 } });
    expect((await s.get('V1'))?.records.map((x) => x.id)).toEqual(['a', 'b', 'c', 'd']);
    // історія повертається моделі з уже порахованими різницями
    const toolMsg = client.requests[2]?.messages.at(-1);
    expect(toolMsg).toMatchObject({ role: 'tool', toolName: 'getMileageHistory' });
    expect(toolMsg?.content).toContain('"deltaKm":-8500');
    expect(client.requests[0]?.tools?.map((t) => t.name)).toEqual(['getMileageHistory', 'addMileageRecord', 'submitReport']);
  });
});

describe('відмови — кожна як результат, а не падіння', () => {
  it('невалідна структура звіту → помилка моделі, модель виправляє', async () => {
    const client = new ScriptedClient([
      call('submitReport', { vehicleId: 'V1', anomalies: 'none' }),
      call('submitReport', { ...REPORT, anomalies: [{ ...REPORT.anomalies[0], recordId: 'zzz' }] }),
      call('submitReport', REPORT),
    ]);
    const r = await agent(client, await store());
    expect(r.stopReason).toBe('completed');
    const errors = r.trace.filter((e) => e.type === 'tool' && !e.ok).map((e) => (e.type === 'tool' ? e.error : ''));
    expect(errors[0]).toMatch(/^invalid_args: anomalies/);
    expect(errors[1]).toContain('запису "zzz" немає в історії');
  });

  it('запис і в anomalies, і в explainedEvents → помилка, модель обирає одне', async () => {
    const both = { ...REPORT, explainedEvents: [{ recordId: 'b', explanation: 'заміна' }] };
    const client = new ScriptedClient([call('submitReport', both), call('submitReport', REPORT)]);
    const r = await agent(client, await store());
    expect(r.trace[1]).toMatchObject({ ok: false, error: expect.stringContaining('і в anomalies, і в explainedEvents') });
    expect(r.stopReason).toBe('completed');
  });

  it('інструмент упав (сховище кинуло виняток) → internal як результат, цикл триває', async () => {
    const broken: MileageStore = {
      get: () => Promise.reject(new Error('база недоступна')),
      put: () => Promise.resolve(),
      add: () => Promise.reject(new Error('база недоступна')),
    };
    const client = new ScriptedClient([call('getMileageHistory', { vehicleId: 'V1' }), 'не можу прочитати історію']);
    const r = await runMileageAgent({ vehicleId: 'V1', store: broken, newRecords: [], client, budget: { maxSteps: 2, maxTokens: 1e6, maxWallMs: 1e6 } });
    expect(r.trace[1]).toMatchObject({ type: 'tool', ok: false, error: 'internal: база недоступна' });
    expect(r.stopReason).toBe('step_limit');
  });

  it('квота вичерпана (HTTP 429) → quota_exhausted', async () => {
    const r = await agent(new ScriptedClient([new ChatClientError('429 Too Many Requests', 'quota')]), await store());
    expect(r).toMatchObject({ stopReason: 'quota_exhausted', steps: 1 });
  });

  it('модель недоступна → model_unavailable', async () => {
    const r = await agent(new ScriptedClient([new ChatClientError('ECONNREFUSED')]), await store());
    expect(r.stopReason).toBe('model_unavailable');
  });

  it('невідомий інструмент → unknown_tool як результат', async () => {
    const client = new ScriptedClient([call('deleteEverything', {}), call('submitReport', REPORT)]);
    const r = await agent(client, await store());
    expect(r.trace[1]).toMatchObject({ type: 'tool', ok: false, error: expect.stringContaining('unknown_tool') });
    expect(r.stopReason).toBe('completed');
  });
});

describe('межі інструментів у коді', () => {
  it('вигаданий запис додати не можна', async () => {
    const s = await store();
    const client = new ScriptedClient([call('addMileageRecord', { vehicleId: 'V1', record: { ...NEW, odometer: 99 } }), call('submitReport', REPORT)]);
    const r = await agent(client, s);
    expect(r.trace[1]).toMatchObject({ ok: false, error: expect.stringContaining('forbidden') });
    expect((await s.get('V1'))?.records).toHaveLength(3);
  });

  it('інше авто читати не можна', async () => {
    const client = new ScriptedClient([call('getMileageHistory', { vehicleId: 'OTHER' }), call('submitReport', REPORT)]);
    const r = await agent(client, await store());
    expect(r.trace[1]).toMatchObject({ ok: false, error: expect.stringContaining('forbidden') });
  });

  it('відповідь без інструментів отримує нагадування', async () => {
    const client = new ScriptedClient(['звіт: усе гаразд', call('submitReport', REPORT)]);
    const r = await agent(client, await store());
    expect(r.stopReason).toBe('completed');
    expect(client.requests[1]?.messages.at(-1)?.content).toContain('submitReport');
  });
});

describe('бюджет: прогін зупиняється сам', () => {
  const tool: AgentTool = {
    spec: { name: 'noop', description: '', parameters: { type: 'object' } },
    run: async () => ({ ok: true, data: null }),
  };
  const loop = (client: ScriptedClient, budget: { maxSteps: number; maxTokens: number; maxWallMs: number }, now?: () => number) =>
    runAgentLoop({ client, system: 's', task: 't', tools: [tool], finalTool: 'never', budget, ...(now ? { now } : {}) });

  it('ліміт кроків', async () => {
    const client = new ScriptedClient(Array.from({ length: 10 }, () => call('noop', {})));
    const r = await loop(client, { maxSteps: 3, maxTokens: 1e9, maxWallMs: 1e9 });
    expect(r).toMatchObject({ stopReason: 'step_limit', steps: 3 });
    expect(client.requests).toHaveLength(3);
  });

  it('бюджет токенів: після перевищення моделі більше не викликають', async () => {
    const big = { inputTokens: 900, outputTokens: 100 };
    const client = new ScriptedClient(Array.from({ length: 10 }, () => call('noop', {}, big)));
    const r = await loop(client, { maxSteps: 100, maxTokens: 2500, maxWallMs: 1e9 });
    expect(r).toMatchObject({ stopReason: 'token_budget', steps: 3, usage: { inputTokens: 2700, outputTokens: 300 } });
    expect(r.trace.at(-1)).toMatchObject({ type: 'stop', reason: 'token_budget', detail: '3000 / 2500 токенів' });
  });

  it('ліміт часу', async () => {
    let t = 0;
    const now = () => (t += 400);
    const r = await loop(new ScriptedClient(Array.from({ length: 10 }, () => call('noop', {}))), { maxSteps: 100, maxTokens: 1e9, maxWallMs: 1000 }, now);
    expect(r.stopReason).toBe('time_limit');
  });
});
