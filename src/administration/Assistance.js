import {esc} from '../ui.js';
import {date,options,textLabel} from './AdminViews.js';

const categories=[['technical','Техническая проблема'],['account','Аккаунт'],['authorship','Авторство'],['work','Произведение'],
  ['community','Сообщество'],['bot','Бот'],['complaint','Жалоба'],['suggestion','Предложение'],['other','Другое'],
  ['data_copy','Копия моих данных'],['account_deletion','Запрос удаления аккаунта']];
const button=(action,label,id='')=>`<button type="button" data-assistance-action="${action}" data-id="${esc(id)}">${label}</button>`;
const form=(name,body,id='')=>`<form class="admin-card admin-form" data-assistance-form="${name}" data-id="${esc(id)}" data-operation="${crypto.randomUUID()}">
  ${body}<div class="admin-actions"><button type="submit" class="primary">Отправить</button>${button('cancel','Отмена')}</div></form>`;
const bodyField=title=>`<label>${title}<textarea name="body" minlength="3" maxlength="6000" rows="4" required></textarea></label>`;
const list=(items,render)=>items.length?items.map(render).join(''):'<p>Записей пока нет.</p>';

export function mountAssistance(root,api){
  let closed=false,model,selected;
  root.innerHTML=`<header class="admin-head"><div><h1>Поддержка и решения</h1><p>Обращения, верификация и апелляции по вашему аккаунту.</p></div>
    ${button('new-ticket','Новое обращение')}</header>
    <p data-assistance-status role="status">Загрузка…</p><div data-assistance-editor></div><div data-assistance-list></div>`;
  const q=selector=>root.querySelector(selector);
  const editor=q('[data-assistance-editor]');
  const notice=(message,error=false)=>{if(!closed){const target=q('[data-assistance-status]');target.textContent=message;target.classList.toggle('admin-error',error);}};
  async function load(){
    model=await api.account('summary');
    if(closed)return;
    const appeals=new Map(model.appeals.map(row=>[row.sanction_id,row]));
    const active=model.verification.find(row=>['pending','reviewing','more_information'].includes(row.status));
    q('[data-assistance-list]').innerHTML=`<div class="admin-stack">
    <section class="admin-card"><h2>Поддержка</h2>${list(model.support,row=>`<article class="admin-item"><b>№${row.number} · ${esc(row.subject)}</b>
      <span>${esc(textLabel(row.status))}</span> ${button('thread','Открыть обращение',row.id)}</article>`)}</section>
    <section class="admin-card"><h2>Верификация автора</h2>
      ${!active||active.status==='more_information'?button('verification',active?'Дополнить заявку':'Подать заявку'):''}
      ${list(model.verification,row=>`<article class="admin-item"><b>${esc(textLabel(row.status))}</b><p>${esc(row.review_note||'')}</p>
        <small>${esc(date(row.created_at))}</small> ${row.id===active?.id?button('withdraw-verification','Отозвать заявку',row.id):''}</article>`)}</section>
    <section class="admin-card"><h2>Решения и апелляции</h2>${list(model.sanctions,row=>{
      const appeal=appeals.get(row.id);
      return `<article class="admin-item"><b>${esc(textLabel(row.kind))}</b><p>${esc(row.reason)}</p><small>${esc(row.id)} · ${esc(date(row.created_at))}
        · ${esc(row.revoked_at?'Снято':row.expires_at?'До '+date(row.expires_at):'Бессрочно')}</small>
        ${appeal?`<p>Апелляция · ${esc(textLabel(appeal.status))} ${esc(appeal.reason||'')}</p>`:!row.revoked_at?button('appeal','Подать апелляцию',row.id):''}</article>`;
    })}</section><section class="admin-card"><h2>Мои жалобы</h2>${list(model.reports,row=>`<p>${esc(textLabel(row.reason))} · ${esc(textLabel(row.status))} · ${esc(date(row.created_at))}</p>`)}</section></div>`;
    notice('');
  }
  async function thread(id){
    const messages=await api.account('support.thread',{id});
    if(closed)return;
    const ticket=model.support.find(row=>row.id===id);
    selected=id;
    editor.innerHTML=`<section class="admin-card"><h2>№${ticket.number} · ${esc(ticket.subject)}</h2>
      ${messages.map(m=>`<article class="admin-item"><b>${m.staff?'Поддержка':'Вы'}</b><small>${esc(date(m.created_at))}</small><p>${esc(m.body)}</p></article>`).join('')}
      ${ticket.status==='closed'?button('cancel','Закрыть карточку'):form('support.reply',bodyField('Сообщение'),id)}</section>`;
    editor.scrollIntoView({block:'nearest'});
  }
  async function click(event){
    const control=event.target.closest('[data-assistance-action]');
    if(!control)return;
    const {assistanceAction:name,id}=control.dataset;
    control.disabled=true;
    try{
      if(name==='cancel'){editor.replaceChildren();selected=null;}
      if(name==='new-ticket')editor.innerHTML=form('support.open',`<h2>Новое обращение</h2><label>Категория<select name="category">${options(categories)}</select></label>
        <label>Тема<input name="title" minlength="3" maxlength="140" required></label>${bodyField('Описать вопрос')}
        <fieldset data-privacy-confirm hidden><legend>Запрос обработки данных</legend><p>Для удаления сотрудник проверит личность и последствия для совместных проектов. Отправка запроса сама по себе не удаляет данные.</p>
        <label><input type="checkbox" name="confirmed"> Подтверждаю отправку запроса</label></fieldset>`);
      if(name==='thread')await thread(id);
      if(name==='appeal')editor.innerHTML=form('appeal.open','<h2>Апелляция</h2>'+bodyField('Объясните, почему решение следует пересмотреть'),id);
      if(name==='verification')editor.innerHTML=form('author.submit','<h2>Заявка на верификацию</h2>'+bodyField('О творческой деятельности')+
        '<label>Ссылки на публикации, по одной в строке<textarea name="links" rows="3"></textarea></label><p>Для рассмотрения достаточно описания работ и ссылок.</p>');
      if(name==='withdraw-verification'&&window.confirm('Отозвать заявку?')){
        await api.account('author.withdraw',{id},crypto.randomUUID());await load();notice('Заявка отозвана.');
      }
      if(['new-ticket','appeal','verification'].includes(name)){editor.scrollIntoView({block:'nearest'});editor.querySelector('input,textarea,select')?.focus();}
    }catch(error){notice(error.message,true);}finally{control.disabled=false;}
  }
  function change(event){
    if(event.target.name!=='category')return;
    const prompt=event.target.form?.querySelector('[data-privacy-confirm]');
    if(prompt)prompt.hidden=!['data_copy','account_deletion'].includes(event.target.value);
  }
  async function submit(event){
    const form=event.target.closest('[data-assistance-form]');
    if(!form)return;
    event.preventDefault();
    const values=new FormData(form),data=Object.fromEntries(values);
    const {assistanceForm:name,id,operation}=form.dataset;
    if(id)data.id=id;
    if(name==='author.submit')data.links=(data.links||'').split('\n').map(value=>value.trim()).filter(Boolean);
    if(name==='support.open'){
      data.confirmed=values.has('confirmed');
      if(['data_copy','account_deletion'].includes(data.category)&&!data.confirmed){notice('Подтвердите отправку запроса.',true);return;}
    }
    const submitter=event.submitter;
    if(submitter)submitter.disabled=true;
    try{
      await api.account(name,data,operation);
      editor.replaceChildren();await load();if(name==='support.reply'&&selected)await thread(selected);
      notice('Отправлено.');
    }catch(error){notice(error.message,true);}finally{if(submitter)submitter.disabled=false;}
  }
  root.addEventListener('click',click);root.addEventListener('submit',submit);root.addEventListener('change',change);
  void load().catch(error=>notice(error.message,true));
  return ()=>{closed=true;root.removeEventListener('click',click);root.removeEventListener('submit',submit);root.removeEventListener('change',change);};
}
