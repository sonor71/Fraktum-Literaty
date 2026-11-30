# Запуск сервера совместной работы Literary

Понадобятся Node.js 24, PostgreSQL и отдельный проект Supabase Literary с настроенными Auth, Data API и Storage. Для разработки браузерного интерфейса используется порт 5173, для WebSocket — 8787. Порядок подготовки схемы указан в [инструкции по миграциям](COLLABORATION_MIGRATIONS.md).

```bash
npm ci
cp .env.example .env.local
```

В `.env.local` задайте URL тестового Supabase, его publishable key и `VITE_COLLABORATION_URL=ws://127.0.0.1:8787`. Запустите приложение через `npm run dev`. В другом терминале загрузите те же публичные параметры и задайте параметры сервиса, затем запустите его.

```bash
node --env-file=.env.local --env-file=/path/to/collaboration-private.env server/collaboration/main.mjs
```

| Переменная | Назначение |
| --- | --- |
| `LIT_COLLAB_DATABASE_URL` | Прямое или сессионное подключение к PostgreSQL под отдельным логином, наследующим `lit_collab_sync`. Для `LISTEN` требуется сессионное соединение. |
| `LIT_COLLAB_ORIGIN` | Точный адрес веб-приложения, например `http://localhost:5173`. Должен совпадать с адресом, открытым в браузере. |
| `LIT_COLLAB_PORT` / `LIT_COLLAB_HOST` | Слушают `127.0.0.1:8787` по умолчанию. |
| `VITE_SUPABASE_URL` / `VITE_SUPABASE_PUBLISHABLE_KEY` | Проверка сессии в Auth. Используйте одинаковый отдельный проект в браузере и сервере. |
| `VITE_COLLABORATION_URL` | Публичный адрес сервиса в конфигурации браузера. Вне localhost применяется `wss://`. |

На VPS завершайте TLS перед сервисом и направляйте путь `/collaboration/<uuid>` с заголовками Upgrade и Connection на этот процесс. Храните строку подключения вне репозитория и клиентской сборки. План запуска предполагает один экземпляр сервера синхронизации. GitHub Actions исполняет тесты и сборку ветки. Публикация приложения и развёртывание нового процесса выполняются отдельно.

Автоматические снимки хранятся в `lit_private.collab_blocks`. Резервная копия PostgreSQL должна включать весь `lit_private`, связанные профили, черновики и историю изданий. Двоичные вложения сохраняются отдельной копией приватного бакета с теми же относительными путями. Для проверки восстановления используйте отдельную базу, затем запросите один подтверждённый проект с новым WebSocket-подключением.

## Локальные проверки

```bash
node --test tests/integration/collaboration-sql.test.js tests/integration/collaboration-wire.test.js
node --test tests/e2e/collaboration-browser.test.js
node scripts/benchmark-collaboration.mjs
node scripts/benchmark-collaboration.mjs --browser
```

Тесты поднимают реальные WebSocket-соединения и исполняют миграции в PGlite. При необходимости каждый отдельный сценарий можно запустить с пустой локальной базой PostgreSQL 17, созданной как `literary_collaboration_test`. Задайте её loopback DSN в `LIT_COLLAB_TEST_DATABASE_URL`. Тестовая схема создаёт глобальные роли, поэтому для следующего отдельного прогона используйте новый тестовый экземпляр PostgreSQL. Для захвата скриншотов задайте `FRAKTUM_COLLAB_SCREENSHOTS=1` перед браузерным тестом. Реальный вход Supabase и файловые URL проверяются отдельно на staging.
