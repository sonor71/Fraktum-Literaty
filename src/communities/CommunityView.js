import {esc} from '../ui.js';

export const spaceFormats={flood:'Флуды',community:'Сообщества',fandom:'Фандомы'};
export const spaceOwnership={all:'Все',author:'Авторские',user:'Пользовательские',mine:'Мои'};
export const categories={club:'Литературные клубы',authors:'Авторские объединения',fans:'Фанатские сообщества',genres:'Жанровые сообщества',team:'Творческие команды',education:'Образовательные сообщества'};
export const accessTypes={public:'Открытое',request:'Закрытое',private:'Приватное'};
export const roles={owner:'Владелец',admin:'Администратор',moderator:'Модератор',member:'Участник'};
export const sectionNames={overview:'Главная',feed:'Лента',discussions:'Обсуждения',chat:'Чат',books:'Произведения',members:'Участники',events:'События',projects:'Проекты',voice:'Голосовые каналы',wiki:'Энциклопедия',bots:'Боты',info:'Информация',manage:'Управление'};
export const listingTabs={recommend:'Рекомендации',all:'Все сообщества',mine:'Мои сообщества',managed:'Управляемые мной',invites:'Приглашения',requests:'Заявки на вступление'};
export const memberTabs={members:'Участники',requests:'Заявки',invites:'Приглашения',blocked:'Блокировки',audit:'Журнал действий',reports:'Жалобы'};
export const ratings={general:'0+',teen:'12+',mature:'16+',adult_18:'18+'};
export const manage=club=>['owner','admin','moderator'].includes(club?.my_role);
export const admin=club=>['owner','admin'].includes(club?.my_role);
export const valueOptions=(values,selected='')=>Object.entries(values).map(([value,label])=>`<option value="${esc(value)}" ${value===selected?'selected':''}>${esc(label)}</option>`).join('');
export const button=(action,label,attrs='',classes='')=>`<button type="button" data-club-action="${esc(action)}" class="${classes}" ${attrs}>${esc(label)}</button>`;
export const date=value=>value?new Date(value).toLocaleString('ru-RU',{dateStyle:'medium',timeStyle:'short'}):'';
export const clubURL=(address,section='overview',entry='')=>`/community/${encodeURIComponent(address)}${section==='overview'?'':'/'+section}${entry?'/'+entry:''}`;
export const routeLink=(address,section,label,entry='',classes='')=>`<a href="${clubURL(address,section,entry)}" data-club-link class="${classes}">${esc(label)}</a>`;
export const fallbackAvatar=name=>esc(String(name||'К').trim().slice(0,2).toUpperCase());
export const assetImage=(path,alt='')=>path?`<img data-club-asset="${esc(path)}" alt="${esc(alt)}" loading="lazy">`:'';
const stateText=club=>club.archived_at?'В архиве':club.invited?'Есть приглашение':club.my_status==='blocked'?'Доступ ограничен':club.my_status==='pending'?'Заявка отправлена':roles[club.my_role]||'Гость';
export const badge=(name,kind='')=>`<span class="club-badge ${kind}">${esc(name)}</span>`;
const tags=club=>[...(club.genres||[]),...(club.topics||[]),...(club.tags||[])].slice(0,9).map(name=>badge(name)).join('');
export const pagination=(offset,size,count)=>offset||count>=size?`<div class="club-pager">${offset?button('page-prev','← Назад'):''}
  ${count>=size?button('page-next','Далее →'):''}</div>`:'';
export const clubEmpty=text=>`<p class="club-empty muted">${esc(text)}</p>`;

export function accessControls(club,compact=false){
  const at=`data-id="${esc(club.id)}"`;
  if(club.archived_at)return club.my_role==='owner'?button('membership','Восстановить из архива',at+' data-kind="unarchive"'):'';
  if(club.invited&&!club.my_role)return button('membership','Принять приглашение',at+' data-kind="accept"','primary')+button('membership','Отклонить',at+' data-kind="decline"');
  if(club.my_status==='pending')return button('membership','Отозвать заявку',at+' data-kind="withdraw"');
  if(club.my_status==='blocked')return '';
  if(club.my_role)return !compact&&club.my_role!=='owner'?button('membership','Выйти',at+' data-kind="leave"'):'';
  if(club.access!=='private')return button('membership',club.access==='request'?'Подать заявку':'Вступить',at+' data-kind="join"','primary');
  return '';
}

