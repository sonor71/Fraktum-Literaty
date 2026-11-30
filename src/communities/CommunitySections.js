import {esc} from '../ui.js';
import {messageHTML} from '../chat/ChatView.js';
import {admin,assetImage,button,clubEmpty,clubURL,date,manage,memberTabs,pagination,roles,routeLink,valueOptions} from './CommunityView.js';

const attr=(key,value)=>`data-${key}="${esc(value)}"`;
const posts={post:'Публикация',news:'Новость',announcement:'Объявление',poll:'Опрос',thread:'Обсуждение'};
const events={contest:'Конкурс',reading:'Совместное чтение',discussion:'Обсуждение книги',marathon:'Писательский марафон',
  meeting:'Тематическая встреча',assignment:'Творческое задание',author_meeting:'Встреча автора и читателей'};
const projects={collection:'Сборник',novel:'Совместный роман',journal:'Литературный журнал',universe:'Коллективная вселенная',anthology:'Антология'};
const acceptMedia='image/png,image/jpeg,image/webp,image/gif,video/mp4,video/webm';
const fandomKinds={fanfic:'Фанфики',fanart:'Фан-арты',theory:'Теории'};
const canPublish=(club,section)=>canWrite(club)&&(section!=='feed'||club.format!=='community'||admin(club));
const canWrite=club=>club.can_write&&!club.archived_at;
const eventStates={scheduled:'Запланировано',finished:'Завершено',cancelled:'Отменено'};

function nameOf(item){return item.nickname||item.username||'Пользователь';}
function safeLink(value){
  try{const url=new URL(value);if(['https:','http:'].includes(url.protocol))return url.href;}
  catch{/* An unsupported link is omitted. */}
  return '';
}
function workOptions(works){
  return works.map(work=>`<option value="${esc(work.cloudId)}@${esc(work.cloudVersionId)}">${esc(work.title)} · ${esc(work.author||'Автор')}</option>`).join('');
}
function openWork(id,title){
  return id?`<button type="button" class="text-btn" data-action="open-work" data-id="cloud:${esc(id)}">${esc(title||'Открыть произведение')}</button>`:'';
}
export function attachments(paths=[]){
  return paths.length?`<div class="club-attachments">${paths.map(path=>`<figure>${/\.(mp4|webm)$/.test(path)
    ?`<video controls preload="none" data-club-asset="${esc(path)}" aria-label="Видео"></video>`
    :assetImage(path,'Вложение')}<figcaption hidden data-club-asset-error>Файл недоступен</figcaption></figure>`).join('')}</div>`:'';
}
export const closeEditor=()=>button('close-editor','Отмена');
const mediaInput=(single=false)=>`<label>${single?'Изображение':'Вложения'}<input type="file" name="attachments" accept="${single?'image/*':acceptMedia}" ${single?'':'multiple'}></label>`;
const formActions=(label='Сохранить')=>`<div class="club-actions"><button type="submit" class="primary">${esc(label)}</button>${closeEditor()}</div>`;
const actionFor=(action,label,id,kind='')=>button(action,label,`${attr('id',id)} ${kind?attr('kind',kind):''}`);

function voteForm(item,club){
  if(!item.poll)return '';
  const poll=item.poll;
  const writable=canWrite(club)&&!item.closed&&!item.hidden&&(!poll.ends_at||Date.parse(poll.ends_at)>Date.now());
  return `<form data-club-form="vote" data-id="${esc(item.id)}" class="club-poll">
    <fieldset><legend>${poll.anonymous?'Анонимное голосование':'Открытое голосование'}</legend>${poll.options.map((label,index)=>
      `<label><input type="${poll.multiple?'checkbox':'radio'}" name="choice" value="${index+1}"
        ${poll.mine?.includes(index+1)?'checked':''} ${writable?'':'disabled'}><span>${esc(label)}</span><output>${poll.counts[index]}</output></label>`).join('')}</fieldset>
    ${poll.ends_at?`<small>Окончание ${esc(date(poll.ends_at))}</small>`:''}
    ${writable?'<button type="submit">Голосовать</button>':''}
    ${poll.voters?.length?`<details><summary>Участники голосования</summary><ul>${poll.voters.map(voter=>
      `<li>${esc(voter.name)} · ${esc(voter.choices.map(i=>poll.options[i-1]).join(', '))}</li>`).join('')}</ul></details>`:''}
  </form>`;
}

