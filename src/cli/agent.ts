/**
 * Наскрізний сценарій з командного рядка:
 *
 *   npm run agent -- <історія.json> [--add <id>,<YYYY-MM-DD>,<показ>[,km|mi]]
 *                   [--max-steps N] [--max-tokens N] [--max-ms N] [--trace <файл.jsonl>]
 *
 * Код виходу: 0 — звіт готовий; 2 — прогін зупинено лімітом або недоступністю моделі; 1 — помилка входу.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { DEFAULT_BUDGET } from '../agent/loop';
import type { AgentBudget } from '../agent/loop';
import { OllamaChatClient } from '../llm/ollama';
import type { ChatClient } from '../llm/types';
import { GATE_MODELS } from '../models';
import { MileageRecordSchema, parseHistoryFile } from '../mileage/schema';
import type { MileageRecord } from '../mileage/schema';
import { checkVehicle } from '../pipeline/check-vehicle';

export interface AgentCliIo {
  readonly readFile: (path: string) => Promise<string>;
  readonly writeFile: (path: string, text: string) => Promise<void>;
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
  readonly makeAgentClient: () => ChatClient;
  readonly makeVerifierClient: () => ChatClient;
  readonly now?: () => number;
}

export const AGENT_USAGE =
  'Використання: npm run agent -- <історія.json> [--add id,YYYY-MM-DD,показ[,km|mi]] '
  + '[--max-steps N] [--max-tokens N] [--max-ms N] [--trace файл.jsonl]';

interface ParsedArgs {
  readonly file: string;
  readonly add: MileageRecord[];
  readonly budget: AgentBudget;
  readonly trace?: string;
}

export function parseAgentArgs(argv: readonly string[]): { ok: true; value: ParsedArgs } | { ok: false; error: string } {
  const files: string[] = [];
  const add: MileageRecord[] = [];
  let budget: AgentBudget = DEFAULT_BUDGET;
  let trace: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] ?? '';
    if (!a.startsWith('--')) {
      files.push(a);
      continue;
    }
    const v = argv[++i];
    if (v === undefined) return { ok: false, error: `прапорець ${a} без значення` };
    if (a === '--trace') {
      trace = v;
    } else if (a === '--add') {
      const [id, date, odometer, unit = 'km'] = v.split(',');
      const rec = MileageRecordSchema.safeParse({ id, date, odometer: Number(odometer), unit, source: 'owner' });
      if (!rec.success) return { ok: false, error: `--add ${v}: невалідний запис` };
      add.push(rec.data);
    } else if (a === '--max-steps' || a === '--max-tokens' || a === '--max-ms') {
      const n = Number(v);
      if (!Number.isInteger(n) || n <= 0) return { ok: false, error: `${a} має бути додатним цілим` };
      budget = {
        ...budget,
        ...(a === '--max-steps' ? { maxSteps: n } : a === '--max-tokens' ? { maxTokens: n } : { maxWallMs: n }),
      };
    } else {
      return { ok: false, error: `невідомий прапорець ${a}` };
    }
  }
  const file = files[0];
  if (file === undefined || files.length > 1) return { ok: false, error: AGENT_USAGE };
  return { ok: true, value: { file, add, budget, ...(trace !== undefined ? { trace } : {}) } };
}

export async function runAgentCli(argv: readonly string[], io: AgentCliIo): Promise<number> {
  const args = parseAgentArgs(argv);
  if (!args.ok) {
    io.stderr(args.error);
    return 1;
  }
  let raw: string;
  try {
    raw = await io.readFile(args.value.file);
  } catch (e) {
    io.stderr(`Не вдалося прочитати ${args.value.file}: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
  const parsed = parseHistoryFile(raw);
  if (!parsed.ok) {
    io.stderr(`Невалідний файл історії (${parsed.error.code}): ${parsed.error.message}`);
    return 1;
  }

  const agentClient = io.makeAgentClient();
  const result = await checkVehicle({
    history: parsed.value,
    newRecords: args.value.add,
    agentClient,
    verifierClient: io.makeVerifierClient(),
    budget: args.value.budget,
    ...(io.now !== undefined ? { now: io.now } : {}),
  });

  if (args.value.trace !== undefined) {
    await io.writeFile(args.value.trace, result.trace.map((e) => JSON.stringify(e)).join('\n') + '\n');
  }
  io.stdout(JSON.stringify({
    stopReason: result.stopReason,
    agentModel: agentClient.model,
    verifierModel: result.verified?.verifierModel,
    budget: args.value.budget,
    steps: result.steps,
    agentUsage: result.agentUsage,
    verifierUsage: result.verified?.usage,
    elapsedMs: result.elapsedMs,
    report: result.verified?.report,
    rejectedByVerifier: result.verified?.rejected,
    gateErrors: result.verified?.gateErrors,
  }, null, 2));
  if (result.stopReason !== 'completed') {
    io.stderr(`Прогін зупинено: ${result.stopReason}`);
    return 2;
  }
  return 0;
}

const entryPath = process.argv[1];
if (entryPath !== undefined && pathToFileURL(resolve(entryPath)).href === import.meta.url) {
  process.exitCode = await runAgentCli(process.argv.slice(2), {
    readFile: (p) => readFile(p, 'utf8'),
    writeFile: async (p, t) => {
      await mkdir(dirname(resolve(p)), { recursive: true });
      await writeFile(p, t, 'utf8');
    },
    stdout: (t) => process.stdout.write(`${t}\n`),
    stderr: (t) => process.stderr.write(`${t}\n`),
    makeAgentClient: () => OllamaChatClient.fromRole('local'),
    makeVerifierClient: () => OllamaChatClient.fromSpec(GATE_MODELS.verifier),
  });
}