export function catalogue(state,clubs,{guest=false}={}){
  return `<header class="club-directory-head"><div><h1>Сообщества</h1><p>Литературные клубы, авторские объединения и творческие команды.</p></div>
    <div class="club-actions">${guest?'':'<a class="club-link" href="/#/developers" data-club-link>Портал разработчика</a>'}${state.format==='flood'?button('redeem-flood','Ввести приглашение'):''}
      ${button('new-club',state.format==='flood'?'Создать флуд':state.format==='fandom'?'Создать фандом':'Создать сообщество','','primary')}</div></header>
    <nav class="club-tabs club-format-tabs" aria-label="Форматы объединений">${Object.entries(spaceFormats).filter(([id])=>!guest||id!=='flood').map(([id,label])=>button('catalog-format',label,
      `data-kind="${id}" aria-pressed="${state.format===id}"`)).join('')}</nav>
    <nav class="club-tabs" aria-label="Каталог">${Object.entries(listingTabs).filter(([id])=>!guest||['recommend','all'].includes(id)).map(([id,label])=>button('catalog-tab',label,
      `data-kind="${id}" aria-pressed="${state.tab===id}"`)).join('')}</nav>
    <form data-club-form="catalog" class="club-filters"><label>Поиск<input type="search" name="query" value="${esc(state.query)}" placeholder="Название, жанр или тема"></label>
      <label>Категория<select name="category"><option value="">Все категории</option>${valueOptions(categories,state.category)}</select></label>
      ${guest?'':`<label>Авторство<select name="ownership">${valueOptions(spaceOwnership,state.ownership)}</select></label>`}
      ${guest?'':`<label>Порядок<select name="sort">${valueOptions({popular:'Популярные',new:'Новые',active:'Активные'},state.sort)}</select></label>`}
      <button type="submit">Найти</button></form>
    <div class="club-card-grid">${clubs.map(club=>`<article class="club-card">
      <div class="club-avatar">${assetImage(club.avatar_path,club.name)}<span aria-hidden="true">${fallbackAvatar(club.name)}</span></div>
      <div>${badge(categories[club.category]||categories.club,'accent')}<h2>${routeLink(club.slug,club.format==='flood'&&club.my_role?'chat':'overview',club.name)}</h2></div>
      <p>${esc(club.description)}</p><div class="club-meta">${badge(accessTypes[club.access])}${badge(`${club.members} участников`)}${badge(stateText(club))}${club.author_space?badge('Авторское объединение','accent'):''}</div>
      <div class="club-meta">${tags(club)}</div><div class="club-actions">${routeLink(club.slug,club.format==='flood'&&club.my_role?'chat':'overview','Открыть','','club-link')}${accessControls(club,true)}</div>
    </article>`).join('')||clubEmpty('Сообщества по этим условиям не найдены.')}</div>
    ${pagination(state.offset,24,clubs.length)}`;
}

export function visibility(club,section){
  if(['overview','info'].includes(section))return true;
  if(section==='manage')return manage(club);
  if(section==='members')return Boolean(club.my_role);
  if(section==='voice')return Boolean(club.my_role&&(club.format==='flood'||club.sections.includes(section)));
  if(section==='bots')return club.format!=='community'&&admin(club)&&club.sections.includes('chat');
  if(section==='wiki')return club.format==='fandom'&&club.wiki_available!==false&&(club.my_role||club.access==='public');
  if(!club.sections.includes(section))return false;
  return club.my_role||club.access==='public'&&['feed','discussions','books','events'].includes(section);
}

export function clubHeader(club,section){
  return `<a class="club-return" href="/#/communities" data-club-link>← Все сообщества</a>
    <header class="club-hero"><div class="club-banner">${assetImage(club.banner_path)}</div><div class="club-hero-body">
      <div class="club-avatar">${assetImage(club.avatar_path,club.name)}<span aria-hidden="true">${fallbackAvatar(club.name)}</span></div>
      <div><div class="club-meta">${badge(categories[club.category],'accent')}${badge(accessTypes[club.access])}${badge(ratings[club.age_rating])}${club.author_space?badge('Авторское объединение','accent'):''}</div>
        <h1>${esc(club.name)}</h1><p>${esc(club.description)}</p><div class="club-meta">${badge(`${club.members} участников`)}${badge(stateText(club))}${tags(club)}</div></div>
      <div class="club-actions">${accessControls(club)}
        ${club.my_role&&!club.archived_at?button('club-notices','Уведомления клуба'): ''}
        ${admin(club)&&!club.archived_at?button('invite','Пригласить')+(club.format==='flood'?button('flood-pass-list','Коды приглашений'):'')+button('settings','Настройки'):''}</div>
    </div></header>
    <nav class="club-tabs" aria-label="Разделы сообщества">${Object.entries(sectionNames).filter(([id])=>visibility(club,id)).map(([id,label])=>
      routeLink(club.slug,id,label,'',id===section?'active':'')).join('')}</nav>`;
}

