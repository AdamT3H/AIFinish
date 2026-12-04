# Базовий варіант — вимір

- **Дата:** 2026-12-04
- **Коміт коду:** `1d10980`
- **Набір:** `data/synthetic/dataset.json`, 40 історій
- **Команда:** `npm run eval:baseline`

| Метрика | Значення |
|---|---|
| Precision | 0.615 |
| Recall | 0.842 |
| **F1** | **0.711** |
| TP / FP / FN | 32 / 20 / 6 |
| Хибні тривоги на пастках | 50.0 % (з 10) |

## Знайдено за видом аномалії

| Вид | Знайдено |
|---|---|
| rollback | 5 / 5 |
| stealth_rollback | 0 / 5 |
| typo_missing_digit | 10 / 10 |
| typo_extra_digit | 11 / 12 |
| unit_mismatch | 6 / 6 |

## Позначені пастки

| Вид | Позначено |
|---|---|
| odometer_replaced | 5 / 5 |
| long_gap | 0 / 5 |
