import {esc} from '../ui.js';

const scopes={read:'Чтение сообщений и событий',write:'Отправка и правка своих сообщений',interaction:'Slash-команды',moderate:'Скрытие сообщений'};
const control=(action,title,id='')=>`<button type="button" data-bot-action="${action}" data-id="${esc(id)}">${title}</button>`;
const form=(name,body,id='')=>`<form class="club-form" data-bot-form="${name}" data-id="${esc(id)}">${body}</form>`;
const submit=label=>`<button type="submit" class="primary">${label}</button>`;
const keys=bytes=>[...bytes].map(value=>value.toString(16).padStart(2,'0')).join('');

export function mountBotPortal(root,api,club=null){
  let closed=false,apps=[],board,catalogue=[],draftToken,offset=0;
  const status=document.createElement('p'),output=document.createElement('div'),editor=document.createElement('div');
  status.setAttribute('role','status');
  root.replaceChildren(status,editor,output);
  const scopeList=values=>values.map(value=>scopes[value]).filter(Boolean).join(', ');
  const notify=message=>{if(!closed)status.textContent=message;};
  let revision=0;

  async function refresh(){
    const current=++revision;
    notify('Загрузка…');
    try{
      if(club){
        [board,catalogue]=await Promise.all([api.bot('installed',{club:club.id}),api.bot('catalog',{offset})]);
        if(closed||current!==revision)return;
        output.innerHTML=`<h2>Боты объединения</h2><div class="club-stack">${board.bots.map(bot=>
          `<article class="club-entry"><h3>${esc(bot.name)}</h3><p>${esc(scopeList(bot.scopes))}</p><div class="club-actions">
          ${control('configure','Доступ',bot.id)}${control('uninstall','Отключить',bot.id)}</div></article>`).join('')||
          '<p>Подключённых ботов пока нет.</p>'}</div><h2>Каталог ботов</h2><div class="club-stack">
          ${catalogue.map(bot=>`<article class="club-entry"><h3>${esc(bot.name)}</h3><small>${esc(bot.developer)}</small>
          <p>${esc(bot.description)}</p>${board.bots.some(item=>item.id===bot.id)?'Подключён':control('configure','Выбрать доступ',bot.id)}</article>`).join('')||
          '<p>В каталоге пока нет ботов.</p>'}</div><div class="club-actions">
          ${offset?control('previous','Назад'):''}${catalogue.length===50?control('next','Далее'):''}</div>`;
      }else{
        apps=await api.bot('mine');
        if(closed||current!==revision)return;
        output.innerHTML=`<h1>Портал разработчика</h1><p><a href="/#/communities" data-club-link>К сообществам</a></p>
          ${control('app','Создать приложение')}<div class="club-stack">${apps.map(app=>`<article class="club-entry">
          <h2>${esc(app.name)}</h2><p>${esc(app.description)}</p><div class="club-actions">${control('app','Настроить',app.id)}
          ${!app.bot?control('create_bot','Создать бота',app.id):control('issue',app.token_active?'Перевыпустить токен':'Выпустить токен',app.id)+
            (app.token_active?control('revoke','Отозвать токен',app.id):'')+control('commands','Добавить команду',app.id)}</div>
          ${app.bot?`<p>Идентификатор бота <code>${esc(app.bot)}</code></p>
          <h3>Команды</h3>${app.commands.map(row=>`<div class="club-actions"><code>/${esc(row.name)}</code><span>${esc(row.description)}</span>
            <button type="button" data-bot-action="remove_command" data-id="${esc(app.id)}" data-name="${esc(row.name)}">Удалить</button></div>`).join('')||'<p>Команды ещё не зарегистрированы.</p>'}
          <h3>Подключения</h3>${app.installations.map(row=>`<div class="club-actions"><span>${esc(row.name)} · ${esc(scopeList(row.scopes))}</span>
            <button type="button" data-bot-action="detach" data-id="${esc(app.id)}" data-club="${esc(row.club)}">Отключить</button></div>`).join('')||'<p>У бота пока нет подключений.</p>'}`:''}</article>`).join('')}</div>`;
      }
      notify('');
    }catch(error){notify(error.message);}
  }

  function show(markup){
    editor.innerHTML=markup;
    editor.querySelector('input,textarea,button')?.focus();
  }
  async function click(event){
    const button=event.target.closest('[data-bot-action]');
    if(!button)return;
    const {botAction:action,id}=button.dataset;
    button.disabled=true;
    try{
      if(action==='previous'||action==='next'){offset=Math.max(0,offset+(action==='next'?50:-50));await refresh();}
      if(action==='app'){
        const app=apps.find(item=>item.id===id);
        show(form('save',`<h2>${app?'Настройки приложения':'Новое приложение'}</h2>
          <label>Название<input name="name" value="${esc(app?.name)}" minlength="2" maxlength="80" required></label>
          <label>Описание<textarea name="description" rows="3" maxlength="1800">${esc(app?.description)}</textarea></label>
          ${app?.bot?`<label><input type="checkbox" name="listed" ${app.listed?'checked':''}> Показать в каталоге</label>`:''}
          ${submit('Сохранить')}${control('close','Отмена')}`,id||crypto.randomUUID()));
      }
      if(action==='commands'){
        show(form('command',`<h2>Slash-команда</h2><label>Имя<input name="name" pattern="[a-z][a-z0-9_\\-]{1,31}" required></label>
          <label>Описание<input name="description" maxlength="100" required></label>${submit('Сохранить')}${control('close','Отмена')}`,id));
      }
      if(action==='configure'){
        const installed=board.bots.find(item=>item.id===id);
        show(form('install',`<h2>Доступ бота</h2><fieldset><legend>Разрешения</legend>
          ${Object.entries(scopes).map(([key,title])=>`<label><input type="checkbox" name="scope" value="${key}" ${installed?.scopes.includes(key)?'checked':''}> ${title}</label>`).join('')}</fieldset>
          <fieldset><legend>Доступные каналы</legend>${board.channels.map(row=>`<label><input type="checkbox" name="channel" value="${row.id}"
            ${installed?.channels.includes(row.id)?'checked':''}> ${esc(row.title)}</label>`).join('')||'<p>В объединении нет доступных для ботов каналов.</p>'}</fieldset>
          ${board.channels.length?submit('Подтвердить доступ'):''}${control('close','Отмена')}`,id));
      }
      if(action==='close'){draftToken=null;editor.replaceChildren();}
      if(action==='create_bot'){await api.bot(action,{app:id});await refresh();}
      if(action==='issue'){
        if(apps.find(app=>app.id===id)?.token_active&&!window.confirm('Перевыпустить токен и отозвать действующий?'))return;
        if(draftToken?.id!==id)draftToken={id,secret:'frk_bot_'+keys(crypto.getRandomValues(new Uint8Array(32)))};
        const token=draftToken.secret;
        const hash=keys(new Uint8Array(await crypto.subtle.digest('SHA-256',new globalThis.TextEncoder().encode(token))));
        await api.bot('token',{app:id,hash});
        draftToken=null;
        if(closed)return;
        show(`<label>Скопируйте токен сейчас. Он показан один раз.<input readonly autocomplete="off"></label>${control('close','Готово')}`);
        const input=editor.querySelector('input');input.value=token;input.select();
        await refresh();
      }
      if(['revoke','detach','uninstall','remove_command'].includes(action)&&window.confirm('Подтвердить действие?')){
        await api.bot(action,{app:id,bot:id,club:club?.id||button.dataset.club,name:button.dataset.name});
        editor.replaceChildren();await refresh();
      }
    }catch(error){notify(error.message);}
    finally{button.disabled=false;}
  }
  async function save(event){
    const target=event.target.closest('[data-bot-form]');
    if(!target)return;
    event.preventDefault();
    const button=event.submitter;
    if(button)button.disabled=true;
    const {botForm:action,id}=target.dataset;
    const values=new FormData(target);
    try{
      if(action==='install'){
        await api.bot(action,{bot:id,club:club.id,scopes:values.getAll('scope'),channels:values.getAll('channel')});
      }else{
        await api.bot(action,{app:id,name:values.get('name'),description:values.get('description'),listed:values.has('listed')});
      }
      editor.replaceChildren();await refresh();
    }catch(error){notify(error.message);}
    finally{if(button)button.disabled=false;}
  }
  root.addEventListener('click',click);root.addEventListener('submit',save);
  void refresh();
  return ()=>{closed=true;draftToken=null;root.removeEventListener('click',click);root.removeEventListener('submit',save);};
}
