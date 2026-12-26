import {esc} from '../ui.js';

export const sections={
  overview:['Обзор','overview.read'],users:['Пользователи','users.read'],authors:['Авторы','authors.review'],
  works:['Произведения','content.read'],posts:['Публикации','content.read'],reviews:['Рецензии','content.read'],
  communities:['Сообщества','communities.read'],floods:['Флуды','communities.read'],fandoms:['Фандомы','communities.read'],
  wiki:['Wiki','content.read'],bots:['Боты','bots.review'],reports:['Жалобы','reports.read'],appeals:['Апелляции','appeals.review'],
  support:['Поддержка','support.review'],staff:['Персонал','staff.read'],security:['Безопасность','audit.read'],
  audit:['Журнал действий','audit.read'],announcements:['Объявления','announcements.write'],settings:['Настройки','settings.write'],
  monetization:['Монетизация','monetization.manage']
};
export const labels={
  open:'Новое',assigned:'Назначено',reviewing:'На рассмотрении',waiting:'Ожидает сведений',resolved:'Решено',dismissed:'Отклонено',appealed:'Обжалуется',
  pending:'Ожидает проверки',more_information:'Нужны сведения',approved:'Одобрено',rejected:'Отклонено',withdrawn:'Отозвано',
  cancelled:'Отменено',upheld:'Оставлено',reduced:'Смягчено',reopened:'На повторном рассмотрении',
  active:'Доступно',closed:'Закрыто',private:'Частное',public:'Публичное',published:'Опубликовано',archived:'В архиве',
  hidden:'Скрыто',restricted:'Доступ только после входа',changes:'Запрошены исправления',suspended:'Приостановлено',blocked:'Заблокировано',restore:'Восстановить',
  reader:'Читатель',author:'Автор',work:'Произведение',version:'Редакция',fragment:'Отрывок',post:'Пост',comment:'Комментарий',
  post_media:'Вложение',entry:'Материал объединения',reply:'Ответ',wiki:'Статья Wiki',user:'Пользователь',community:'Объединение',bot:'Приложение',
  message:'Сообщение',community_message:'Сообщение канала',review:'Рецензия',warning:'Предупреждение',verification:'Отзыв верификации',bot_review:'Решение по боту',publish:'Публикации',communities:'Создание объединений',
  messenger:'Мессенджер',calls:'Звонки',bots:'Боты',account:'Блокировка аккаунта',registration:'Регистрация Literary',
  publication:'Публикация произведений',voice:'Голосовые звонки',bot_catalog:'Публичный каталог ботов',invites:'Приглашения',
  maintenance:'Техническое обслуживание',public_beta:'Публичная бета',
  spam:'Спам',fraud:'Мошенничество',harassment:'Травля',threats:'Угрозы',privacy:'Чужие персональные данные',
  copyright:'Авторские права',age:'Возрастная маркировка',illegal:'Запрещённый контент',impersonation:'Выдача себя за другого',abuse:'Злоупотребление полномочиями',other:'Другое',
  low:'Низкий',normal:'Обычный',high:'Высокий',urgent:'Срочный'
};
export const textLabel=value=>labels[value]||value||'—';
export const date=value=>value?new Intl.DateTimeFormat('ru-RU',{dateStyle:'medium',timeStyle:'short'}).format(new Date(value)):'—';
export const options=(values,selected)=>values.map(value=>{
  const [key,label]=Array.isArray(value)?value:[value,textLabel(value)];
  return `<option value="${esc(key)}" ${selected===key?'selected':''}>${esc(label)}</option>`;
}).join('');
const attr=(key,value)=>value?`data-${key}="${esc(value)}"`:'';
export const action=(name,label,values={})=>`<button type="button" class="admin-control" data-admin-action="${esc(name)}" ${Object.entries(values).map(([key,value])=>attr(key,value)).join(' ')}>${esc(label)}</button>`;
export const field=(title,value)=>`<div class="admin-field"><dt>${esc(title)}</dt><dd>${esc(value??'—')}</dd></div>`;

const names={users:'Пользователи',new_users:'Новые регистрации',active_users:'Активные за период',readers:'Читатели',authors:'Верифицированные авторы',
  works:'Опубликованные произведения',posts:'Публикации',reviews:'Рецензии',communities:'Сообщества',floods:'Флуды',fandoms:'Фандомы',
  bots:'Зарегистрированные боты',reports:'Открытые жалобы',appeals:'Апелляции в очереди',verification:'Заявки авторов',support:'Открытые обращения'};
