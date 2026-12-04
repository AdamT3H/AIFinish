/**
 * Генерує еталонний синтетичний набір: npm run gen:data
 * Детермінований: той самий seed — той самий файл.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

import { generateDataset } from '../src/synthetic/generate';

export const DATASET_SEED = 20261204;
export const DATASET_SIZE = 40;
export const DATASET_PATH = 'data/synthetic/dataset.json';

const out = resolve(DATASET_PATH);
const dataset = generateDataset(DATASET_SEED, DATASET_SIZE);
await mkdir(dirname(out), { recursive: true });
await writeFile(out, `${JSON.stringify(dataset, null, 1)}\n`, 'utf8');

const labels = dataset.histories.flatMap((h) => h.labels);
const records = dataset.histories.reduce((n, h) => n + h.history.records.length, 0);
process.stdout.write(
  `${DATASET_PATH}: ${dataset.histories.length} історій, ${records} записів, `
  + `${labels.filter((l) => l.anomaly).length} аномалій, ${labels.filter((l) => !l.anomaly).length} пасток\n`,
);
