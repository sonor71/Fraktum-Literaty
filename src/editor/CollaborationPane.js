import {collaborationQuote,collaborationSelection,createCollaborationClient,mountRichText,runTextCommand,showCollaborationPeers,collaborationRecovery} from './RichText.js';
import {pageLabel} from './StudioStructure.js';
import {workImageAttributes} from './WorkAsset.js';
import {esc} from '../ui.js';

const roles={owner:'Владелец',coauthor:'Соавтор',editor:'Редактор',proofreader:'Корректор',observer:'Наблюдатель'};
const statuses={connecting:'Подключение',connected:'Подключено',syncing:'Синхронизация',saved:'Изменения сохранены',
  offline:'Работа без интернета',reconnecting:'Восстановление соединения',revoked:'Доступ отозван',
  'save-error':'Ошибка сохранения','storage-error':'Локальная запись недоступна',auth:'Требуется вход'};
const commands={bold:'Жирный',italic:'Курсив',underline:'Подчёркивание',insertUnorderedList:'Список',
  insertOrderedList:'Нумерация',insertTable:'Таблица',formatBlock:'Заголовок',undo:'Отменить',redo:'Повторить'};
const options=role=>Object.entries(roles).filter(([value])=>value!=='owner').map(([value,label])=>
  `<option value="${value}" ${role===value?'selected':''}>${label}</option>`).join('');
const colors=['#d0a058','#80cee2','#c795dc','#93d6a3','#f1a2af','#aeaaff','#dbd989','#f5b37a'];
const peerColor=actor=>colors[[...actor].reduce((sum,c)=>sum+c.charCodeAt(0),0)%colors.length];
const button=(action,label,attributes='')=>`<button type="button" data-collab-action="${action}" ${attributes}>${label}</button>`;

