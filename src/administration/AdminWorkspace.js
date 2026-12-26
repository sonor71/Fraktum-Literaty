import {mountAdminMonetization} from '../monetization/AdminMonetization.js';
import {esc} from '../ui.js';
import {action,date,field,listView,options,overview,sections,textLabel} from './AdminViews.js';

const contentSections=['works','posts','reviews','wiki'];
const clubSections=['communities','floods','fandoms'];
const punitive=['sanction.apply','sanction.revoke','staff.assign','staff.remove','role.create','content.state','community.state','flag.set','bot.state','appeal.state','author.revoke','announcement.withdraw'];
const details=(title,rows)=>`<section class="admin-card"><h3>${esc(title)}</h3>${rows.length?rows.join(''):'<p>Записей нет.</p>'}</section>`;
const text=(name,title,{required=false,max=1600,rows=3}={})=>`<label>${title}<textarea name="${name}" maxlength="${max}" rows="${rows}" ${required?'required':''}></textarea></label>`;
const select=(name,title,entries)=>`<label>${title}<select name="${name}" required>${options(entries)}</select></label>`;
const time=(name,title)=>`<label>${title}<input type="datetime-local" name="${name}"></label>`;
const idField=(name,title,required=false)=>`<label>${title}<input name="${name}" pattern="[a-fA-F0-9\\-]{36}" maxlength="36" ${required?'required':''}></label>`;
const danger='Сохранить административное решение?';

