# Архітектура

Стан на віху В3. Кожен підпис вузла нижче — ідентифікатор у `src/`, його можна знайти
командою `grep -rn "<назва>" src/`. Заплановане, але не написане, на діаграму не потрапляє.

## Діаграма компонентів

```mermaid
flowchart LR
  file[/"файл історії JSON + --add<br/>(недовірений)"/] --> runAgentCli
  subgraph boundary["межа недовіреного входу"]
    parseHistoryFile
    parseAgentArgs
  end
  runAgentCli --> parseAgentArgs
  runAgentCli --> parseHistoryFile
  runAgentCli -->|MileageHistory, нові записи, AgentBudget| checkVehicle

  subgraph c2["компонент 2 · агентний цикл"]
    runMileageAgent --> runAgentLoop
  end
  checkVehicle --> runMileageAgent
  runAgentLoop -->|ChatRequest + tools| OllamaChatClient
  OllamaChatClient -->|HTTP /api/chat| ollama[("Ollama — зовнішній сервер<br/>агент: роль local з MODELS")]
  ollama -->|toolCalls<br/>(недовірені)| runAgentLoop

  subgraph tools["buildMileageTools — межі інструментів"]
    getMileageHistory
    addMileageRecord
    submitReport
  end
  runAgentLoop -->|аргументи від моделі| tools
  getMileageHistory --> MemoryMileageStore
  addMileageRecord --> MemoryMileageStore

  subgraph c1["компонент 1 · структурований вивід"]
    MileageReportSchema
    checkReportReferences
    callStructured
  end
  submitReport --> MileageReportSchema
  submitReport --> checkReportReferences

  subgraph c5["компонент 5 · брама"]
    verifyReport
  end
  checkVehicle -->|MileageReport| verifyReport
  verifyReport --> callStructured
  callStructured --> verifier[("Ollama<br/>верифікатор: GATE_MODELS.verifier")]
  verifyReport -->|VerifiedReport| runAgentCli

  generateDataset -->|dataset.json + мітки| scoreFlags
  detectBaseline --> scoreFlags
  checkVehicle --> scoreFlags
```

Нижній ланцюжок (`generateDataset → scoreFlags`) — вимірювання, а не шлях користувача:
`evals/run-baseline.ts` і `evals/run-system.ts`.

Старий шлях В2 (`runAnalyzeCli → analyzeHistory`, один виклик моделі без циклу) лишився
як режим порівняння, див. D10.

## Наскрізний сценарій

1. Власник запускає `npm run agent -- історія.json --add r11,2024-09-01,31880`.
2. `parseHistoryFile` і `parseAgentArgs` валідують вхід; невалідне — код 1, модель не викликається.
3. `checkVehicle` кладе історію в сховище і запускає `runMileageAgent`.
4. `runAgentLoop` викликає модель; модель сама викликає `addMileageRecord` (лише запис
   власника), `getMileageHistory` і `submitReport`. Помилки інструментів повертаються
   моделі як результат. Ліміти кроків, токенів і часу перевіряються перед кожним кроком.
5. `submitReport` приймає звіт лише після `MileageReportSchema` і `checkReportReferences`
   проти поточної історії — інакше модель отримує перелік помилок і виправляє.
6. `verifyReport` на іншій моделі перевіряє кожну аномалію; непідтверджені — у `rejected`.
7. CLI друкує звіт і (з `--trace`) пише трасу JSONL. Код 0 — звіт готовий, 2 — зупинка за лімітом.

Вилучення будь-якого компонента ламає сценарій: без циклу (2) ніхто не викликає
інструменти і не додає запис; без `submitReport` зі схемою (1) цикл не має умови
завершення; без брами (5) `checkVehicle` не повертає `VerifiedReport`, який друкує CLI.

## Вузли і контракти