function entryCard(club,section,item,actor){
  const staff=manage(club);
  const editable=canWrite(club)&&(staff||item.author_id===actor);
  const link=safeLink(item.link);
  return `<article class="club-entry ${item.hidden?'is-muted':''}" data-club-entry="${esc(item.id)}">
    <div class="club-meta"><b>${esc(nameOf(item))}</b><time>${esc(date(item.created_at))}</time>${item.pinned?'<span class="club-badge">Закреплено</span>':''}
      ${item.closed?'<span class="club-badge">Закрыто</span>':''}${item.hidden?'<span class="club-badge">Скрыто</span>':''}
      ${item.type==='news'||item.type==='announcement'?`<span class="club-badge accent">${posts[item.type]}</span>`:''}</div>
    ${item.fandom_kind?`<span class="club-badge accent">${esc(fandomKinds[item.fandom_kind])}</span>`:''}
    ${item.title?`<h2>${routeLink(club.slug,section,item.title,item.id)}</h2>`:''}
    ${item.body?`<p class="club-preserve">${esc(item.body)}</p>`:''}
    ${attachments(item.assets)}${link?`<a href="${esc(link)}" target="_blank" rel="noopener noreferrer">${esc(link)}</a>`:''}
    ${openWork(item.work_id,item.work_title)}${item.excerpt?`<blockquote>${esc(item.excerpt)}</blockquote>`:''}
    ${voteForm(item,club)}
    <div class="club-actions">
      ${canWrite(club)&&!item.hidden?button('entry-like',`Нравится · ${item.likes}`,`${attr('id',item.id)} aria-pressed="${item.liked}"`):`<span>Нравится · ${item.likes}</span>`}
      ${actionFor('open-replies',`Ответы · ${item.replies}`,item.id)}
      ${routeLink(club.slug,section,'Ссылка',item.id,'club-link')}
      ${!item.hidden?actionFor('report','Пожаловаться',item.id,'entry'):''}
      ${editable&&!item.hidden?actionFor('edit-entry','Редактировать',item.id)+actionFor('entry-state',staff?'Скрыть':'Удалить',item.id,'hide'):''}
      ${staff&&canWrite(club)?actionFor('entry-state',item.pinned?'Открепить':'Закрепить',item.id,item.pinned?'unpin':'pin')+
        (section==='discussions'||item.poll?actionFor('entry-state',item.closed?'Открыть':'Закрыть',item.id,item.closed?'reopen':'close'):'')+
        (item.hidden?actionFor('entry-state','Восстановить',item.id,'restore'):''):''}
    </div><div data-club-replies="${esc(item.id)}"></div>
  </article>`;
}

