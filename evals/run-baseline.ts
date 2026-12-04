/**
 * Вимір базового варіанта на еталонному наборі: npm run eval:baseline
 * Друкує метрики й пише evals/reports/baseline.md (з датою і комітом).
 */
import { execSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';

import { detectBaseline } from '../src/baseline/detect';
import { flagKey, scoreFlags } from '../src/evals/metrics';
import type { FlagScore } from '../src/evals/metrics';
import { MileageHistorySchema } from '../src/mileage/schema';
import type { LabeledDataset } from '../src/synthetic/generate';

const DATASET_PATH = 'data/synthetic/dataset.json';
const REPORT_PATH = 'evals/reports/baseline.md';

function pct(x: number): string {
  return `${(x * 100).toFixed(1)} %`;
}

export function renderReport(score: FlagScore, meta: { date: string; commit: string; histories: number }): string {
  const kinds = Object.entries(score.recallByKind)
    .map(([k, v]) => `| ${k} | ${v.found} / ${v.total} |`).join('\n');
  const traps = Object.entries(score.trapsFlaggedByKind)
    .map(([k, v]) => `| ${k} | ${v.flagged} / ${v.total} |`).join('\n');
  return `# Базовий варіант — вимір

- **Дата:** ${meta.date}
- **Коміт коду:** \`${meta.commit}\`
- **Набір:** \`${DATASET_PATH}\`, ${meta.histories} історій
- **Команда:** \`npm run eval:baseline\`

| Метрика | Значення |
|---|---|
| Precision | ${score.precision.toFixed(3)} |
| Recall | ${score.recall.toFixed(3)} |
| **F1** | **${score.f1.toFixed(3)}** |
| TP / FP / FN | ${score.truePositives} / ${score.falsePositives} / ${score.falseNegatives} |
| Хибні тривоги на пастках | ${pct(score.trapFalseAlarmRate)} (з ${score.traps}) |

## Знайдено за видом аномалії

| Вид | Знайдено |
|---|---|
${kinds}

## Позначені пастки

| Вид | Позначено |
|---|---|
${traps}
`;
}

const raw = JSON.parse(await readFile(DATASET_PATH, 'utf8')) as LabeledDataset;
const predicted = new Set<string>();
for (const item of raw.histories) {
  const history = MileageHistorySchema.parse(item.history);
  for (const f of detectBaseline(history)) predicted.add(flagKey(history.vehicleId, f.recordId));
}
const score = scoreFlags(predicted, raw.histories.flatMap((h) => h.labels));

let commit = 'unknown';
try {
  commit = execSync('git rev-parse --short HEAD', { encoding: 'utf8' }).trim();
} catch {
  // поза git-репозиторієм — лишаємо 'unknown'
}
const report = renderReport(score, {
  date: new Date().toISOString().slice(0, 10),
  commit,
  histories: raw.histories.length,
});
await writeFile(REPORT_PATH, report, 'utf8');
process.stdout.write(`${report}\nЗвіт записано в ${REPORT_PATH}\n`);
