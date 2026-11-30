# Перенос обработчиков Discord в FRAKTUM

Оставьте клиент Discord со своим официальным подключением. Для FRAKTUM запустите отдельный `FraktumBot` из `sdk/fraktum.js` с токеном из Портала разработчика. Переносите только тот код, которым вправе распоряжаться.

Адаптер `adaptFraktumEvent` из `sdk/discord-adapter.js` переиспользует обработчики двух событий. `MESSAGE_CREATE` предоставляет `message.content`, `message.author.id`, `message.author.bot`, идентификаторы контекста и `reply`. `INTERACTION_CREATE` предоставляет `commandName`, `isChatInputCommand()`, `user.id`, `options.getString('query')` и `reply`. Ответ поддерживает строку или объект с одним полем `content`.

```js
await bot.subscribe({
  events: ['INTERACTION_CREATE'],
  consume: async event => {
    const interaction = adaptFraktumEvent(bot, event)?.payload;
    if (interaction?.commandName === 'hello') await interaction.reply('Привет!');
  }
});
```

Вызов команды в FRAKTUM передаёт текст после имени как один аргумент `query`. Регистрацию команд, разрешения, курсор и обработку повторов настройте отдельно для каждой платформы. Embed, ephemeral-ответы, компоненты, голосовые клиенты, кэш guild и двоичная совместимость протоколов в адаптер не входят. Для Python переиспользуйте функции обработчиков и добавьте собственный транспорт поверх JSON и WSS. [Slash-команды Discord](https://docs.discord.com/developers/docs/interactions/slash-commands) · [Пример Python](examples/bots/request.py)
