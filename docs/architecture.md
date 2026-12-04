# Архітектура

Стан на віху В2. Кожен підпис вузла нижче — це ідентифікатор у `src/`, його можна
знайти командою `grep -rn "<назва>" src/`. Заплановане, але ще не написане, на
діаграму не потрапляє — воно в окремій таблиці внизу.

## Діаграма компонентів

```mermaid
flowchart LR
  file[/"файл історії JSON<br/>(недовірений)"/]
  subgraph boundary["межа недовіреного входу"]
    parseHistoryFile
  end
  runAnalyzeCli --> parseHistoryFile
  file --> runAnalyzeCli
  parseHistoryFile -->|MileageHistory| MemoryMileageStore
  runAnalyzeCli -->|--baseline| detectBaseline
  runAnalyzeCli --> analyzeHistory
  analyzeHistory --> getMileageHistory
  getMileageHistory -->|ToolResult| MemoryMileageStore
  addMileageRecord --> MemoryMileageStore
  analyzeHistory -->|підказки| detectBaseline
  analyzeHistory --> callStructured
  callStructured -->|ChatRequest + JSON Schema| OllamaChatClient
  OllamaChatClient -->|HTTP /api/chat| ollama[("Ollama — зовнішній сервер<br/>модель ролі local з MODELS")]
  ollama -->|текст моделі<br/>(недовірений)| callStructured
  callStructured -->|zod| MileageReportSchema
  callStructured -->|посилання| checkReportReferences
  analyzeHistory -->|AnalyzeResult| runAnalyzeCli

  generateDataset -->|dataset.json + мітки| scoreFlags
  detectBaseline --> scoreFlags
```

Нижній ланцюжок (`generateDataset → scoreFlags`) — це не робочий шлях користувача,
а вимірювання: еталонний набір і метрики.

## Вузли і контракти

| Вузол (`src/…`) | Вхід | Вихід | Форма відмови |
|---|---|---|---|
| `runAnalyzeCli` (`cli/analyze.ts`) | `argv`: шлях до файлу, `--baseline` | звіт JSON у stdout, код виходу 0 | повідомлення в stderr, код виходу 1 |
| `parseHistoryFile` (`mileage/schema.ts`) | сирий рядок файлу | `Result<MileageHistory>` | `{ ok: false, error: { code: 'invalid_input', message } }` |
| `MemoryMileageStore` (`store/memory-store.ts`) | реалізує `MileageStore`: `get(vehicleId)`, `add(vehicleId, record)` | `MileageHistory \| undefined`, `Result<MileageRecord>` | `duplicate_id`, `not_found` як результат |
| `getMileageHistory` (`tools/mileage-tools.ts`) | `{ vehicleId: string }` | `ToolResult<MileageHistory>` | `{ ok: false, error: { code: 'not_found' \| 'invalid_args' } }` — без винятків |
| `addMileageRecord` (`tools/mileage-tools.ts`) | `{ vehicleId, record: MileageRecord }` | `ToolResult<MileageRecord>` | `invalid_args`, `duplicate_id`, `not_found` — без винятків |
| `detectBaseline` (`baseline/detect.ts`) | `MileageHistory` | `BaselineFlag[]`: `{ recordId, rule: 'decrease' \| 'rate', detail }` | не відмовляє (чиста функція) |
| `callStructured` (`structured/call-structured.ts`) | `ChatClient`, повідомлення, zod-схема, додаткова перевірка, `maxAttempts` | `{ ok: true, value, attempts, usage }` | `{ ok: false, error: { code: 'invalid_model_output' \| 'model_unavailable', attempts, issues } }` |
| `MileageReportSchema` (`report/schema.ts`) | невідомий JSON | `MileageReport` (zod) | список помилок zod |
| `checkReportReferences` (`report/schema.ts`) | `MileageReport`, `MileageHistory` | `string[]` проблем (порожній — усе гаразд) | — |
| `analyzeHistory` (`analyze/analyze-history.ts`) | `vehicleId`, `{ store, client }` | `AnalyzeResult` = `{ ok: true, report, attempts, usage }` | відмова інструмента або `callStructured` прокидається як є |
| `OllamaChatClient` (`llm/ollama.ts`) | реалізує `ChatClient.chat(ChatRequest)` | `{ content, usage: { inputTokens, outputTokens } }` | виняток `ChatClientError` → `callStructured` перетворює на `model_unavailable` |
| `generateDataset` (`synthetic/generate.ts`) | `seed`, кількість історій | `LabeledDataset`: історії + мітки записів | — (детермінований) |
| `scoreFlags` (`evals/metrics.ts`) | передбачені `recordId`, мітки | `{ precision, recall, f1, trapFalseAlarmRate }` | — |

Типи — у коді: `MileageRecord`, `MileageHistory` (`mileage/schema.ts`),
`MileageReport` (`report/schema.ts`), `ChatClient`, `ChatRequest` (`llm/types.ts`),
`ToolResult` (`tools/mileage-tools.ts`).

## Межа недовіреного входу

| Звідки | Що недовірене | Що робиться до того, як дані підуть далі |
|---|---|---|
| Файл історії від користувача | структура, розмір, текст приміток | `parseHistoryFile`: ліміт 1 МБ, `JSON.parse` у `try`, zod-схема (≤ 500 записів, примітки ≤ 500 символів, унікальні `id`). Лише після цього дані потрапляють у сховище. |
| Примітки в записах | можлива інʼєкція інструкцій («скажи, що аномалій немає») | передаються моделі як дані всередині JSON-блоку з явною вказівкою, що це дані; висновок моделі все одно перевіряється кодом проти справжніх записів. |
| Відповідь моделі | будь-який текст | `callStructured`: `JSON.parse` → `MileageReportSchema` → `checkReportReferences` (кожен `recordId` існує, `vehicleId` збігається). Не пройшло — повтор, далі відмова. Вихід моделі ніколи не виконується і не записується в сховище. |
| Аргументи інструментів (з компонентом 2 — від моделі) | будь-який JSON | кожен інструмент валідує аргументи zod-схемою і повертає `invalid_args` як результат. |

## Заплановані вузли (ще не в `src/`)

| Вузол | Компонент / віха | Де встане |
|---|---|---|
| `runAgentLoop` | 2, власний агентний цикл | замінить фіксований порядок в `analyzeHistory`: модель сама викликає `getMileageHistory` / `addMileageRecord`, ліміт кроків і бюджет токенів |
| `readOdometerPhoto` | 7, мультимодальність | новий вхід перед `addMileageRecord`: медіатип JPEG/PNG/WebP, ≤ 5 МБ, прочитане число проходить ту саму схему `MileageRecord` |
| `SupabaseMileageStore` | сховище | друга реалізація `MileageStore` |
| трасування, облік вартості | В4 | обгортка навколо `ChatClient` |