| Вузол (`src/…`) | Вхід | Вихід | Форма відмови |
|---|---|---|---|
| `runAgentCli` (`cli/agent.ts`) | `argv` | JSON у stdout; код 0 / 2 | код 1 + stderr |
| `parseAgentArgs` (`cli/agent.ts`) | `argv` | `{ file, add: MileageRecord[], budget, trace? }` | `{ ok: false, error }` |
| `parseHistoryFile` (`mileage/schema.ts`) | сирий рядок | `Result<MileageHistory>` | `invalid_input` |
| `checkVehicle` (`pipeline/check-vehicle.ts`) | `CheckVehicleInput` | `CheckVehicleResult`: `stopReason`, `verified?`, `trace` | `verified` відсутній, якщо `stopReason ≠ completed` |
| `runMileageAgent` (`agent/mileage-agent.ts`) | `vehicleId`, сховище, нові записи, клієнт, бюджет | `AgentRunResult<MileageReport>` | `stopReason` |
| `runAgentLoop` (`agent/loop.ts`) | клієнт, `AgentTool[]`, `finalTool`, `AgentBudget` | `AgentRunResult<T>` | `step_limit`, `token_budget`, `time_limit`, `model_unavailable`, `quota_exhausted` |
| `buildMileageTools` (`agent/mileage-agent.ts`) | `MileageAgentDeps` | `AgentTool[]` | — |
| `getMileageHistory` (інструмент) | `{ vehicleId }` | рядки з `deltaKm`, `days`, `kmPerDay` | `forbidden`, `not_found`, `invalid_args`, `internal` |
| `addMileageRecord` (інструмент) | `{ vehicleId, record }` | доданий запис | `forbidden` (не запис власника / інше авто), `duplicate_id`, `invalid_args` |
| `submitReport` (інструмент) | `MileageReport` | прийнятий звіт → `completed` | `invalid_args` з переліком проблем |
| `callStructured` (`structured/call-structured.ts`) | клієнт, повідомлення, схема, `validate` | `{ ok, value, attempts, usage }` | `invalid_model_output`, `model_unavailable`, `quota_exhausted` |
| `verifyReport` (`verifier/verify-report.ts`) | звіт, історія, клієнт-верифікатор, модель агента | `VerifiedReport`: `report`, `rejected`, `gateErrors` | однакова модель — виняток конфігурації; відмова верифікатора → аномалія лишається з `confidence: 'low'` |
| `OllamaChatClient` (`llm/ollama.ts`) | `ChatRequest` (повідомлення, tools, jsonSchema) | `ChatResponse` з `toolCalls` і токенами | `ChatClientError` (`kind: 'quota'` для HTTP 429) |
| `MemoryMileageStore` (`store/memory-store.ts`) | `MileageStore` | — | `not_found`, `duplicate_id` |
| `detectBaseline`, `generateDataset`, `scoreFlags` | див. В2 | | |

## Межа недовіреного входу

| Звідки | Що недовірене | Що робиться до того, як дані підуть далі |
|---|---|---|
| Файл історії | структура, розмір, текст приміток | `parseHistoryFile`: ≤ 1 МБ, zod-схема, ≤ 500 записів, примітки ≤ 500 символів |
| Прапорець `--add` | новий запис | `parseAgentArgs` → `MileageRecordSchema` |
| Примітки в записах | інʼєкція інструкцій | системні промпти агента й верифікатора кажуть, що це дані; висновки перевіряються кодом і другою моделлю |
| Виклики інструментів від моделі | назва й аргументи | невідома назва → `unknown_tool`; аргументи — zod кожного інструмента; `vehicleId` зафіксований; додати можна лише запис власника (`forbidden` інакше) |
| Звіт моделі | будь-який JSON | `submitReport`: схема + посилання на наявні записи; далі брама `verifyReport` |
| Вердикт верифікатора | будь-який текст | `callStructured` з `VerdictSchema`; відмова брами не видаляє знахідку |

## Заплановане (ще не в `src/`)

| Що | Віха |
|---|---|
| `SupabaseMileageStore` — друга реалізація `MileageStore` | після В3 |
| трасування з токенами й часом у спільному форматі, облік вартості | В4 |
| сторінка звіту для покупця в `app/` | В4–В5 |
