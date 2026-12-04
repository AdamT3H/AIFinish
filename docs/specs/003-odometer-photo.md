# Специфікація 003 — запис пробігу з фото одометра

- **Статус:** прийнято до реалізації
- **Дата:** 2026-12-04
- **Віха:** В3
- **Компонент курсу:** 7 — мультимодальна обробка даних

## Контекст

Власник частіше фотографує приладову панель, ніж переписує число. Фото — новий
недовірений вхід, і його межі закладено в README (≤ 5 МБ, JPEG / PNG / WebP).

## Мета

1. `validatePhoto` — перевірка розміру й медіатипу **за вмістом** (магічні байти),
   а не лише за розширенням.
2. `readOdometerPhoto` — модель зору повертає `{ odometer, unit, legible }` через
   `callStructured` (схема + повтор, компонент 1).
3. Синтетичні фото одометрів, згенеровані скриптом у репозиторії, з розміткою —
   для тестів і вимірювання.

## Контракти

```ts
type PhotoMediaType = 'image/jpeg' | 'image/png' | 'image/webp';
interface PhotoInput { bytes: Uint8Array; declaredMediaType: string }
validatePhoto(p): Result<{ mediaType: PhotoMediaType }>
// відмови: photo_empty, photo_too_large (> 5 242 880 байт),
//          unsupported_media_type, media_type_mismatch (заявлений ≠ фактичний)
interface OdometerReading { odometer: number; unit: 'km' | 'mi' }
readOdometerPhoto(client, p): Promise<Result<OdometerReading>>
// відмови: усі з validatePhoto; unreadable (модель: legible=false);
//          invalid_model_output; model_unavailable
```

Перевищення меж — відмова з поясненням до виклику моделі; фото не обрізається і не
перестискається мовчки.

## Синтетичні фото

Скрипт `npm run gen:photos` малює PNG (власний енкодер на `node:zlib`, без нових
залежностей): семисегментні цифри основного одометра, підпис одиниці, менший
лічильник TRIP як відволікач, різні кольори й розміри. 10 фото + `labels.json`.
Обмеження: це не справжні фото (немає відблисків, перспективи, шуму) — числа на них
оптимістичні щодо реальних фото; це буде записано в аналізі обмежень.

## Критерії прийняття

1. Тести без мережі: кожна відмова `validatePhoto`; PNG / JPEG / WebP розпізнаються
   за байтами; `readOdometerPhoto` передає зображення моделі як base64 з медіатипом;
   `legible=false` → `unreadable`.
2. `npm run eval:photos` друкує точність (точний збіг числа й одиниці) і середню
   затримку на 10 фото, пише звіт із датою й комітом.