const words=value=>esc((value||[]).join(', '));
export function clubSettingsForm(club=null,format='community',verified=false){
  format=club?.format||format;
  const label={flood:club?'Настройки флуда':'Новый флуд',community:club?'Настройки сообщества':'Новое сообщество',
    fandom:club?'Настройки фандома':'Новый фандом'}[format];
  const key=club?.id||crypto.randomUUID();
  return `<form data-club-form="settings" data-id="${key}" class="club-form"><h2>${label}</h2><input type="hidden" name="format" value="${format}">
    <div class="club-form-grid">
      <label>Название<input name="name" value="${esc(club?.name)}" minlength="2" maxlength="100" required></label>
      <label>Адрес<input name="slug" value="${esc(club?.slug)}" placeholder="lit-club" pattern="[a-z0-9][a-z0-9\\-]{1,47}[a-z0-9]" ${club&&club.my_role!=='owner'?'readonly':''} required></label>
      <label>Категория<select name="category">${valueOptions(categories,club?.category||'club')}</select></label>
      ${format==='flood'?'<p>Приватное пространство. Вступление по приглашению.</p><input type="hidden" name="access" value="private">':
        `<label>Доступ<select name="access" ${club&&club.my_role!=='owner'?'disabled':''}>${valueOptions(accessTypes,club?.access||'public')}</select></label>`}
      <label>Язык<input name="language" value="${esc(club?.language||'ru')}" required></label>
      <label>Возрастная маркировка<select name="age_rating">${valueOptions(ratings,club?.age_rating||'general')}</select></label>
      <label>Жанры через запятую<input name="genres" value="${words(club?.genres)}"></label>
      <label>Темы через запятую<input name="topics" value="${words(club?.topics)}"></label>
      <label>Теги через запятую<input name="tags" value="${words(club?.tags)}"></label>
      <label>Аватар<input type="file" name="avatar" accept="image/png,image/jpeg,image/webp,image/gif"></label>
      <label>Баннер<input type="file" name="banner" accept="image/png,image/jpeg,image/webp,image/gif"></label>
    </div>
    <label>Описание<textarea name="description" maxlength="2400" rows="3">${esc(club?.description)}</textarea></label>
    <label>Правила<textarea name="rules" maxlength="12000" rows="4">${esc(club?.rules)}</textarea></label>
    ${verified&&(!club||club.my_role==='owner')?`<label><input type="checkbox" name="author_space" ${club?.author_space?'checked':''}> Авторское объединение</label>`:''}
    ${format==='flood'?'<input type="hidden" name="section" value="chat">':
      `<fieldset><legend>Доступные разделы</legend>${Object.entries(sectionNames).filter(([id])=>['feed','discussions','chat','books','events','projects','voice'].includes(id)).map(([id,label])=>
        `<label><input type="checkbox" name="section" value="${id}" ${(club?club.sections.includes(id):id!=='voice'||format==='fandom')?'checked':''}> ${label}</label>`).join('')}</fieldset>`}
    <div data-club-preview hidden></div><div class="club-actions">${button('preview-settings','Предпросмотр')}
      <button type="submit" class="primary">${club?'Сохранить':{flood:'Создать флуд',community:'Создать сообщество',fandom:'Создать фандом'}[format]}</button>${button('close-editor','Отмена')}</div></form>`;
}

export function previewSettings(form,urls){
  const fields=new FormData(form);
  return `<article class="club-hero club-preview"><div class="club-banner">${urls.banner?`<img src="${esc(urls.banner)}" alt="">`:''}</div>
    <div class="club-hero-body"><div class="club-avatar">${urls.avatar?`<img src="${esc(urls.avatar)}" alt="">`:fallbackAvatar(fields.get('name'))}</div>
    <div><small>${esc(categories[fields.get('category')])} · ${esc(accessTypes[fields.get('access')]||'')}</small>
    <h2>${esc(fields.get('name')||'Название сообщества')}</h2><p>${esc(fields.get('description'))}</p></div></div></article>`;
}
