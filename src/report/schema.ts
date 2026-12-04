/**
 * Звіт про історію пробігу — контракт виходу моделі.
 * Схема перевіряє форму, `checkReportReferences` — що звіт не посилається
 * на записи, яких немає (вигадане посилання гірше за пропущену аномалію).
 */
import { z } from 'zod';

import type { MileageHistory } from '../mileage/schema';

export const REPORT_ANOMALY_KINDS = ['rollback', 'typo', 'unit_mismatch', 'implausible_jump', 'other'] as const;

export const MileageReportSchema = z
  .object({
    vehicleId: z.string(),
    anomalies: z.array(
      z
        .object({
          recordId: z.string(),
          kind: z.enum(REPORT_ANOMALY_KINDS),
          evidenceRecordIds: z.array(z.string()).min(1),
          explanation: z.string().min(1),
          confidence: z.enum(['low', 'medium', 'high']),
        })
        .strict(),
    ),
    explainedEvents: z.array(
      z.object({ recordId: z.string(), explanation: z.string().min(1) }).strict(),
    ),
    summary: z.string().min(1),
  })
  .strict();

export type MileageReport = z.infer<typeof MileageReportSchema>;

export function checkReportReferences(report: MileageReport, history: MileageHistory): string[] {
  const ids = new Set(history.records.map((r) => r.id));
  const problems: string[] = [];
  if (report.vehicleId !== history.vehicleId) {
    problems.push(`vehicleId "${report.vehicleId}" не збігається з "${history.vehicleId}"`);
  }
  report.anomalies.forEach((a, i) => {
    if (!ids.has(a.recordId)) problems.push(`anomalies.${i}.recordId: запису "${a.recordId}" немає в історії`);
    a.evidenceRecordIds.forEach((id, j) => {
      if (!ids.has(id)) problems.push(`anomalies.${i}.evidenceRecordIds.${j}: запису "${id}" немає в історії`);
    });
  });
  const flagged = new Set(report.anomalies.map((a) => a.recordId));
  report.explainedEvents.forEach((e, i) => {
    if (!ids.has(e.recordId)) problems.push(`explainedEvents.${i}.recordId: запису "${e.recordId}" немає в історії`);
    if (flagged.has(e.recordId)) {
      problems.push(`запис "${e.recordId}" є і в anomalies, і в explainedEvents — обери одне`);
    }
  });
  return problems;
}