const number=new Intl.NumberFormat('ru-RU');
const periods=[[7,'7 дней'],[30,'30 дней'],[90,'90 дней'],[365,'Год']];
export function overview(data,model){
  const max=Math.max(1,...data.registrations.map(item=>item.count));
  return `<form data-admin-form="filter" class="admin-filters"><label>Период<select name="days">${options(periods,Number(model.days||30))}</select></label>
    <label>Группировка<select name="grain">${options([['day','По дням'],['week','По неделям'],['month','По месяцам']],model.grain||'day')}</select></label>
    <button>Применить</button></form>
    <div class="admin-metrics">${Object.entries(names).map(([key,label])=>`<article><small>${label}</small><strong>${data[key]===null?'Нет данных':number.format(data[key]||0)}</strong></article>`).join('')}</div>
    <section class="admin-card"><h3>Динамика регистраций</h3>${data.registrations.length?`<ol class="admin-chart">${data.registrations.map(row=>`<li><time>${esc(row.at.slice(0,10))}</time>
      <meter min="0" max="${max}" value="${Number(row.count)}">${row.count}</meter><strong>${number.format(row.count)}</strong></li>`).join('')}</ol>`:'<p>За этот период данных нет.</p>'}</section>`;
}
const communitySections=['communities','floods','fandoms'];
const auditSections=['audit','security'];
const auditActions={
  owner_bootstrap:'Назначен первый владелец',legacy_staff_import:'Перенесена прежняя роль',
  'staff.assign':'Назначена роль','staff.remove':'Снята роль','role.create':'Создана роль','sanction.apply':'Вынесено наказание',
  'sanction.revoke':'Снято наказание','content.state':'Решение по материалу','community.state':'Решение по объединению',
  'report.claim':'Назначено дело','report.state':'Обновлено дело','report.evidence':'Открыто доказательство',
  'report.identify':'Запрошена личность рецензента','appeal.state':'Рассмотрена апелляция',
  'author.assign':'Назначена заявка','author.state':'Обновлена заявка','author.revoke':'Отозвана верификация',
  'support.claim':'Назначено обращение','support.reply':'Ответ поддержки','support.close':'Закрыто обращение',
  'bot.state':'Решение по приложению','flag.set':'Изменён флаг','announcement.save':'Опубликовано объявление',
  'announcement.withdraw':'Отозвано объявление'
};
export function listView(section,rows,model){
  const isAudit=auditSections.includes(section);
  const community=communitySections.includes(section);
  const stateFilters={
    users:['reader','author'],reports:['open','assigned','reviewing','waiting','resolved','dismissed','appealed'],
    authors:['pending','reviewing','more_information','approved','rejected','withdrawn'],appeals:['pending','upheld','reduced','cancelled','reopened'],
    support:['open','waiting','closed'],bots:['private','pending','approved','rejected','suspended','blocked'],
    works:['published','hidden','restricted','changes'],posts:['public','hidden','restricted','changes'],reviews:['public','hidden','restricted','changes'],
    wiki:['published','hidden','restricted','changes']
  };
  const filterOptions=community?['active','archived','blocked','suspended','hidden']:stateFilters[section]||[];
  const kinds={works:['work','version','fragment'],posts:['post','comment','post_media','entry','reply'],audit:['user','staff','report','review','author','bot','community','flag','appeal','support']};
  const filters=section==='announcements'?'':`<form data-admin-form="filter" class="admin-filters">
    <label>Поиск<input type="search" name="query" value="${esc(model.query)}" placeholder="Имя, содержание или ID"></label>
    ${filterOptions.length?`<label>Статус<select name="status"><option value="">Все</option>${options(filterOptions,model.status)}</select></label>`:''}
    ${kinds[section]?`<label>Тип<select name="kind" aria-label="Тип"><option value="">Все</option>${options(kinds[section],model.kind)}</select></label>`:''}
    ${community?`<label>UUID владельца<input name="owner" value="${esc(model.owner)}"></label><label>Участников от<input type="number" min="0" name="min" value="${esc(model.min)}"></label>`:''}
    ${isAudit?'':`<label>Порядок<select name="sort">${options([['newer','Сначала новые'],['older','Сначала старые']],model.sort||'newer')}</select></label>`}
    <button>Найти</button></form>`;
  return filters+(isAudit&&rows.length?`<div class="admin-actions">${action('export','Скачать эту страницу CSV')}</div>`:'')+
    (rows.length?`<div class="admin-table-wrap"><table class="admin-table"><thead><tr><th>Название или действие</th><th>Состояние</th><th>Дата</th><th>Подробности</th></tr></thead><tbody>
    ${rows.slice(0,25).map(row=>`<tr><th scope="row">${esc(row.label||row.title||auditActions[row.action]||row.action||row.id)}<small>${esc(row.detail||textLabel(row.target_type||row.audience))}${row.quantity==null?'':' · '+number.format(row.quantity)}</small></th>
    <td>${esc(row.withdrawn_at?'Отозвано':textLabel(row.status||row.kind))}</td><td>${esc(date(row.created||row.created_at||row.starts_at))}</td>
    <td>${isAudit?`<details><summary>Запись</summary><p>${esc(row.reason||'')}</p><dl>${field('Сотрудник',row.actor_id)}${field('Объект',row.target_id)}</dl><pre>${esc(JSON.stringify(row.changes,null,2))}</pre></details>`:
      action('open','Открыть',{id:row.id})}</td></tr>`).join('')}</tbody></table></div>`:'<p class="admin-empty">Записи по этим условиям не найдены.</p>')+
    `<div class="admin-actions admin-pager">${model.offset?action('previous','Назад'):''}${rows.length>25?action('next','Далее'):''}</div>`;
}