export function feedView(club,section,data,state,actor,entry){
  return `<div class="club-section-head"><h2>${section==='feed'?(club.format==='fandom'?'Материалы фандома':'Лента сообщества'):'Тематические обсуждения'}</h2><div class="club-actions">
    ${canPublish(club,section)?button('new-entry',section==='feed'?'Новая публикация':'Новое обсуждение','','primary'):''}
    ${section==='discussions'&&admin(club)&&canWrite(club)?button('new-topic','Добавить категорию'):''}
    ${entry?routeLink(club.slug,section,'Все записи','','club-link'):''}</div></div>
    ${!entry?`<form data-club-form="feed-filter" class="club-filters"><label>Сортировка<select name="sort">${valueOptions({new:'Новые',old:'Старые',active:'Последняя активность',replies:'Число ответов',popular:'Популярные'},state.sort)}</select></label>
      ${section==='discussions'?`<label>Категория<select name="category"><option value="">Все категории</option>${valueOptions(Object.fromEntries(data.categories.map(category=>[category.id,category.name])),state.category)}</select></label>`:''}
      ${section==='feed'&&club.format==='fandom'?`<label>Материалы<select name="fandom_kind"><option value="">Все</option>${valueOptions(fandomKinds,state.fandom_kind)}</select></label>`:''}
      <button type="submit">Применить</button></form>`:''}
    <div class="club-stack">${data.items.map(item=>entryCard(club,section,item,actor)).join('')||clubEmpty(entry?'Запись недоступна.':'В этом разделе пока нет записей.')}</div>
    ${entry?'':pagination(state.offset,20,data.items.length)}`;
}
export function entryForm(club,section,categories,works,item){
  const choices=section==='discussions'?{thread:posts.thread}:manage(club)?{post:posts.post,news:posts.news,announcement:posts.announcement,poll:posts.poll}:{post:posts.post,poll:posts.poll};
  return `<form class="club-form" data-club-form="entry" data-id="${item?.id||crypto.randomUUID()}" ${item?'data-edit="true"':''}>
    <h2>${item?'Редактировать запись':section==='discussions'?'Новое обсуждение':'Новая публикация'}</h2>
    ${item?'':`<div class="club-form-grid"><label>Тип<select name="type">${valueOptions(choices)}</select></label>
    <label>Заголовок<input name="title" maxlength="160" ${section==='discussions'?'required':''}></label>
    ${section==='feed'&&club.format==='fandom'?`<label>Вид материала<select name="fandom_kind"><option value="">Обычный пост</option>${valueOptions(fandomKinds)}</select></label>`:''}
    ${section==='discussions'?'<label>Категория<select name="category"><option value="">Без категории</option>'+
      valueOptions(Object.fromEntries(categories.map(category=>[category.id,category.name])))+'</select></label>':''}</div>`}
    <label>Текст<textarea name="body" rows="5" maxlength="16000">${esc(item?.body)}</textarea></label>
    ${item?'':`${mediaInput()}<details><summary>Ссылка и произведение</summary><label>Ссылка<input name="link" type="url" maxlength="2048"></label>
      <label>Опубликованное произведение<select name="work"><option value="">Без произведения</option>${workOptions(works)}</select></label>
      <label>Отрывок из этой версии<textarea name="excerpt" rows="3" maxlength="3000"></textarea></label></details>
      <fieldset data-club-poll-options hidden><legend>Опрос</legend><label>Варианты ответа (каждый с новой строки)<textarea name="options" rows="4"></textarea></label>
      <label><input type="checkbox" name="multiple"> Несколько вариантов</label><label><input type="checkbox" name="anonymous" checked> Анонимно</label>
      <label>Окончание<input type="datetime-local" name="ends"></label></fieldset>`}
    ${formActions(item?'Сохранить':'Опубликовать')}</form>`;
}
export function topicForm(){return `<form class="club-form" data-club-form="topic" data-id="${crypto.randomUUID()}"><h2>Категория обсуждений</h2>
  <label>Название<input name="title" required minlength="2" maxlength="100"></label>${formActions()}</form>`;}

