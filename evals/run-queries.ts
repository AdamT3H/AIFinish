/**
 * Прогін еталонного набору запитів: npm run eval:queries
 * Система (агент + submitReport + верифікатор) і базовий варіант — на тих самих запитах.
 * Пише evals/reports/queries.md, evals/reports/queries-summary.json і трасу
 * викликів моделей evals/traces/queries-<дата>.jsonl.
 */
import { execSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';

import { detectBaseline } from '../src/baseline/detect';
import { median, parseQueries, scoreQuery } from '../src/evals/queries';
import type { EvalQuery, QueryAnswer, QueryVerdict } from '../src/evals/queries';
import { OllamaChatClient } from '../src/llm/ollama';
import { TracingChatClient } from '../src/llm/tracing';
import type { ModelCallTrace } from '../src/llm/tracing';
import { GATE_MODELS } from '../src/models';
import { parseHistoryFile } from '../src/mileage/schema';
import { checkVehicle } from '../src/pipeline/check-vehicle';
import type { LabeledDataset } from '../src/synthetic/generate';

const date = new Date().toISOString().slice(0, 10);
const TRACE_PATH = `evals/traces/queries-${date}.jsonl`;
const queries = parseQueries(await readFile('evals/queries.jsonl', 'utf8'));
const dataset = JSON.parse(await readFile('data/synthetic/dataset.json', 'utf8')) as LabeledDataset;

async function rawHistory(q: EvalQuery): Promise<string> {
  const ref = q.query.history;
  if (ref.startsWith('file:')) return readFile(ref.slice(5), 'utf8');
  const h = dataset.histories.find((x) => x.history.vehicleId === ref.slice(8));
  if (h === undefined) throw new Error(`немає ${ref}`);
  return JSON.stringify(h.history);
}

const fmt = (xs: readonly string[]): string => (xs.length > 0 ? xs.join(', ') : '—');

interface Row {
  q: EvalQuery;
  sys: QueryVerdict;
  base: QueryVerdict;
  stop: string;
  ms: number;
  calls: ModelCallTrace[];
}

const rows: Row[] = [];
const allCalls: ModelCallTrace[] = [];

for (const q of queries) {
  const parsed = parseHistoryFile(await rawHistory(q));
  if (!parsed.ok) {
    const refused: QueryAnswer = { refused: true, anomalies: [], cited: [] };
    rows.push({ q, sys: scoreQuery(q, refused), base: scoreQuery(q, refused), stop: `refused: ${parsed.error.code}`, ms: 0, calls: [] });
    process.stdout.write(`${q.id}: відмова (${parsed.error.code})\n`);
    continue;
  }
  const history = parsed.value;
  const flags = detectBaseline(history).map((f) => f.recordId);
  const base = scoreQuery(q, { refused: false, anomalies: flags, cited: flags });

  const agent = new TracingChatClient(OllamaChatClient.fromRole('local'), `${q.id}:agent`);
  const verifier = new TracingChatClient(OllamaChatClient.fromSpec(GATE_MODELS.verifier), `${q.id}:verifier`);
  const t0 = Date.now();
  const res = await checkVehicle({ history, agentClient: agent, verifierClient: verifier });
  const ms = Date.now() - t0;
  const anomalies = res.verified?.report.anomalies ?? [];
  const answer: QueryAnswer = {
    refused: false,
    anomalies: anomalies.map((a) => a.recordId),
    cited: anomalies.flatMap((a) => [a.recordId, ...a.evidenceRecordIds]),
  };
  const calls = [...agent.calls, ...verifier.calls];
  allCalls.push(...calls);
  const sys = scoreQuery(q, answer);
  rows.push({ q, sys, base, stop: res.stopReason, ms, calls });
  process.stdout.write(`${q.id}: ${sys.pass ? 'PASS' : 'FAIL'} (база ${base.pass ? 'PASS' : 'FAIL'}), ${(ms / 1000).toFixed(1)} с\n`);
}

const sum = (xs: Array<number | null>): number | null =>
  xs.some((x) => x === null) ? null : xs.reduce<number>((a, x) => a + (x ?? 0), 0);
const sysPass = rows.filter((r) => r.sys.pass).length;
const basePass = rows.filter((r) => r.base.pass).length;
const modelRows = rows.filter((r) => r.calls.length > 0);
const summary = {
  date,
  commit: (() => {
    try { return execSync('git rev-parse --short HEAD', { encoding: 'utf8' }).trim(); } catch { return 'unknown'; }
  })(),
  queries: rows.length,
  systemPassed: sysPass,
  baselinePassed: basePass,
  refusalQueries: rows.filter((r) => r.q.expected.refuse).length,
  refusalsCorrect: rows.filter((r) => r.q.expected.refuse && !r.sys.wrongRefusal).length,
  medianLatencyMs: median(modelRows.map((r) => r.ms)),
  totalLatencyMs: modelRows.reduce((a, r) => a + r.ms, 0),
  modelCalls: allCalls.length,
  agentCalls: allCalls.filter((c) => c.label.endsWith(':agent')).length,
  verifierCalls: allCalls.filter((c) => c.label.endsWith(':verifier')).length,
  inputTokens: sum(allCalls.map((c) => c.inputTokens)),
  outputTokens: sum(allCalls.map((c) => c.outputTokens)),
  agentInputTokens: sum(allCalls.filter((c) => c.label.endsWith(':agent')).map((c) => c.inputTokens)),
  agentOutputTokens: sum(allCalls.filter((c) => c.label.endsWith(':agent')).map((c) => c.outputTokens)),
  cachedInputTokens: allCalls.every((c) => c.cachedInputTokens === null) ? 'не повідомлено' : sum(allCalls.map((c) => c.cachedInputTokens)),
  failedCalls: allCalls.filter((c) => !c.ok).length,
  tracePath: TRACE_PATH,
};

const showTok = (x: number | string | null): string => (x === null ? 'не повідомлено' : String(x));
const report = `# Еталонний набір запитів — прогін

- **Дата:** ${date} · **коміт коду:** \`${summary.commit}\`
- **Набір:** \`evals/queries.jsonl\`, ${rows.length} запитів (з них ${summary.refusalQueries} з правильною відповіддю «відмова»)
- **Команда:** \`npm run eval:queries\` · траса викликів: \`${TRACE_PATH}\`
- **Критерій «пройдено»:** відмова збігається з очікуваною, множина позначених записів точно дорівнює очікуваній, усі \`must_cite\` процитовано.

## Система проти базового варіанта

| | Система (агент + брама) | Базовий варіант (правила) |
|---|---|---|
| Пройдено запитів | **${sysPass} / ${rows.length}** | **${basePass} / ${rows.length}** |
| Відмови там, де треба | ${summary.refusalsCorrect} / ${summary.refusalQueries} | ${summary.refusalsCorrect} / ${summary.refusalQueries} (та сама валідація входу) |
| Медіана затримки на запит | ${((summary.medianLatencyMs ?? 0) / 1000).toFixed(1)} с | < 1 мс |
| Викликів моделі | ${summary.modelCalls} (агент ${summary.agentCalls}, верифікатор ${summary.verifierCalls}) | 0 |
| Токени вхід / вихід | ${showTok(summary.inputTokens)} / ${showTok(summary.outputTokens)} | 0 |
| Кешовані вхідні токени | ${showTok(summary.cachedInputTokens)} | — |

## По запитах

| id | теґи | система | пропущено | зайве | база | зупинка | с | токени вх/вих |
|---|---|---|---|---|---|---|---|---|
${rows.map((r) => `| ${r.q.id} | ${r.q.tags.join(', ')} | ${r.sys.pass ? '✅' : '❌'} | ${fmt(r.sys.missed)} | ${fmt(r.sys.extra)} | ${r.base.pass ? '✅' : '❌'} ${r.base.pass ? '' : `(зайве: ${fmt(r.base.extra)}; пропущено: ${fmt(r.base.missed)})`} | ${r.stop} | ${(r.ms / 1000).toFixed(1)} | ${showTok(sum(r.calls.map((c) => c.inputTokens)))} / ${showTok(sum(r.calls.map((c) => c.outputTokens)))} |`).join('\n')}
`;

await writeFile(TRACE_PATH, allCalls.map((c) => JSON.stringify(c)).join('\n') + '\n', 'utf8');
await writeFile('evals/reports/queries.md', report, 'utf8');
await writeFile('evals/reports/queries-summary.json', `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
process.stdout.write(`\n${report}\n`);
