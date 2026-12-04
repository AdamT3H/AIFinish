/**
 * Наскрізний запуск: файл історії → звіт у stdout.
 *
 *   npm run analyze -- <файл.json>             модель (локальна Ollama, роль `local`)
 *   npm run analyze -- <файл.json> --baseline  лише базові правила, без мережі
 */
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { analyzeHistory } from '../analyze/analyze-history';
import { detectBaseline } from '../baseline/detect';
import { OllamaChatClient } from '../llm/ollama';
import type { ChatClient } from '../llm/types';
import { parseHistoryFile } from '../mileage/schema';
import { MemoryMileageStore } from '../store/memory-store';

export interface CliIo {
  readonly readFile: (path: string) => Promise<string>;
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
  readonly makeClient: () => ChatClient;
}

export const USAGE = 'Використання: npm run analyze -- <файл-історії.json> [--baseline]';

export async function runAnalyzeCli(argv: readonly string[], io: CliIo): Promise<number> {
  const baselineOnly = argv.includes('--baseline');
  const files = argv.filter((a) => !a.startsWith('--'));
  const path = files[0];
  if (path === undefined || files.length > 1) {
    io.stderr(USAGE);
    return 1;
  }

  let raw: string;
  try {
    raw = await io.readFile(path);
  } catch (e) {
    io.stderr(`Не вдалося прочитати ${path}: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
  const parsed = parseHistoryFile(raw);
  if (!parsed.ok) {
    io.stderr(`Невалідний файл історії (${parsed.error.code}): ${parsed.error.message}`);
    return 1;
  }
  const history = parsed.value;

  if (baselineOnly) {
    io.stdout(JSON.stringify({ mode: 'baseline', vehicleId: history.vehicleId, flags: detectBaseline(history) }, null, 2));
    return 0;
  }

  const store = new MemoryMileageStore();
  await store.put(history);
  const client = io.makeClient();
  const started = Date.now();
  const result = await analyzeHistory(history.vehicleId, { store, client });
  const latencyMs = Date.now() - started;
  if (!result.ok) {
    io.stderr(`Аналіз не вдався (${result.error.code}): ${result.error.message}`);
    for (const issue of result.error.issues ?? []) io.stderr(`  - ${issue}`);
    return 1;
  }
  io.stdout(JSON.stringify({
    mode: 'model',
    model: client.model,
    attempts: result.attempts,
    usage: result.usage,
    latencyMs,
    baselineFlags: result.baselineFlags,
    report: result.report,
  }, null, 2));
  return 0;
}

const entryPath = process.argv[1];
if (entryPath !== undefined && pathToFileURL(resolve(entryPath)).href === import.meta.url) {
  process.exitCode = await runAnalyzeCli(process.argv.slice(2), {
    readFile: (p) => readFile(p, 'utf8'),
    stdout: (t) => process.stdout.write(`${t}\n`),
    stderr: (t) => process.stderr.write(`${t}\n`),
    makeClient: () => OllamaChatClient.fromRole('local'),
  });
}