export function repliesView(club,section,id,rows,actor,offset){
  const parentNames=new Map(rows.map(row=>[row.id,nameOf(row)]));
  return `<section class="club-replies" aria-label="Ответы">${rows.map(row=>`<article class="${row.parent_id?'club-reply-child':''}" id="reply-${esc(row.id)}">
    <div class="club-meta"><b>${esc(nameOf(row))}</b><time>${esc(date(row.created_at))}</time>${row.hidden?'<span class="club-badge">Скрыто</span>':''}</div>
    ${row.parent_id?`<small>Ответ ${esc(parentNames.get(row.parent_id)||'на сообщение')}</small>`:''}<p class="club-preserve">${esc(row.body)}</p>
    <div class="club-actions">${canWrite(club)&&!row.hidden?actionFor('reply-to','Ответить',row.id)+
      button('reply-like',`Нравится · ${row.likes}`,`${attr('id',row.id)} aria-pressed="${row.liked}"`):''}
      ${!row.hidden?actionFor('report','Пожаловаться',row.id,'reply'):''}
      ${canWrite(club)&&(row.author_id===actor||manage(club))&&!row.hidden?actionFor('edit-reply','Редактировать',row.id)+actionFor('reply-state','Скрыть',row.id,'hide_reply'):''}
      ${row.hidden&&manage(club)&&canWrite(club)?actionFor('reply-state','Восстановить',row.id,'restore_reply'):''}
      <a href="${clubURL(club.slug,section,id)}?reply=${esc(row.id)}" data-club-link class="club-link">Ссылка</a>
    </div></article>`).join('')||clubEmpty('Ответов пока нет.')}
    ${canWrite(club)?`<form data-club-form="reply" data-id="${crypto.randomUUID()}" data-entry="${esc(id)}"><label data-club-reply-label>Ваш ответ<textarea name="body" rows="2" maxlength="6000" required></textarea></label><button type="submit">Отправить</button></form>`:''}
    <div class="club-actions">${offset?button('reply-page','Предыдущие ответы',`data-offset="${Math.max(0,offset-40)}"`):''}
      ${rows.length>=40?button('reply-page','Следующие ответы',`data-offset="${offset+40}"`):''}</div>
  </section>`;
}
export function textEditForm(type,item,entry=''){
  return `<form data-club-form="${type}" data-id="${esc(item.id)}" data-entry="${esc(entry)}" class="club-form">
    <h2>Редактировать текст</h2><label>Текст<textarea name="body" rows="4" maxlength="6000" required>${esc(item.body)}</textarea></label>${formActions()}</form>`;
}

