/**
 * Наскрізний сценарій системи:
 *   історія + нові записи власника
 *   → runMileageAgent (компонент 2: цикл, інструменти, бюджет)
 *   → submitReport (компонент 1: схема + посилання, повтор через помилку-результат)
 *   → verifyReport (компонент 5: брама на іншій моделі)
 *   → звіт для покупця.
 */
import { runMileageAgent } from '../agent/mileage-agent';
import type { AgentBudget, AgentTraceEvent, StopReason } from '../agent/loop';
import type { ChatClient, TokenUsage } from '../llm/types';
import type { MileageHistory, MileageRecord } from '../mileage/schema';
import { MemoryMileageStore } from '../store/memory-store';
import { verifyReport } from '../verifier/verify-report';
import type { VerifiedReport } from '../verifier/verify-report';

export interface CheckVehicleInput {
  readonly history: MileageHistory;
  readonly newRecords?: readonly MileageRecord[];
  readonly agentClient: ChatClient;
  readonly verifierClient: ChatClient;
  readonly budget?: AgentBudget;
  readonly now?: () => number;
}

export interface CheckVehicleResult {
  readonly stopReason: StopReason;
  /** Є лише якщо агент завершив роботу (`completed`). */
  readonly verified?: VerifiedReport;
  readonly finalHistory: MileageHistory;
  readonly steps: number;
  readonly agentUsage: TokenUsage;
  readonly elapsedMs: number;
  readonly trace: readonly AgentTraceEvent[];
}

export async function checkVehicle(input: CheckVehicleInput): Promise<CheckVehicleResult> {
  const store = new MemoryMileageStore();
  await store.put(input.history);
  const run = await runMileageAgent({
    vehicleId: input.history.vehicleId,
    store,
    newRecords: input.newRecords ?? [],
    client: input.agentClient,
    ...(input.budget !== undefined ? { budget: input.budget } : {}),
    ...(input.now !== undefined ? { now: input.now } : {}),
  });
  const finalHistory = (await store.get(input.history.vehicleId)) ?? input.history;
  const base = {
    stopReason: run.stopReason,
    finalHistory,
    steps: run.steps,
    agentUsage: run.usage,
    elapsedMs: run.elapsedMs,
    trace: run.trace,
  };
  if (run.stopReason !== 'completed' || run.value === undefined) return base;
  const verified = await verifyReport(run.value, finalHistory, input.verifierClient, input.agentClient.model);
  return { ...base, verified };
}
