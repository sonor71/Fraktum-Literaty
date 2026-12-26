# Literature migration manifest

The canonical in-repository history currently starts at the additive v0.19 boundary. Earlier production migrations must be reconciled from the linked project's migration table before a baseline is added.

- 202610040001 identity/discovery
- 202610040002 evaluation/fragments
- 202610040003 annotations/feedback
- 202610040004 achievements
- 202610110001 taxonomy v2
- 202610110002 RPC security hardening
- 202610110003 taxonomy v2 production reconciliation (idempotent repair for projects where the v2 relations are absent)
- 202610260001 profile UPDATE grant, privileged-field guard, coherent media lifecycle policies and atomic profile save
- 202610260002 persisted-admin verification RPC gate and scoped definer EXECUTE/search-path reconciliation
- 20261027113527 conversation creator INSERT RETURNING / creator-or-member SELECT policies (production hotfix reconciliation)
- 20261129174211 Studio drafts with compare-and-swap, transactional publication and taxonomy, private work assets, excerpt and review APIs
- 20261129220016 private immutable Studio checkpoints and version-specific full-review acceptance
- 20261130131218 collaborative Studio authority, project membership, private anchored threads and durable CRDT logs
- 20261130135617 Literary community metadata, roles, invitations, membership receipts and channel isolation
- 20261130135852 community entries, replies, anonymous polls, existing messenger channels, reports and private media
- 20261130140320 published edition references, literary events and separately authorized Studio links

### Communication v0.25

Добавлять по порядку после v0.24. Сверяйте реальные таблицы, политики и RPC. При применении через Management API имена файлов и номера записей могут различаться.

- `20261130194510_communication_spaces.sql` — форматы, авторский значок, приватные коды, лимит флудов.
- `20261130194512_communication_voice.sql` — роли сервиса, голосовые каналы, допуск по членству и десять мест.
- `20261130194514_fandom_wiki.sql` — редакции, категории, предложения и права на вложения Wiki.
- `20261130195838_literary_bot_api.sql` — боты, права установок, события и отдельная роль сервиса.
- `20261130200831_communication_chat_tools.sql` — действия мессенджера, категории фандомов и уведомления.

[Применение на отдельном стенде](../../CALL_DEPLOYMENT.md)


### Administration v0.26

- `20261201135349_administration_permissions.sql` — штатные роли Literary, проверка сессии, одноразовое назначение владельца и аудит.
- `20261201135352_administration_safety.sql` — санкции, правила доступа, возраст, медиа и интеграция действующих RPC.
- `20261201135354_administration_workflows.sql` — дела, апелляции, верификация, поддержка, объявления и административный API.

[Порядок применения на стенде](../../ADMINISTRATION_BOOTSTRAP.md)

### v0.28 Монетизация

- `20261226153000_monetization.sql` — кампании, приватные баннеры, Premium, серверные платёжные операции и административные полномочия.
- `20261226153100_studio_asset_history.sql` — проверка ссылок на файлы в сохранённых версиях под существующим RLS.

[Порядок установки на стенде и подключение провайдера](../../MONETIZATION-v0.28.md)