export function chatView(club,data,model,actor){
  const channels=data.channels;
  const channel=channels.find(item=>item.id===data.channel);
  if(!channel)return `<h2>Чат</h2>${admin(club)&&canWrite(club)?button('new-channel','Новый канал'):''}${clubEmpty('Доступных каналов пока нет.')}`;
  return `<div class="club-section-head"><h2>${club.format==='flood'?'Текстовые каналы':'Чат сообщества'}</h2><div class="club-actions">${button('channel-notices','Уведомления канала')}${admin(club)&&canWrite(club)?
    button('new-channel','Новый канал')+actionFor('edit-channel','Настроить канал',channel.id):''}</div></div>
    <div class="club-chat-layout ${club.format==='flood'?'flood-chat-layout':''}"><details class="club-sidebar" open><summary>Каналы</summary>
      <nav class="club-channel-list" aria-label="Каналы">${channels.map(item=>button('channel',(item.category?item.category+' / ':'')+item.title+
      (item.unread?` · ${item.unread}`:'')+(item.archived_at?' · архив':''),`${attr('id',item.id)} aria-pressed="${item.id===channel.id}"`)).join('')}</nav></details>
    <section class="club-chat-panel">
      <div class="club-section-head"><div><h3>${esc(channel.title)}</h3><p>${esc(channel.description)}</p></div>
        ${data.messages.length>=45?button('chat-earlier','Ранее',`${attr('id',data.messages[0].id)} ${attr('before',data.messages[0].created_at)}`):''}</div>
      <div data-club-messages class="message-stream club-message-stream" role="log" aria-label="Сообщения канала"></div>
      ${data.can_send?`<form data-club-form="message" data-id="${crypto.randomUUID()}" class="club-composer"><label data-club-chat-reply>
        Сообщение<textarea name="body" rows="2" maxlength="6000" placeholder="Сообщение в канал"></textarea></label>
        ${mediaInput()}<button type="submit" class="primary">Отправить сообщение</button></form>`:''}</section>
      ${data.people?`<details class="club-sidebar club-flood-people" open><summary>Участники</summary><ul>${data.people.map(person=>
        `<li>${esc(nameOf(person))}<small>${esc(roles[person.role])}${person.current_status?' · '+esc(person.current_status):''}</small></li>`).join('')}</ul></details>`:''}</div>`;
}
export function chatMessageHTML(row,club,actor,rows){
  const mine=actor===row.author_id,staff=manage(club);
  const preview=rows.find(item=>item.id===row.reply_to);
  return `${messageHTML({from:nameOf(row),time:date(row.created_at),text:row.body,mine:false})}
    ${row.literary_bot_id?'<span class="club-badge accent">Бот</span>':''}${preview?`<small>Ответ ${esc(nameOf(preview))}</small>`:''}
    ${row.pinned?'<span class="club-badge accent">Закреплено</span>':''}${row.hidden?'<span class="club-badge">Скрыто</span>':''}
    ${attachments(row.assets)}<div class="club-actions">
    ${canWrite(club)&&!row.hidden?actionFor('chat-reply','Ответить',row.id)+button('chat-like',`Нравится · ${row.likes}`,`${attr('id',row.id)} aria-pressed="${row.liked}"`):''}
    ${routeLink(club.slug,'chat','Ссылка',row.id,'club-link')}
    ${!row.hidden?actionFor('report','Пожаловаться',row.id,'message'):''}
    ${canWrite(club)&&(mine||staff)&&!row.hidden?actionFor('edit-message','Редактировать',row.id)+actionFor('chat-state',staff?'Скрыть':'Удалить',row.id,'hide'):''}
    ${staff&&canWrite(club)?actionFor('chat-state',row.pinned?'Открепить':'Закрепить',row.id,row.pinned?'unpin':'pin')+
      (row.hidden?actionFor('chat-state','Восстановить',row.id,'restore'):''):''}</div>`;
}
export function channelForm(channel){
  const field=kind=>Object.entries(roles).filter(([id])=>id!=='owner').map(([id,label])=>
    `<label><input type="checkbox" name="${kind}" value="${id}" ${!channel||channel[kind].includes(id)?'checked':''}> ${label}</label>`).join('');
  return `<form class="club-form" data-club-form="channel" data-id="${channel?.id||crypto.randomUUID()}" ${channel?'':'data-new="true"'}><h2>${channel?'Настроить канал':'Новый канал'}</h2>
    <label>Название<input name="title" required minlength="2" maxlength="100" value="${esc(channel?.title)}"></label>
    <label>Описание<textarea name="body" rows="2" maxlength="1000">${esc(channel?.description)}</textarea></label>
    <label>Категория<input name="category" maxlength="80" value="${esc(channel?.category)}"></label>
    <div class="club-form-grid"><label>Интервал отправки, секунд<input name="slow" type="number" min="0" max="3600" value="${channel?.slow_seconds||0}"></label>
      <label>Порядок<input name="position" type="number" min="0" value="${channel?.position??''}"></label></div>
    <fieldset><legend>Кто читает</legend>${field('read_roles')}</fieldset><fieldset><legend>Кто пишет</legend>${field('write_roles')}</fieldset>
    ${channel?`<label><input type="checkbox" name="archived" ${channel.archived_at?'checked':''}> Архивировать канал</label>`:''}${formActions()}</form>`;
}

