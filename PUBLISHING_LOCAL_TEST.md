# Локальная среда проверок Literary

Нужны Node.js 24, npm, Chromium и утилиты Poppler (`pdftotext`, `pdffonts`, `pdfinfo`). На Debian пакет Poppler называется `poppler-utils`. Для официальной дополнительной проверки EPUB 3 требуется Java и [EPUBCheck](https://github.com/w3c/epubcheck/releases).

```bash
npm ci
npm run lint
npm run typecheck
npm run test
npm run test:integration
VITE_SUPABASE_URL=https://local-fixture.supabase.co \
VITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_local_fixture npm run build
npm run test:e2e
npm audit
node scripts/benchmark-book-studio.mjs
node scripts/benchmark-book-studio.mjs --recovery
```

Если Chromium установлен вне стандартного пути, задайте `CHROMIUM_PATH`. Автономная браузерная среда поднимает приложение и перехватывает запросы к Supabase. Автор, читатель и административная конфигурация воспроизводятся фикстурами в имеющихся сценариях. PGlite исполняет SQL с отдельными идентификаторами двух авторов и читателя и с ролями `authenticated` и `anon`. Проверки администратора регрессионного набора используют отдельную локальную SQL-фикстуру.

Повторить выгрузку приложений к отчёту и проверить файлы можно следующими командами.

```bash
FRAKTUM_EXAMPLES=1 node --test tests/e2e/publishing-browser.test.js
unzip -l docs/examples/fraktum-publishing.docx
pdfinfo docs/examples/fraktum-publishing.pdf
pdftotext docs/examples/fraktum-publishing.pdf -
pdffonts docs/examples/fraktum-publishing.pdf
java -jar /path/to/epubcheck.jar docs/examples/fraktum-publishing.epub
```

Для ручного запуска подключите приложение к независимому проекту с восстановленной базовой схемой в порядке [миграций](PUBLISHING_MIGRATIONS.md). Укажите его URL и только publishable key в `.env.local`, затем выполните `npm run dev`. В тестах используются предзаданные локальные личности. Вход OTP реальных аккаунтов и выдача подписанных Storage URL требуют отдельного стенда с настроенными Auth и Storage.
