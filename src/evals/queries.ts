/**
 * Еталонний набір запитів (evals/queries.jsonl) і детерміноване оцінювання відповіді.
 * Чисті функції: тестуються в CI без моделі.
 */
import { z } from 'zod';

export const EvalQuerySchema = z
  .object({
    id: z.string(),
    query: z.object({ history: z.string().regex(/^(dataset:|file:).+/) }).strict(),
    expected: z.object({ refuse: z.boolean(), anomalies: z.array(z.string()) }).strict(),
    must_cite: z.array(z.string()),
    tags: z.array(z.string()).min(1),
  })
  .strict();

export type EvalQuery = z.infer<typeof EvalQuerySchema>;

export function parseQueries(jsonl: string): EvalQuery[] {
  return jsonl.split('\n').filter((l) => l.trim() !== '').map((l) => EvalQuerySchema.parse(JSON.parse(l)));
}

/** Відповідь системи на запит у формі, спільній для системи й базового варіанта. */
export interface QueryAnswer {
  readonly refused: boolean;
  /** recordId позначених аномалій. */
  readonly anomalies: readonly string[];
  /** Усі recordId, на які посилається відповідь (аномалії + докази). */
  readonly cited: readonly string[];
}

export interface QueryVerdict {
  readonly pass: boolean;
  readonly missed: readonly string[];
  readonly extra: readonly string[];
  readonly missingCitations: readonly string[];
  readonly wrongRefusal: boolean;
}

/** Пройдено, якщо відмова збігається з очікуваною, множина аномалій точна і всі must_cite процитовано. */
export function scoreQuery(q: EvalQuery, a: QueryAnswer): QueryVerdict {
  const wrongRefusal = q.expected.refuse !== a.refused;
  const got = new Set(a.anomalies);
  const want = new Set(q.expected.anomalies);
  const missed = [...want].filter((id) => !got.has(id));
  const extra = [...got].filter((id) => !want.has(id));
  const cited = new Set(a.cited);
  const missingCitations = q.must_cite.filter((id) => !cited.has(id));
  return {
    pass: !wrongRefusal && missed.length === 0 && extra.length === 0 && missingCitations.length === 0,
    missed, extra, missingCitations, wrongRefusal,
  };
}

export function median(xs: readonly number[]): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? (s[m] ?? null) : ((s[m - 1] ?? 0) + (s[m] ?? 0)) / 2;
}