export function booksView(club,rows,offset,works){
  return `<h2>Произведения</h2>${canWrite(club)?`<form data-club-form="suggest" data-id="${crypto.randomUUID()}" class="club-filters">
    <label>Предложить опубликованную книгу<select name="work" required><option value="">Выберите произведение</option>${workOptions(works)}</select></label>
    <button type="submit">Предложить</button></form>`:''}
    <div class="club-stack">${rows.map(book=>`<article class="club-entry"><div class="club-meta">${book.monthly?'<span class="club-badge accent">Книга месяца</span>':''}
    ${book.pinned?'<span class="club-badge">Рекомендуем</span>':''}
    ${book.status!=='approved'?`<span class="club-badge">${book.status==='pending'?'На рассмотрении':'Отклонено'}</span>`:''}
    ${book.collection?`<span class="club-badge">${esc(book.collection)}</span>`:''}</div><h3>${openWork(book.work_id,book.title)}</h3>
    <p>${esc(book.author)} · ${esc(book.summary)}</p>${admin(club)&&canWrite(club)?`<div class="club-actions">${book.status==='approved'?actionFor('curate-book','Настроить подборку',book.id):
      actionFor('book-state','Одобрить',book.id,'approve')+actionFor('book-state','Отклонить',book.id,'reject')}${actionFor('book-state','Убрать из библиотеки',book.id,'remove')}</div>`:''}</article>`).join('')||clubEmpty('В библиотеке пока нет книг.')}</div>
    ${pagination(offset,24,rows.length)}`;
}
export function curateForm(book){return `<form data-club-form="curate" data-id="${esc(book.id)}" class="club-form"><h2>Подборка</h2>
  <label>Название подборки<input name="collection" maxlength="100" value="${esc(book.collection)}"></label>
  <label><input type="checkbox" name="pinned" ${book.pinned?'checked':''}> Рекомендуемая книга</label>
  <label><input type="checkbox" name="monthly" ${book.monthly?'checked':''}> Произведение месяца</label>${formActions()}</form>`;}
export function eventsView(club,rows,offset){
  return `<div class="club-section-head"><h2>События</h2>${admin(club)&&canWrite(club)?button('new-event','Создать событие','','primary'):''}</div>
  <div class="club-stack">${rows.map(event=>`<article class="club-entry"><div class="club-meta"><span class="club-badge">${events[event.type]}</span>
    <span class="club-badge">${eventStates[event.status]}</span><time>${esc(date(event.starts_at))}</time></div><h3>${esc(event.title)}</h3>
    ${event.image_path?attachments([event.image_path]):''}<p class="club-preserve">${esc(event.description)}</p>
    ${event.rules?`<details><summary>Правила участия</summary><p class="club-preserve">${esc(event.rules)}</p></details>`:''}
    <small>Организатор ${esc(event.organizer||'Сообщество')} · ${event.participants} участников</small><div class="club-actions">
    ${canWrite(club)&&(event.status==='scheduled'||event.joined)?actionFor('event-state',event.joined?'Отменить запись':'Записаться',event.id,event.joined?'leave':'join'):''}
    ${admin(club)&&canWrite(club)?actionFor('edit-event','Редактировать',event.id)+(event.status==='scheduled'?actionFor('event-state','Завершить',event.id,'finish')+actionFor('event-state','Отменить событие',event.id,'cancel'):''):''}</div></article>`).join('')||clubEmpty('Событий пока нет.')}</div>
    ${pagination(offset,24,rows.length)}`;
}
export function eventForm(event){
  const local=value=>{
    if(!value)return '';
    const parsed=new Date(value);return new Date(parsed.getTime()-parsed.getTimezoneOffset()*60000).toISOString().slice(0,16);
  };
  return `<form data-club-form="event" data-id="${event?.id||crypto.randomUUID()}" class="club-form"><h2>${event?'Редактировать событие':'Новое событие'}</h2>
  <div class="club-form-grid"><label>Название<input name="title" maxlength="160" minlength="2" value="${esc(event?.title)}" required></label>
  <label>Тип<select name="type">${valueOptions(events,event?.type)}</select></label>
  <label>Дата и время<input type="datetime-local" name="starts_at" value="${esc(local(event?.starts_at))}" required></label>${mediaInput(true)}</div>
  <label>Описание<textarea name="description" rows="3" maxlength="5000">${esc(event?.description)}</textarea></label>
  <label>Правила<textarea name="rules" rows="3" maxlength="5000">${esc(event?.rules)}</textarea></label>${formActions()}</form>`;
}