export function mountAdministration(root,api,actor){
  let closeMonetization=()=>{};
  let closed=false,revision=0,access,section,filters={},rows=[],detail,meta;
  const has=permission=>access?.permissions?.includes(permission);
  root.innerHTML=`<header class="admin-head"><div><h1>Управление FRAKTUM</h1><p data-admin-role></p></div>${action('reload','Обновить')}</header>
    <div class="admin-layout"><nav data-admin-nav aria-label="Разделы управления"></nav>
    <div class="admin-main"><p data-admin-status role="status">Проверяем полномочия…</p>
      <section data-admin-editor></section><section data-admin-detail></section><section data-admin-content></section></div></div>`;
  const q=selector=>root.querySelector(selector);
  const status=q('[data-admin-status]'),content=q('[data-admin-content]'),pane=q('[data-admin-detail]'),editor=q('[data-admin-editor]');
  function notice(message,error=false){
    if(closed)return;
    status.textContent=message;
    status.classList.toggle('admin-error',error);
  }
  function navigation(){
    q('[data-admin-role]').textContent=access.label||'';
    q('[data-admin-nav]').innerHTML=Object.entries(sections).filter(([,entry])=>has(entry[1])).map(([key,[label]])=>
      `<button type="button" data-admin-action="tab" data-id="${key}" aria-current="${section===key?'page':'false'}">${label}</button>`).join('');
  }
  async function load(){
    if(!section)return;
    const pending=++revision,current=section;
    closeMonetization();
    if(current==='monetization'){
      content.innerHTML='<h2>Монетизация</h2><section data-admin-monetization></section>';
      closeMonetization=mountAdminMonetization(content.querySelector('[data-admin-monetization]'));
      notice('');
      return;
    }
    notice('Загрузка…');
    try{
      const data=await api.read(current,{limit:26,...filters});
      if(closed||pending!==revision)return;
      rows=data.rows||[];
      const title=sections[current][0];
      const create=current==='staff'&&has('staff.write')?action('form','Назначить сотрудника',{command:'staff.assign'})+
        (access.role==='owner'?action('form','Создать роль',{command:'role.create'}):''):
        current==='announcements'?action('form','Новое объявление',{command:'announcement.save'}):'';
      content.innerHTML=`<div class="admin-section-head"><h2>${title}</h2><div class="admin-actions">${create}</div></div>`+
        (current==='overview'?overview(data,filters):current==='settings'?settings(rows):listView(current,rows,filters));
      notice('');
    }catch(error){if(!closed&&pending===revision)notice(error.message,true);}
  }
  function settings(data){
    return `<div class="admin-stack">${data.map(row=>`<article class="admin-card admin-section-head"><div><h3>${esc(textLabel(row.key))}</h3>
      <p>${row.enabled?'Включено':'Выключено'}</p></div>${action('form',row.enabled?'Выключить':'Включить',
      {command:'flag.set',key:row.key,next:row.enabled?'false':'true'})}</article>`).join('')}</div>`;
  }
  function box(title,inner,buttons=''){
    return `<article class="admin-card"><header class="admin-section-head"><h3>${esc(title)}</h3>${action('close-detail','Закрыть карточку')}</header>
      ${inner}<div class="admin-actions">${buttons}</div></article>`;
  }
  function detailView(row){
    const command=(name,title,extra)=>action('form',title,{command:name,id:row.id,...extra});
    const basic=`<dl>${field('ID',row.id)}${field('Статус',textLabel(row.status))}${field('Дата',date(row.created||row.created_at))}</dl>`;
    if(section==='users'){
      const sanctions=details('Решения по аккаунту',row.sanctions.map(item=>`<div class="admin-item"><b>${esc(textLabel(item.kind))}</b>
        <p>${esc(item.reason)}</p><small>${esc(item.revoked_at?'Снято':item.expires_at?(Date.parse(item.expires_at)<=Date.now()?'Истекло':'До '+date(item.expires_at)):'Бессрочно')} · ${esc(item.id)}</small>
        ${has('users.restrict')&&!item.revoked_at&&!['verification','bot_review'].includes(item.kind)?action('form','Отменить решение',{id:item.id,command:'sanction.revoke'}):''}</div>`));
      return box(row.label,`<dl>${field('UUID',row.id)}${field('Username',row.username)}${field('О себе',row.bio)}
        ${field('Регистрация',date(row.registered))}${field('Статус',row.author_verified?'Автор верифицирован':'Верификация отсутствует')}</dl>
        ${sanctions}${details('Публикации и произведения',[...row.works.map(x=>x.title),...row.posts.map(x=>x.body)].map(value=>`<p>${esc(value)}</p>`))}
        ${details('История жалоб',row.reports.map(item=>`<p>${esc(textLabel(item.status))} · ${esc(date(item.created_at))}</p>`))}
        ${details('Административная история',row.history.map(item=>`<p>${esc(item.action)} · ${esc(date(item.created_at))}</p>`))}`,
        row.id!==actor&&has('users.restrict')?command('sanction.apply','Вынести решение'):'');
    }
    if(section==='reports'){
      const assigned=row.assigned_to===actor;
      return box('Дело о нарушении',basic+
        `<dl>${field('Категория',textLabel(row.reason))}${field('Приоритет',textLabel(row.priority))}${field('Ответственный',row.assigned_to)}
        ${field('Целевой объект',`${textLabel(row.target_type)} · ${row.target_id}`)}
        ${assigned?field('Пояснение',row.details)+field('Оригинал',row.original_url)+field('Спорный материал',row.disputed_url)+field('Полномочия заявителя',row.standing):''}</dl>
        ${assigned?details('Внутренние заметки',row.notes.map(n=>`<p>${esc(n.body)}</p>`)):''}`,
        has('reports.review')&&!['resolved','dismissed','appealed'].includes(row.status)?
          (!assigned?command('report.assign','Назначить дело'):
            command('report.state','Принять решение')+command('report.note','Добавить заметку')+
            (has('reports.evidence')?command('report.evidence','Открыть доказательство'):'')+
            (row.target_type==='review'&&has('reports.identify')?command('report.identify','Установить автора рецензии'):'')):'');
    }
    if(section==='authors'){
      const active=['pending','reviewing','more_information'].includes(row.status);
      return box('Заявка на верификацию',basic+`<dl>${field('Пользователь',row.user_id)}${field('О себе',row.note)}
        ${field('Ссылки',row.links?.join('\n'))}${field('Последнее решение',row.review_note)}</dl>`,
        active?(row.assigned_to===actor?command('author.state','Рассмотреть'):command('author.assign','Взять в работу')):
          row.status==='approved'?command('author.revoke','Отозвать верификацию'):'');
    }
    if(section==='appeals'){
      return box('Апелляция',basic+`<dl>${field('Решение',row.sanction_id)}${field('Вид ограничения',textLabel(row.sanction_kind))}
        ${field('Исходная причина',row.original_reason)}${field('Пояснение',row.body)}${field('Итог',row.reason)}</dl>`,
        row.status==='pending'&&row.decided_by!==actor?command('appeal.state','Рассмотреть апелляцию'):'');
    }
    if(section==='support'){
      return box(`Обращение №${row.number} · ${row.subject}`,basic+details('Переписка',row.messages.map(m=>`<p><b>${m.staff?'Поддержка':'Заявитель'}</b> · ${esc(m.body)}</p>`)),
        row.assignee===actor?((row.status==='closed'?'':command('support.reply','Ответить'))+command('support.state',row.status==='closed'?'Открыть повторно':'Закрыть обращение',
          {next:row.status==='closed'?'open':'closed'})):row.status!=='closed'?command('support.claim','Взять обращение'):'');
    }
    if(section==='announcements')return box(row.title,basic+`<p>${esc(row.body)}</p>`,row.withdrawn_at?'':command('announcement.withdraw','Снять объявление'));
    if(section==='bots')return box(row.label,basic+`<p>${esc(row.description)}</p><dl>${field('Владелец',row.owner_id)}${field('Разрешения установок',row.scopes?.join(', '))}</dl>`,
      command('bot.state','Изменить решение каталога'));
    if(section==='staff')return box(row.label,basic+`<p>${esc(row.detail)}</p>`,
      has('staff.write')?command('staff.assign','Назначить роль')+command('staff.remove','Снять полномочия'):'');
    return box(row.label,basic+`<dl>${field('Тип',textLabel(row.kind))}${field('Описание',row.detail)}${field('Владелец',row.owner_id)}
      ${row.quantity==null?'':field('Участники',row.quantity)}</dl>`,
      contentSections.includes(section)&&has('content.moderate')?command('content.state','Изменить видимость',{kind:row.kind}):
        clubSections.includes(section)&&has('communities.moderate')?command('community.state','Настроить ограничения'):'');
  }

  async function open(id,scroll=true){
    const current=section,token=++revision;
    const row=current==='announcements'?rows.find(item=>item.id===id):await api.read(current,{id});
    if(closed||current!==section||token!==revision)return;
    if(!row)throw new Error('Запись недоступна');
    detail=row;
    pane.innerHTML=detailView(row);
    if(scroll)pane.scrollIntoView({block:'nearest'});
  }
  function exportRows(){
    const cell=value=>'"'+String(value??'').replace(/^[\s]*[=+@\-]/,"'$&").replaceAll('"','""')+'"';
    const keys=['id','actor_id','action','target_type','target_id','reason','created_at'];
    const csv=[keys.join(','),...rows.slice(0,25).map(row=>keys.map(key=>cell(row[key])).join(','))].join('\r\n');
    const url=URL.createObjectURL(new globalThis.Blob(['\ufeff',csv],{type:'text/csv;charset=utf-8'}));
    const a=document.createElement('a');a.href=url;a.download='fraktum-audit.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),2000);
  }
  async function openForm(values){
    const {command,id,kind,key,next}=values;
    const current=section;
    if(['staff.assign','role.create'].includes(command)&&!meta)meta=await api.read('staff',{meta:true});
    if(closed||section!==current)return;
    const fields={
      'staff.assign':(id?'':idField('id','UUID пользователя',true))+select('role','Роль',(meta?.roles||[]).map(r=>[r.key,r.label])),
      'role.create':`<label>Системный ключ<input name="role" pattern="[a-z][a-z0-9_]{2,39}" required></label>
        <label>Название<input name="label" minlength="2" maxlength="100" required></label>
        <label>Уровень<input type="number" name="level" min="1" max="800" value="250"></label>
        <fieldset><legend>Разрешения</legend>${(meta?.permissions||[]).filter(p=>!['staff.write','settings.write'].includes(p)).map(p=>
          `<label><input type="checkbox" name="permission" value="${esc(p)}"> ${esc(p)}</label>`).join('')}</fieldset>`,
      'sanction.apply':select('kind','Вид ограничения',['warning','publish','comment','communities','messenger','calls','bots',...(has('users.ban')?['account']:[])])+
        time('expires','Действует до (пусто — бессрочно)')+idField('report','UUID связанной жалобы'),
      'content.state':select('mode','Видимость',['hidden','restricted','changes','restore']),
      'community.state':select('mode','Действие',[
        ['limit_posts','Ограничить публикации'],['limit_join','Ограничить вступление'],'suspended','blocked','restore',['hidden','Скрыть карточку'],
        ['restore_card','Восстановить карточку'],['remove_badge','Снять авторский значок']]),
      'bot.state':select('mode','Статус',['approved','rejected','suspended','blocked','pending','private']),
      'report.assign':select('priority','Приоритет',['normal','low','high','urgent'])+(has('staff.write')?idField('assignee','UUID сотрудника (пусто — назначить себе)'):''),
      'report.state':select('status','Результат',['reviewing','waiting','resolved','dismissed']),
      'author.assign':has('staff.write')?idField('assignee','UUID сотрудника (пусто — назначить себе)'):'',
      'author.state':select('status','Результат',['more_information','approved','rejected']),
      'appeal.state':select('status','Результат',['upheld','reduced','cancelled','reopened'])+time('expires','Новый срок при смягчении'),
      'support.reply':text('body','Ответ',{required:true,max:6000}),
      'announcement.save':`<label>Заголовок<input name="title" minlength="3" maxlength="140" required></label>`+text('body','Текст',{required:true,max:2800})+
        select('kind','Вид',[['news','Новость'],['update','Обновление'],['maintenance','Работы'],['warning','Предупреждение'],['rules','Правила']])+
        select('audience','Аудитория',[['all','Все'],'author','reader'])+time('starts','Начало')+time('ends','Завершение')+
        '<label><input type="checkbox" name="pinned"> Закрепить</label>'
    };
    const reasonNeeded=!command.startsWith('support.');
    editor.innerHTML=`<form class="admin-card admin-form" data-admin-form="mutation" data-command="${esc(command)}" data-id="${esc(id)}"
       data-kind="${esc(kind)}" data-key="${esc(key)}" data-next="${esc(next)}" data-operation="${crypto.randomUUID()}">
       <h3>${esc(values.title||'Административное действие')}</h3>${fields[command]||''}${reasonNeeded?text('reason','Основание',{required:true}):''}
       <div class="admin-actions"><button type="submit" class="primary">Подтвердить</button>${action('close-form','Отмена')}</div></form>`;
    editor.querySelector('input,textarea,select,button')?.focus({preventScroll:true});
    editor.scrollIntoView({block:'nearest'});
  }

  async function click(event){
    const button=event.target.closest('[data-admin-action]');
    if(!button)return;
    const {adminAction:name,id}=button.dataset;
    button.disabled=true;
    try{
      if(name==='tab'){
        section=id;filters={};detail=null;pane.replaceChildren();editor.replaceChildren();navigation();await load();
      }else if(name==='open')await open(id);
      else if(name==='reload')await load();
      else if(name==='close-detail'){detail=null;pane.replaceChildren();editor.replaceChildren();}
      else if(name==='close-form')editor.replaceChildren();
      else if(name==='form')await openForm({...button.dataset,title:button.textContent});
      else if(name==='next'||name==='previous'){filters.offset=Math.max(0,(filters.offset||0)+(name==='next'?25:-25));await load();}
      else if(name==='export')exportRows();
    }catch(error){notice(error.message,true);}finally{button.disabled=false;}
  }
  async function submit(event){
    const form=event.target.closest('[data-admin-form]');
    if(!form)return;
    event.preventDefault();
    const fields=new FormData(form),data=Object.fromEntries(fields);
    if(form.dataset.adminForm==='filter'){filters={...data,offset:0};await load();return;}
    const {command,id,kind,key,next,operation}=form.dataset;
    if(punitive.includes(command)&&!window.confirm(danger))return;
    if(id)data.id=id;if(kind)data.kind=kind;if(key)data.key=key;
    if(command==='flag.set')data.enabled=next==='true';
    if(command==='support.state')data.status=next;
    if(command==='role.create'){data.permissions=fields.getAll('permission');delete data.permission;}
    if(command==='announcement.save')data.pinned=fields.has('pinned');
    for(const name of ['expires','starts','ends'])if(data[name])data[name]=new Date(data[name]).toISOString();
    const button=event.submitter;
    if(button)button.disabled=true;
    try{
      const current=section,selected=detail?.id;
      const result=await api.write(command,data,operation);
      if(closed||section!==current)return;
      if(['report.evidence','report.identify'].includes(command)){
        editor.innerHTML=`<article class="admin-card"><h3>Данные по делу</h3><p class="admin-pre">${esc(result.snapshot||result.reviewer_id||'Данные недоступны или срок хранения истёк.')}</p>
          ${action('close-form','Закрыть')}</article>`;
      }else{
        editor.replaceChildren();await load();if(selected)await open(selected,false);
        notice('Действие сохранено.');
      }
    }catch(error){notice(error.message,true);}finally{if(button)button.disabled=false;}
  }
  root.addEventListener('click',click);root.addEventListener('submit',submit);
  void (async()=>{
    try{
      access=await api.access();
      if(closed)return;
      section=Object.keys(sections).find(key=>has(sections[key][1]));
      if(!section){notice('Административные полномочия отсутствуют.');return;}
      navigation();await load();
    }catch(error){notice(error.message,true);}
  })();
  return ()=>{closed=true;revision++;closeMonetization();root.removeEventListener('click',click);root.removeEventListener('submit',submit);};
}
