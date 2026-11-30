# Как запустить бота FRAKTUM

1. Создайте приложение в разделе «Портал разработчика», создайте бота и выпустите токен. Сохраните токен в секретах процесса. Для приглашения от другого владельца включите показ в каталоге.
2. Откройте раздел «Боты» во флуде или фандоме. Выберите бота, каналы и только нужные разрешения. Администратор может позже изменить набор или отключить бота.
3. Установите зависимости командой `npm ci`. Задайте `FRAKTUM_BOT_URL`, `FRAKTUM_BOT_TOKEN`, `FRAKTUM_CLUB_ID`. Для разных процессов задайте отдельные пути `FRAKTUM_BOT_STATE` с доступом только владельца. Файл состояния содержит курсор и для опроса выбор пользователей.

| Сценарий | Команда запуска | Настройка |
| --- | --- | --- |
| Приветствие | `node examples/bots/run.mjs welcome` | `read`, `write`, `FRAKTUM_CHANNEL_ID` |
| Опросы | `node examples/bots/run.mjs poll` | `interaction`, `write`. Зарегистрируйте `/poll` и `/vote` |
| Спам | `node examples/bots/run.mjs spam` | `read`, `moderate`. Пример скрывает сообщения с пятью ссылками |
| Рекомендации | `node examples/bots/run.mjs recommend` | `interaction`, `write`. Зарегистрируйте `/recommend`. Укажите путь `FRAKTUM_BOOK_CATALOGUE` к JSON-массиву книг с полями `title`, `author`, `genre` |

`python3 examples/bots/request.py` запрашивает доступные каналы через стандартную библиотеку Python. Клиенты используют настоящий API v1. [Bot API](BOT_API.md) · [Gateway](BOT_GATEWAY.md)