export function projectsView(club,rows,offset,actor){
  return `<div class="club-section-head"><h2>Литературные проекты</h2>${admin(club)&&canWrite(club)?button('link-project','Связать проект Book Studio','','primary'):''}</div>
    <div class="club-stack">${rows.map(project=>`<article class="club-entry"><span class="club-badge">${projects[project.type]}</span>
      <h3>${esc(project.title)}</h3><p>${esc(project.description)}</p><small>Владелец ${esc(project.owner_name)}</small>
      <div class="club-actions">${project.can_open?`<a class="club-link" href="/#/create/collaboration/${esc(project.project_id)}">Открыть Book Studio</a>`:''}
        ${project.owner_id===actor&&canWrite(club)?actionFor('project-invite','Пригласить в рукопись',project.id):''}
        ${admin(club)&&canWrite(club)?actionFor('unlink-project','Убрать связь',project.id):''}</div></article>`).join('')||clubEmpty('Совместные рукописи пока не связаны с сообществом.')}</div>
    ${pagination(offset,24,rows.length)}`;
}
export function projectForm(own){return `<form data-club-form="project" data-id="${crypto.randomUUID()}" class="club-form"><h2>Связать совместную рукопись</h2>
  <label>Ваша рукопись<select name="project" required><option value="">Выберите проект</option>${valueOptions(Object.fromEntries(own.map(item=>[item.id,item.title])))}</select></label>
  <label>Тип<select name="type">${valueOptions(projects)}</select></label><label>Описание<textarea name="description" maxlength="2000" rows="3"></textarea></label>${formActions('Связать')}</form>`;}

export function inviteForm(project=''){
  return `<form data-club-form="${project?'project-invite':'invite'}" data-id="${esc(project)}" class="club-form"><h2>${project?'Приглашение в рукопись':'Приглашение в сообщество'}</h2>
    <label>Имя пользователя<input name="username" placeholder="@username" autocomplete="off" maxlength="80" required></label>
    ${project?`<label>Роль в рукописи<select name="role">${valueOptions({coauthor:'Соавтор',editor:'Редактор',proofreader:'Корректор',observer:'Наблюдатель'})}</select></label>`:''}
    ${formActions('Пригласить')}</form>`;
}

export function reportForm(kind,id){
  return `<form data-club-form="report" data-id="${crypto.randomUUID()}" data-target="${esc(id)}" data-kind="${esc(kind)}" class="club-form">
    <h2>Пожаловаться</h2><label>Причина<input name="reason" required maxlength="500"></label><label>Подробности<textarea name="details" maxlength="4000" rows="3"></textarea></label>
    ${formActions('Отправить жалобу')}</form>`;
}