export function mountCollaborationPane(root,api){
  const project=root.dataset.room;
  let client,editor,layout,permission,activeBlock,self,people=[],activeImage,drag,threads=[],presenceMarkup='',threadRequest=0,historyBefore=null,mode='documentPages',index=0,disposed=false;
  const positions=new Map();
  let lastLocalCursor='',lastPeerCursors=null;
  const find=selector=>root.querySelector(selector);
  const error=message=>{const label=find('[data-collab-error]');if(label)label.textContent=message;};
  const status=value=>{
    const label=find('[data-collab-status]');
    if(label&&label.dataset.collabStatus!==value){label.textContent=statuses[value]||'';label.dataset.collabStatus=value;}
  };
  function showRecovery(code,text){
    error(code==='access'?'Доступ к рукописи отозван.':code==='read-only'?'Теперь доступно чтение. Неподтверждённые операции отклонены.':'Сервер отклонил неподтверждённые операции.');
    const box=find('[data-collab-recovery]');
    if(text&&box){
      box.hidden=false;box.querySelector('textarea').value=text;
    }
    if(code==='access'){
      const body=find('[data-collab-body]');
      if(body)body.hidden=true;
      layout=null;
      find('[data-collab-title]').textContent='Совместный проект';
      find('[data-collab-people]').replaceChildren();
    }
  }
  const mayEdit=()=>['owner','coauthor','editor'].includes(permission?.role)&&!permission?.paused;

  async function projectList(){
    const projects=await api.list();
    if(disposed)return;
    find('[data-collab-projects]').innerHTML=projects.length?projects.map(item=>
      `<li><b>${esc(item.title)}</b><span>${esc(roles[item.role]||'')}</span>
      ${item.status==='invited'?'<strong>Новое приглашение</strong>'+button('accept','Принять',`data-id="${esc(item.id)}"`)
        +button('decline','Отклонить',`data-id="${esc(item.id)}"`):
        button('open','Открыть',`data-id="${esc(item.id)}"`)}</li>`).join(''):'<li>Приглашений и совместных проектов пока нет.</li>';
  }

  async function members(){
    const participants=await api.members(project);
    if(disposed)return;
    find('[data-collab-members]').innerHTML=participants.length?participants.map(member=>
      `<li data-member="${esc(member.id)}"><span>${esc(member.name)} · ${member.status==='invited'?'Приглашён':member.paused?'Редактирование приостановлено':'Участник'}</span>
        <select data-collab-role aria-label="Роль ${esc(member.name)}">${options(member.role)}</select>
        ${member.status==='active'?button(member.paused?'resume':'pause',member.paused?'Разрешить редактирование':'Приостановить редактирование'):''}
        ${button('remove',member.status==='invited'?'Отозвать приглашение':'Исключить')}</li>`).join(''):'<li>Участники ещё не приглашены.</li>';
  }

  const locate=block=>positions.get(block)||null;
  const discussionAllowed=()=>permission&&permission.role!=='observer'&&!permission.paused;

  function updateThreadTargets(){
    if(!editor)return;
    for(const thread of threads){
      const label=find(`[data-thread-id="${CSS.escape(thread.id)}"] [data-thread-target]`);
      if(!label)continue;
      const current=collaborationQuote(editor,thread);
      label.textContent=!current?'Фрагмент удалён':current!==thread.quote?'Фрагмент изменён':'';
    }
  }
  function renderThreads(next=threads){
    threads=next;
    const area=find('[data-collab-threads]');
    if(!area)return;
    area.innerHTML=threads.map(thread=>{
      const canModerate=mayEdit()||thread.actor===api.actor;
      const stateLabels={open:'Открыто',resolved:'Закрыто',accepted:'Исправление принято',declined:'Исправление отклонено'};
      return `<article data-thread-id="${esc(thread.id)}"><h3>${esc(thread.actor_name)} · ${stateLabels[thread.status]}</h3>
        <blockquote>${esc(thread.quote)}</blockquote><small data-thread-target></small><p>${esc(thread.body)}</p>
        ${thread.replacement!==null?`<p>Исправление: ${esc(thread.replacement||'удалить выделение')}</p>`:''}
        ${thread.replies.map(reply=>`<p><b>${esc(reply.actor_name)}</b> · ${esc(reply.body)}</p>`).join('')}
        ${discussionAllowed()&&thread.status==='open'?`<form data-collab-reply><label>Ответ<input name="body" maxlength="4000" required></label><button type="submit">Ответить</button></form>`:''}
        ${thread.status==='open'&&canModerate&&discussionAllowed()?button('thread-close','Закрыть обсуждение'):''}
        ${thread.status==='resolved'&&canModerate&&discussionAllowed()?button('thread-reopen','Открыть обсуждение'):''}
        ${thread.replacement!==null&&thread.status==='open'&&mayEdit()?button('thread-accept','Принять исправление')+button('thread-decline','Отклонить исправление'):''}
      </article>`;
    }).join('');
    updateThreadTargets();
  }
  async function refreshThreads(block=activeBlock){
    if(!block||block!==activeBlock||!find('[data-collab-discussions]')?.open)return;
    const request=++threadRequest;
    try{
      const result=await client.request('threads',{block});
      if(request===threadRequest&&block===activeBlock)renderThreads(result.threads);
    }catch(err){if(request===threadRequest)error(err.message);}
  }

  function announceSelection(){
    if(!editor||!activeBlock)return;
    const selection=collaborationSelection(editor);
    if(!selection)return;
    const key=selection.anchor+'|'+selection.head;
    if(lastLocalCursor!==key){lastLocalCursor=key;client.cursor(activeBlock,selection);}
  }
  function decorate(){
    if(!editor)return;
    const peers=people.filter(peer=>peer.id!==self&&peer.block===activeBlock&&peer.cursor);
    const key=peers.map(peer=>peer.id+':'+peer.cursor.anchor+':'+peer.cursor.head).join('|');
    if(lastPeerCursors===key)return;
    lastPeerCursors=key;
    showCollaborationPeers(editor,peers.map(peer=>({...peer,color:peerColor(peer.actor)})));
  }
  function renderPresence(next){
    people=next;
    const list=find('[data-collab-people]');
    if(!list)return;
    const markup=people.map(peer=>{
      const position=locate(peer.block);
      const label=position?pageLabel(position.page,position.index):'В проекте';
      const name=esc(peer.name||'Участник');
      const avatar=`<i style="--peer-color:${peerColor(peer.actor)}" aria-hidden="true">${esc((peer.name||'У').slice(0,1))}</i>`;
      return peer.id!==self&&position?button('jump',`${avatar}<span>${name} · ${esc(label)}</span>`,`data-block="${esc(peer.block)}"`):
        `<span class="collab-person">${avatar}<span>${name} · ${esc(label)}</span></span>`;
    }).join('');
    if(markup!==presenceMarkup){presenceMarkup=markup;list.innerHTML=markup;}
    decorate();
  }
  function setRole(value){
    permission=value;
    const participant=find('[data-collab-permission]');
    if(participant)participant.textContent=(roles[value.role]||'')+(value.paused?' · редактирование приостановлено':'');
    if(editor)editor.setEditable(mayEdit()&&!locate(activeBlock)?.object.locked);
    const tools=find('[data-collab-tools]');
    if(tools)tools.hidden=!editor?.isEditable;
    const history=find('[data-collab-history]');
    if(history)history.hidden=!['owner','coauthor','editor'].includes(permission.role);
    const manager=find('[data-collab-manager]');
    if(manager)manager.hidden=permission.role!=='owner';
    const exporter=find('[data-collab-export]');
    if(exporter)exporter.hidden=permission.role!=='owner';
    const discuss=find('[data-collab-discuss]');
    if(discuss)discuss.hidden=!editor||!discussionAllowed();
    const disclosures=find('[data-collab-discussions]');
    if(disclosures)disclosures.hidden=!editor;
    if(threads.length)renderThreads();
    renderMedia();
  }

  function mountBlock(block,doc){
    editor?.destroy();editor=null;activeBlock=block;lastLocalCursor='';lastPeerCursors=null;threadRequest++;renderThreads([]);
    const frame=find('[data-collab-editor]');
    if(!frame)return;
    frame.replaceChildren();
    if(!block){find('[data-collab-tools]').hidden=true;find('[data-collab-discussions]').hidden=true;return;}
    const position=locate(block);
    if(!position)return;
    const noop=()=>{};
    editor=mountRichText(frame,position.object,{onChange:()=>{announceSelection();updateThreadTargets();},onSelection:announceSelection,onFocus:announceSelection,
      history:noop,save:noop,invalidPaste:()=>error('Изображения загружаются через медиатеку Book Studio.'),
      collaboration:{doc,editable:mayEdit(),capture:value=>client.capture(value)}});
    setRole(permission);decorate();void refreshThreads();
  }

  function selectSheet(block=null){
    const sheets=layout[mode];
    const page=sheets[index];
    const objects=page?.canvas.objects||[];
    const fields=objects.filter(object=>object.collaborationBlock);
    find('[data-collab-page]').innerHTML=sheets.map((item,i)=>
      `<option value="${i}" ${i===index?'selected':''}>${i+1}. ${esc(pageLabel(item,i))}</option>`).join('');
    find('[data-collab-mode]').value=mode;
    const selected=block||fields.find(object=>object.role==='body')?.collaborationBlock||fields[0]?.collaborationBlock||'';
    find('[data-collab-block]').innerHTML=fields.length?fields.map((object,i)=>
      `<option value="${esc(object.collaborationBlock)}" ${selected===object.collaborationBlock?'selected':''}>${object.role==='body'?'Основной текст':`Текстовый блок ${i+1}`}</option>`).join(''):'<option>На листе нет текста</option>';
    activeImage=null;renderMedia();
    client.open(selected||null);
  }


  function currentImages(){
    return layout?.[mode]?.[index]?.canvas.objects.filter(item=>item.collaborationImage&&(item.url||item.src))||[];
  }
  function geometryOf(item){
    return {x:Number(item.x)||0,y:Number(item.y)||0,w:Number(item.w)||100,h:Number(item.h)||100,z:Number(item.z)||1,
      rotation:Number(item.rotation)||0,opacity:item.opacity??1,stack:item.stack||'normal'};
  }
  function positionStyle(geometry){
    return `left:${geometry.x/7.6}%;top:${geometry.y/10.8}%;width:${geometry.w/7.6}%;height:${geometry.h/10.8}%;
      opacity:${geometry.opacity};transform:rotate(${geometry.rotation}deg);z-index:${geometry.z}`;
  }
  function renderMedia(){
    const area=find('[data-collab-media]');
    if(!area)return;
    const media=currentImages();
    if(!media.length){area.replaceChildren();return;}
    const active=media.find(item=>item.collaborationImage===activeImage);
    const values=active&&geometryOf(active);
    area.innerHTML=`<h2>Иллюстрации листа</h2><div class="collab-media-canvas" aria-label="Положение иллюстраций">${media.map((item,i)=>
      button('image',`<img ${workImageAttributes(item.url||item.src)} alt="${esc(item.alt||`Иллюстрация ${i+1}`)}" draggable="false">`,
        `data-object="${esc(item.collaborationImage)}" style="${positionStyle(geometryOf(item))}" aria-pressed="${active===item}"`)).join('')}</div>
      ${active&&mayEdit()&&!active.locked?`<form data-collab-geometry>
        ${[['x','X',0,750],['y','Y',0,1070],['w','Ширина',10,760],['h','Высота',10,1080],
          ['rotation','Поворот',-180,180],['opacity','Прозрачность',0,1],['z','Порядок',-10000,10000]].map(([key,label,min,max])=>
            `<label>${label}<input name="${key}" type="number" step="${key==='z'?'1':'any'}" min="${min}" max="${max}" value="${values[key]}" required></label>`).join('')}
        <label>Слой<select name="stack">${[['normal','Обычный'],['behind','За текстом'],['above','Поверх текста']].map(([name,label])=>
          `<option value="${name}" ${values.stack===name?'selected':''}>${label}</option>`).join('')}</select></label>
        <button type="submit">Сохранить положение</button></form>`:''}`;
    api.images(area);
  }
  function receiveGeometry(event){
    for(const field of ['documentPages','bookPages']){
      for(const page of layout?.[field]||[]){
        const image=page.canvas.objects.find(item=>item.collaborationImage===event.object);
        if(!image)continue;
        if(event.revision>image.collaborationGeometryRevision){
          Object.assign(image,event.geometry,{collaborationGeometryRevision:event.revision});
          if(field===mode&&page===layout[mode][index])renderMedia();
        }
        return;
      }
    }
  }
  async function moveImage(item,geometry){
    await client.request('geometry',{object:item.collaborationImage,geometry});
  }
  function roomContent(next,role,identity){
    const first=!layout;
    layout=next;self=identity;lastLocalCursor='';
    positions.clear();
    for(const field of ['documentPages','bookPages']){
      for(const [number,page] of layout[field].entries()){
        for(const object of page.canvas.objects){
          if(object.collaborationBlock)positions.set(object.collaborationBlock,{field,index:number,page,object});
        }
      }
    }
    find('[data-collab-title]').textContent=layout.title||'Совместный проект';
    find('[data-collab-body]').hidden=false;
    setRole(role);
    if(first){
      mode=layout.editorMode==='book'?'bookPages':'documentPages';
      selectSheet();
      if(role.role==='owner')void members().catch(err=>error(err.message));
    }
  }

  async function showHistory(append=false){
    const result=await client.request('history',{before:append?historyBefore:null});
    const host=find('[data-collab-history-list]');
    if(!append)host.replaceChildren();
    const visible=result.rows.slice(0,50);
    historyBefore=result.rows.length>50?Number(visible.at(-1).revision):null;
    host.insertAdjacentHTML('beforeend',visible.map(entry=>{
      const image=entry.block.startsWith('image:');
      const position=locate(entry.block);
      return `<li>№${Number(entry.revision)} · ${esc(entry.name||'Участник')} · ${image?'Иллюстрация':'Текст'}
        ${position?` · ${esc(pageLabel(position.page,position.index))}`:''} · ${esc(new Date(entry.created_at).toLocaleString('ru-RU'))}</li>`;
    }).join(''));
    if(!host.childElementCount)host.innerHTML='<li>Сохранённых изменений пока нет.</li>';
    find('[data-collab-action="history-more"]').hidden=!historyBefore;
  }

  async function click(event){
    const control=event.target.closest('[data-collab-action]');
    if(!control||control.disabled)return;
    const action=control.dataset.collabAction;
    if(action==='command'){
      if(!editor?.isEditable)return;
      const command=control.dataset.command;
      if(command==='undo'||command==='redo')editor.commands[command]();
      else if(command==='formatBlock')editor.chain().focus().toggleHeading({level:2}).run();
      else runTextCommand(editor,command);
      return;
    }
    control.disabled=true;
    try{
      error('');
      if(action==='image'){
        activeImage=control.dataset.object;
        renderMedia();
      }
      if(action.startsWith('thread-')){
        await client.request('discuss',{block:activeBlock,action:action.slice(7),thread:control.closest('[data-thread-id]').dataset.threadId});
        await refreshThreads();
      }
      if(action==='history-more'||action==='history-refresh')await showHistory(action==='history-more');
      if(action==='refresh')await projectList();
      if(action==='open')await api.open(control.dataset.id);
      if(action==='accept'||action==='decline'){
        await api.change(control.dataset.id,api.actor,action);
        await projectList();
      }
      if(action==='jump'){
        const target=locate(control.dataset.block);
        if(target){mode=target.field;index=target.index;selectSheet(control.dataset.block);}
      }
      if(['pause','resume','remove'].includes(action)){
        if(action==='remove'&&!window.confirm('Отозвать доступ этого участника?'))return;
        await api.change(project,control.closest('[data-member]').dataset.member,action);
        await members();
      }
    }catch(err){error(err.message);}
    finally{control.disabled=false;}
  }
  async function change(event){
    try{
      if(event.target.matches('[data-collab-mode]')){mode=event.target.value;index=0;selectSheet();}
      if(event.target.matches('[data-collab-page]')){index=Number(event.target.value);selectSheet();}
      if(event.target.matches('[data-collab-block]'))client.open(event.target.value);
      if(event.target.matches('[data-collab-role]')){
        await api.change(project,event.target.closest('[data-member]').dataset.member,'role',event.target.value);
        await members();
      }
    }catch(err){error(err.message);}
  }

  root.addEventListener('click',click);
  root.addEventListener('change',change);
  root.addEventListener('toggle',event=>{
    if(!event.target.open)return;
    if(event.target.matches('[data-collab-discussions]'))void refreshThreads();
    if(event.target.matches('[data-collab-history]'))void showHistory().catch(err=>error(err.message));
  },true);
  root.addEventListener('mousedown',event=>{if(event.target.closest('[data-collab-tools]'))event.preventDefault();});
  root.addEventListener('pointerdown',event=>{
    const handle=event.target.closest('[data-collab-action=image]');
    if(!handle||!mayEdit()||event.button!==0)return;
    const item=currentImages().find(entry=>entry.collaborationImage===handle.dataset.object);
    if(!item||item.locked)return;
    const area=handle.parentElement.getBoundingClientRect();
    drag={handle,item,area,startX:event.clientX,startY:event.clientY,values:geometryOf(item),pointer:event.pointerId};
    handle.setPointerCapture(event.pointerId);
  });
  root.addEventListener('pointermove',event=>{
    if(!drag||event.pointerId!==drag.pointer)return;
    const dx=event.clientX-drag.startX,dy=event.clientY-drag.startY;
    if(!drag.next&&Math.hypot(dx,dy)<4)return;
    const {values,area,handle}=drag;
    drag.next={...values,x:Math.max(0,Math.min(760-values.w,values.x+dx*760/area.width)),
      y:Math.max(0,Math.min(1080-values.h,values.y+dy*1080/area.height))};
    handle.style.cssText=positionStyle(drag.next);
  });
  root.addEventListener('pointercancel',()=>{drag=null;renderMedia();});
  root.addEventListener('pointerup',event=>{
    if(!drag||event.pointerId!==drag.pointer)return;
    const last=drag;drag=null;
    if(last.next){
      activeImage=last.item.collaborationImage;
      void moveImage(last.item,last.next).catch(err=>{error(err.message);renderMedia();});
    }
  });
  root.addEventListener('submit',async event=>{
    if(!event.target.matches('[data-collab-invite],[data-collab-geometry],[data-collab-export],[data-collab-discuss],[data-collab-reply]'))return;
    event.preventDefault();
    const form=event.target,action=form.querySelector('button');
    if(action.disabled)return;
    action.disabled=true;
    try{
      error('');
      const fields=new FormData(form);
      if(form.hasAttribute('data-collab-discuss')){
        if(!editor||editor.state.selection.empty)throw new Error('Выделите фрагмент в тексте.');
        const selection=collaborationSelection(editor);
        await client.request('discuss',{block:activeBlock,action:'new',...selection,body:String(fields.get('body')),
          replacement:fields.has('suggest')?String(fields.get('replacement')):null});
        form.reset();await refreshThreads();return;
      }
      if(form.hasAttribute('data-collab-reply')){
        await client.request('discuss',{block:activeBlock,action:'reply',thread:form.closest('[data-thread-id]').dataset.threadId,body:String(fields.get('body'))});
        await refreshThreads();return;
      }
      if(form.hasAttribute('data-collab-export')){
        const snapshot=await client.request('snapshot');
        await api.export(snapshot.work,String(fields.get('format')));
        find('[data-collab-export-result]').textContent=`Выгружена редакция №${snapshot.revision}.`;
        return;
      }
      if(form.hasAttribute('data-collab-geometry')){
        const item=currentImages().find(entry=>entry.collaborationImage===activeImage);
        if(item){
          const geometry=Object.fromEntries([...fields].map(([name,value])=>[name,name==='stack'?value:Number(value)]));
          await moveImage(item,geometry);
        }
        return;
      }
      const person=await api.search(fields.get('username'));
      if(!person)throw new Error('Пользователь с таким именем не найден.');
      await api.change(project,person.id,'invite',fields.get('role'));form.reset();
      await members();
    }catch(err){error(err.message);}
    finally{action.disabled=false;}
  });
  if(project==='inbox'){
    root.innerHTML=`<header class="collab-head"><h1>Совместные проекты</h1>${button('refresh','Обновить')}</header>
      <p data-collab-error role="alert"></p><ul class="collab-projects" data-collab-projects></ul>`;
    void projectList().catch(err=>error(err.message));
    const inboxPoll=setInterval(()=>void projectList().catch(err=>error(err.message)),10_000);
    return ()=>{disposed=true;clearInterval(inboxPoll);};
  }
  root.innerHTML=`<header class="collab-head"><h1 data-collab-title>Совместный проект</h1><span data-collab-permission></span>
    <span role="status" data-collab-status></span></header><div class="collab-people" aria-label="Участники в сети" data-collab-people></div>
    <p data-collab-error role="alert"></p><label data-collab-recovery hidden>Мои неподтверждённые фрагменты<textarea rows="4" readonly></textarea></label>
    <div data-collab-body hidden>
      <div class="collab-navigation">
        <label>Раскладка<select data-collab-mode><option value="documentPages">Документ</option><option value="bookPages">Книга</option></select></label>
        <label>Лист<select data-collab-page></select></label><label>Блок<select data-collab-block></select></label>
      </div>
      <div data-collab-tools class="collab-tools" hidden>${Object.entries(commands).map(([command,label])=>button('command',label,`data-command="${command}"`)).join('')}</div>
      <div class="collab-editor" data-collab-editor></div><div class="collab-media" data-collab-media></div>
      <form data-collab-export hidden><label>Формат подтверждённого снимка <select name="format">
        <option value="docx">DOCX</option><option value="epub">EPUB</option><option value="txt">TXT</option><option value="md">Markdown</option>
        <option value="fraktum">FRAKTUM</option></select></label><button type="submit">Экспортировать</button><output data-collab-export-result></output></form>
      <details data-collab-history hidden><summary>История изменений</summary>
        <ol data-collab-history-list></ol>${button('history-refresh','Обновить')}${button('history-more','Предыдущие записи','hidden')}
      </details>
      <details data-collab-discussions hidden><summary>Обсуждения рукописи</summary>
        <form data-collab-discuss hidden><label>Комментарий к выделению<textarea name="body" rows="2" maxlength="4000" required></textarea></label>
          <label><input type="checkbox" name="suggest"> Предложить исправление</label>
          <label>Предлагаемый текст<input name="replacement" maxlength="2000"></label>
          <button type="submit">Отправить</button></form>
        <div class="collab-threads" data-collab-threads></div>
      </details>
      <details data-collab-manager hidden><summary>Управление участниками</summary>
        <form data-collab-invite><label>Имя пользователя<input name="username" required autocomplete="off"></label>
          <label>Роль<select name="role">${options('coauthor')}</select></label><button type="submit">Пригласить</button></form>
        <ul class="collab-projects" data-collab-members></ul>
      </details>
    </div>`;
  client=createCollaborationClient({url:api.url,actor:api.actor,project,token:api.token,
    onRoom:roomContent,onBlock:mountBlock,onRole:setRole,onPresence:renderPresence,onStatus:status,onRevoked:showRecovery,onGeometry:receiveGeometry,onThreads:refreshThreads});
  const recovered=collaborationRecovery(api.actor,project);
  if(recovered){
    const box=find('[data-collab-recovery]');
    box.hidden=false;box.querySelector('textarea').value=recovered;
  }
  return ()=>{disposed=true;editor?.destroy();editor=null;client.close();};
}
