/**
 * Вимір системи на перших N історіях еталонного набору: npm run eval:system -- [--limit N]
 * Одне число на кожен компонент:
 *   1 структурований вивід — частка прогонів, де звіт пройшов схему й посилання;
 *   2 агентний цикл         — F1 звіту агента (до брами), середні кроки й затримка;
 *   5 верифікатор           — precision і хибні тривоги на пастках до і після брами.
 * Пише evals/reports/system.md з датою й комітом.
 */
import { execSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';

import { detectBaseline } from '../src/baseline/detect';
import { flagKey, scoreFlags } from '../src/evals/metrics';
import type { FlagScore } from '../src/evals/metrics';
import { OllamaChatClient } from '../src/llm/ollama';
import { GATE_MODELS } from '../src/models';
import { MileageHistorySchema } from '../src/mileage/schema';
import { checkVehicle } from '../src/pipeline/check-vehicle';
import type { LabeledDataset } from '../src/synthetic/generate';

const DATASET_PATH = 'data/synthetic/dataset.json';
const DEFAULT_REPORT_PATH = 'evals/reports/system.md';

const limitArg = process.argv.indexOf('--limit');
const limit = limitArg > -1 ? Number(process.argv[limitArg + 1]) : 16;
const offsetArg = process.argv.indexOf('--offset');
const offset = offsetArg > -1 ? Number(process.argv[offsetArg + 1]) : 0;
const reportArg = process.argv.indexOf('--out');

const dataset = JSON.parse(await readFile(DATASET_PATH, 'utf8')) as LabeledDataset;
const items = dataset.histories.slice(offset, offset + limit);
const REPORT_PATH = reportArg > -1 ? (process.argv[reportArg + 1] ?? DEFAULT_REPORT_PATH) : DEFAULT_REPORT_PATH;
const labels = items.flatMap((h) => h.labels);

const agentClient = OllamaChatClient.fromRole('local');
const verifierClient = OllamaChatClient.fromSpec(GATE_MODELS.verifier);

const before = new Set<string>();
const after = new Set<string>();
const baseline = new Set<string>();
const stopReasons: Record<string, number> = {};
let validReports = 0;
let invalidSubmits = 0;
let steps = 0;
let agentTokens = 0;
let verifierTokens = 0;
let totalMs = 0;

for (const [i, item] of items.entries()) {
  const history = MileageHistorySchema.parse(item.history);
  for (const f of detectBaseline(history)) baseline.add(flagKey(history.vehicleId, f.recordId));
  const t0 = Date.now();
  const res = await checkVehicle({ history, agentClient, verifierClient });
  const ms = Date.now() - t0;
  totalMs += ms;
  steps += res.steps;
  agentTokens += res.agentUsage.inputTokens + res.agentUsage.outputTokens;
  stopReasons[res.stopReason] = (stopReasons[res.stopReason] ?? 0) + 1;
  invalidSubmits += res.trace.filter((e) => e.type === 'tool' && e.tool === 'submitReport' && !e.ok).length;
  if (res.verified !== undefined) {
    validReports++;
    verifierTokens += res.verified.usage.inputTokens + res.verified.usage.outputTokens;
    for (const a of res.verified.report.anomalies) {
      before.add(flagKey(history.vehicleId, a.recordId));
      after.add(flagKey(history.vehicleId, a.recordId));
    }
    for (const r of res.verified.rejected) before.add(flagKey(history.vehicleId, r.anomaly.recordId));
  }
  process.stdout.write(`${i + 1}/${items.length} ${history.vehicleId}: ${res.stopReason}, ${res.steps} кроків, ${(ms / 1000).toFixed(1)} с\n`);
}

const sBase = scoreFlags(baseline, labels);
const sBefore = scoreFlags(before, labels);
const sAfter = scoreFlags(after, labels);
const n = items.length;

function row(name: string, s: FlagScore): string {
  return `| ${name} | ${s.precision.toFixed(3)} | ${s.recall.toFixed(3)} | **${s.f1.toFixed(3)}** | ${(s.trapFalseAlarmRate * 100).toFixed(0)} % |`;
}

let commit = 'unknown';
try {
  commit = execSync('git rev-parse --short HEAD', { encoding: 'utf8' }).trim();
} catch {
  // поза git — лишаємо 'unknown'
}

const report = `# Вимір системи — три компоненти

- **Дата:** ${new Date().toISOString().slice(0, 10)}
- **Коміт коду:** \`${commit}\`
- **Набір:** історії ${offset + 1}–${offset + n} \`${DATASET_PATH}\` (${labels.filter((l) => l.anomaly).length} аномалій, ${labels.filter((l) => !l.anomaly).length} пасток)
- **Моделі:** агент \`${agentClient.model}\`, верифікатор \`${verifierClient.model}\` (локально, Ollama, think=false)
- **Команда:** \`npm run eval:system -- --offset ${offset} --limit ${n} --out ${REPORT_PATH}\`

## Число кожного компонента

| Компонент | Метрика | Значення |
|---|---|---|
| 1 · структурований вивід | звіт пройшов схему й посилання | **${validReports} / ${n}** (невалідних подань \`submitReport\`, виправлених у циклі: ${invalidSubmits}) |
| 2 · агентний цикл | F1 звіту агента (до брами) | **${sBefore.f1.toFixed(3)}** · ${(steps / n).toFixed(1)} кроків · ${(totalMs / n / 1000).toFixed(1)} с · ${Math.round(agentTokens / n)} токенів на авто |
| 5 · верифікатор | precision до → після брами | **${sBefore.precision.toFixed(3)} → ${sAfter.precision.toFixed(3)}** · ${Math.round(verifierTokens / n)} токенів на авто |

Причини зупинки: ${Object.entries(stopReasons).map(([k, v]) => `${k} — ${v}`).join(', ')}.

## Порівняння на тій самій підмножині

| Варіант | Precision | Recall | F1 | Хибні тривоги на пастках |
|---|---|---|---|---|
${row('Базовий (правила)', sBase)}
${row('Агент, до брами', sBefore)}
${row('Агент + верифікатор', sAfter)}

## Знайдено за видом (агент + верифікатор)

| Вид | Знайдено |
|---|---|
${Object.entries(sAfter.recallByKind).map(([k, v]) => `| ${k} | ${v.found} / ${v.total} |`).join('\n')}
${Object.entries(sAfter.trapsFlaggedByKind).map(([k, v]) => `| пастка: ${k} | позначено ${v.flagged} / ${v.total} |`).join('\n')}
`;

await writeFile(REPORT_PATH, report, 'utf8');
process.stdout.write(`\n${report}\nЗвіт записано в ${REPORT_PATH}\n`);
