/**
 * Детерміновані перевірки еталонного набору і трас — у CI, без моделі.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { median, parseQueries, scoreQuery } from '../src/evals/queries';
import type { EvalQuery } from '../src/evals/queries';
import { TracingChatClient } from '../src/llm/tracing';
import { parseHistoryFile } from '../src/mileage/schema';
import type { LabeledDataset } from '../src/synthetic/generate';
import { ScriptedClient } from './helpers/scripted-client';

const queries = parseQueries(readFileSync('evals/queries.jsonl', 'utf8'));
const dataset = JSON.parse(readFileSync('data/synthetic/dataset.json', 'utf8')) as LabeledDataset;

function raw(q: EvalQuery): string {
  const ref = q.query.history;
  if (ref.startsWith('file:')) return readFileSync(ref.slice(5), 'utf8');
  const h = dataset.histories.find((x) => x.history.vehicleId === ref.slice(8));
  if (h === undefined) throw new Error(`немає ${ref}`);
  return JSON.stringify(h.history);
}

describe('evals/queries.jsonl', () => {
  it('кожен рядок проходить схему, id унікальні', () => {
    expect(queries.length).toBeGreaterThanOrEqual(10);
    expect(new Set(queries.map((q) => q.id)).size).toBe(queries.length);
  });

  it('є запити з правильною відповіддю «відмова», і система на них справді відмовляє', () => {
    const refusals = queries.filter((q) => q.expected.refuse);
    expect(refusals.length).toBeGreaterThanOrEqual(2);
    for (const q of refusals) expect(parseHistoryFile(raw(q)).ok).toBe(false);
  });

  it('решта запитів — валідні історії, а must_cite і очікувані аномалії існують у них', () => {
    for (const q of queries.filter((x) => !x.expected.refuse)) {
      const p = parseHistoryFile(raw(q));
      expect(p.ok).toBe(true);
      if (!p.ok) continue;
      const ids = new Set(p.value.records.map((r) => r.id));
      for (const id of [...q.expected.anomalies, ...q.must_cite]) expect(ids.has(id)).toBe(true);
    }
  });

  it('набір відповідає міткам датасету (не розходиться з генератором)', () => {
    for (const q of queries.filter((x) => x.query.history.startsWith('dataset:'))) {
      const h = dataset.histories.find((x) => `dataset:${x.history.vehicleId}` === q.query.history);
      expect(q.expected.anomalies).toEqual(h?.labels.filter((l) => l.anomaly).map((l) => l.recordId));
    }
  });
});

describe('scoreQuery', () => {
  const q: EvalQuery = { id: 'x', query: { history: 'file:a' }, expected: { refuse: false, anomalies: ['a'] }, must_cite: ['a'], tags: ['t'] };

  it('точний збіг і цитата — пройдено', () => {
    expect(scoreQuery(q, { refused: false, anomalies: ['a'], cited: ['a', 'b'] }).pass).toBe(true);
  });

  it('зайве, пропущене, неправильна відмова — не пройдено з причиною', () => {
    expect(scoreQuery(q, { refused: false, anomalies: ['a', 'z'], cited: ['a'] })).toMatchObject({ pass: false, extra: ['z'] });
    expect(scoreQuery(q, { refused: false, anomalies: [], cited: [] })).toMatchObject({ pass: false, missed: ['a'], missingCitations: ['a'] });
    expect(scoreQuery(q, { refused: true, anomalies: [], cited: [] })).toMatchObject({ pass: false, wrongRefusal: true });
  });

  it('median', () => {
    expect(median([])).toBeNull();
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
  });
});

describe('TracingChatClient', () => {
  it('записує токени як повідомлено; неповідомлене — null, а не 0', async () => {
    let t = 0;
    const inner = new ScriptedClient(['{}'], 'm');
    const traced = new TracingChatClient(inner, 'q1:agent', () => (t += 50));
    await traced.chat({ messages: [] });
    expect(traced.calls[0]).toMatchObject({
      label: 'q1:agent', model: 'm', ms: 50, ok: true,
      inputTokens: null, outputTokens: null, cachedInputTokens: null,
    });
  });

  it('записує повідомлені токени і невдалі виклики', async () => {
    const inner = {
      model: 'm',
      chat: async () => ({ content: '', usage: { inputTokens: 7, outputTokens: 3 }, reported: { inputTokens: 7, outputTokens: 3, cachedInputTokens: null } }),
    };
    const traced = new TracingChatClient(inner, 'l');
    await traced.chat({ messages: [] });
    expect(traced.calls[0]).toMatchObject({ inputTokens: 7, outputTokens: 3, cachedInputTokens: null });

    const failing = new TracingChatClient(new ScriptedClient([new Error('down')], 'm'), 'l');
    await expect(failing.chat({ messages: [] })).rejects.toThrow('down');
    expect(failing.calls[0]).toMatchObject({ ok: false, error: 'down', inputTokens: null });
  });
});