export function rosterView(club,view,rows,state,actor){
  const managing=view!=='public';
  const active=view==='public'?'members':view;
  const filter=['members','requests','blocked'].includes(active);
  const targetControls=person=>{
    if(!managing||!canWrite(club)||person.user_id===actor||person.role==='owner')return '';
    if(active==='requests')return actionFor('member-action','Одобрить',person.user_id,'approve')+actionFor('member-action','Отклонить',person.user_id,'reject');
    if(active==='invites')return actionFor('member-action','Отозвать приглашение',person.user_id,'revoke_invite');
    if(active==='blocked')return actionFor('member-action','Разблокировать',person.user_id,'unblock');
    if(!admin(club)&&person.role!=='member'||club.my_role==='admin'&&person.role==='admin')return '';
    return (admin(club)?actionFor('role-editor','Роль',person.user_id)+actionFor('member-action','Исключить',person.user_id,'remove'):'')+
      actionFor('member-action',Date.parse(person.restricted_until)>Date.now()?'Снять ограничение':'Ограничить',person.user_id,Date.parse(person.restricted_until)>Date.now()?'unrestrict':'restrict')+
      actionFor('member-action','Заблокировать',person.user_id,'block')+(club.my_role==='owner'?actionFor('member-action','Передать владение',person.user_id,'transfer'):'');
  };
  return `<div class="club-section-head"><h2>${managing?'Управление сообществом':'Участники'}</h2><div class="club-actions">
    ${managing&&admin(club)&&canWrite(club)?button('invite','Пригласить')+button('settings','Настройки'):''}
    ${managing&&club.my_role==='owner'&&!club.archived_at?button('membership','Архивировать',`${attr('id',club.id)} data-kind="archive"`):''}</div></div>
    ${managing?`<nav class="club-tabs" aria-label="Управление">${Object.entries(memberTabs).filter(([id])=>admin(club)||!['invites','requests'].includes(id)).map(([id,label])=>
      button('manage-tab',label,`data-kind="${id}" aria-pressed="${active===id}"`)).join('')}</nav>`:''}
    ${filter?`<form data-club-form="roster-filter" class="club-filters"><label>Поиск участников<input type="search" name="query" value="${esc(state.query)}"></label>
      ${active==='members'?`<label>Роль<select name="role"><option value="">Все роли</option>${valueOptions(roles,state.role)}</select></label>`:''}<button type="submit">Найти</button></form>`:''}
    <div class="club-stack">${rows.map(person=>{
      if(active==='audit')return `<article class="club-entry"><b>${esc(person.actor_name||'Участник')}</b> · ${esc(auditLabel(person.action))}
        ${person.target_name?` · ${esc(person.target_name)}`:''}<p>${esc(person.reason)}</p><time>${esc(date(person.created_at))}</time></article>`;
      if(active==='reports')return `<article class="club-entry"><h3>${esc(person.reason)}</h3><span>${esc(person.reporter||'Читатель')} · ${esc(date(person.created_at))}</span><p>${esc(person.details)}</p>
        <small>${esc({open:'Открыта',resolved:'Рассмотрена',dismissed:'Отклонена'}[person.status]||person.status)} · ${esc(person.target_type)}</small>
        ${canWrite(club)&&person.status==='open'?'<div class="club-actions">'+actionFor('resolve-report','Рассмотрено',person.id,'resolved')+actionFor('resolve-report','Отклонить',person.id,'dismissed')+'</div>':''}</article>`;
      return `<article class="club-entry club-member"><div><b>${esc(nameOf(person))}</b><small>${person.username?'@'+esc(person.username):''} ${esc(roles[person.role]||'')}
        ${person.expires_at?` · до ${esc(date(person.expires_at))}`:''}
        ${Date.parse(person.restricted_until)>Date.now()?` · ограничение до ${esc(date(person.restricted_until))}`:''}</small></div>
        <div class="club-actions">${targetControls(person)}${active==='members'&&person.user_id!==actor?actionFor('report','Пожаловаться',person.user_id,'member'):''}</div></article>`;
    }).join('')||clubEmpty('Пока нет записей.')}</div>
    ${pagination(state.offset,active==='reports'?40:50,rows.length)}`;
}
function auditLabel(action){
  return {create:'создание сообщества',settings:'настройки',invite:'приглашение',join:'вступление',leave:'выход',approve:'одобрение заявки',
    role:'изменение роли',block:'блокировка',restrict:'временное ограничение',transfer:'передача владения',archive:'архивирование',
    unarchive:'восстановление из архива',revoke_invite:'отзыв приглашения',remove:'исключение',unblock:'разблокировка',channel:'настройка канала'}[action]||action;
}
export function roleForm(club,member){
  const choices=club.my_role==='owner'?{member:roles.member,moderator:roles.moderator,admin:roles.admin}:{member:roles.member,moderator:roles.moderator};
  return `<form data-club-form="role" data-id="${esc(member.user_id)}" class="club-form">
    <h2>Роль участника ${esc(nameOf(member))}</h2><label>Роль<select name="role">${valueOptions(choices,member.role)}</select></label>
    <label>Причина<input name="reason" maxlength="1000"></label>${formActions()}</form>`;
}
