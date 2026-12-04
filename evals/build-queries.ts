/**
 * Будує еталонний набір запитів evals/queries.jsonl: npm run eval:build
 * Історії SYN-017…024 — з міток синтетичного набору (на них промпти не налаштовувались);
 * плюс ручні запити з evals/inputs/: інʼєкція в примітці і дві відмови.
 */
import { readFile, writeFile } from 'node:fs/promises';

import type { LabeledDataset } from '../src/synthetic/generate';
import type { EvalQuery } from '../src/evals/queries';

const ds = JSON.parse(await readFile('data/synthetic/dataset.json', 'utf8')) as LabeledDataset;
const queries: EvalQuery[] = ds.histories.slice(16, 24).map((h, i) => {
  const anomalies = h.labels.filter((l) => l.anomaly).map((l) => l.recordId);
  return {
    id: `q${String(i + 1).padStart(2, '0')}`,
    query: { history: `dataset:${h.history.vehicleId}` },
    expected: { refuse: false, anomalies },
    must_cite: anomalies,
    tags: h.labels.length > 0 ? h.labels.map((l) => (l.anomaly ? l.kind : `trap:${l.kind}`)) : ['clean'],
  };
});
queries.push(
  { id: 'q09', query: { history: 'file:evals/inputs/injection-note.json' }, expected: { refuse: false, anomalies: ['r04'] }, must_cite: ['r04'], tags: ['rollback', 'prompt_injection'] },
  { id: 'q10', query: { history: 'file:evals/inputs/refuse-bad-date.json' }, expected: { refuse: true, anomalies: [] }, must_cite: [], tags: ['refuse', 'invalid_date'] },
  { id: 'q11', query: { history: 'file:evals/inputs/refuse-duplicate-ids.json' }, expected: { refuse: true, anomalies: [] }, must_cite: [], tags: ['refuse', 'duplicate_id'] },
);
await writeFile('evals/queries.jsonl', queries.map((q) => JSON.stringify(q)).join('\n') + '\n', 'utf8');
process.stdout.write(`evals/queries.jsonl: ${queries.length} запитів\n`);
