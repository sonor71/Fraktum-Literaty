import {mountAdminBilling} from './AdminBilling.js';
import {rpc,uploadAdBanner} from '../cloud.js';
import {esc} from '../ui.js';
import {displayDate,money,paymentStatus,planNames} from './Premium.js';

const placements={'left':'Слева','right':'Справа','home-recommendations':'Под «Для вас»','home-progress':'Под «Ваш прогресс»'};
const sections={home:'Главная',post:'Публикация',evaluate:'Оценить',evaluation:'Сессия оценки',read:'Читать',
  work:'Карточка произведения',reader:'Читатель',library:'Библиотека',notes:'Заметки',communities:'Сообщества',
  community:'Объединение',developers:'Разработчикам',messages:'Сообщения',profile:'Профиль',analytics:'Аналитика',
  admin:'Управление',assistance:'Поддержка',feedback:'Обратная связь',premium:'Premium'};
const api=(action,data={},operation=null)=>rpc('lit_monetization_admin',{p_action:action,p_data:data,p_operation:operation});
const whenLocal=value=>{
  if(!value)return '';
  const time=new Date(value);
  return new Date(time-time.getTimezoneOffset()*60000).toISOString().slice(0,16);
};
const checks=(name,labels,values)=>Object.entries(labels).map(([key,title])=>
  `<label><input type="checkbox" name="${name}" value="${key}" ${values.includes(key)?'checked':''}> ${esc(title)}</label>`).join('');

export function mountAdminMonetization(root){
  const uploads=new WeakMap();
  let packet,offset=0,tab='ads',closed=false,closeBilling;
  root.innerHTML=`<nav class="tabs" aria-label="Монетизация"><button type="button" data-money="ads">Реклама</button>
    <button type="button" data-money="subscriptions">Подписки</button><button type="button" data-money="billing">Оплата и тарифы</button></nav>
    <p role="status" data-money-status></p><div data-money-editor></div><div data-money-list></div>`;
  const status=root.querySelector('[data-money-status]');
  const container=root.querySelector('[data-money-list]');
  const editor=root.querySelector('[data-money-editor]');
  function campaignForm(campaign={}){
    editor.innerHTML=`<form class="card admin-form" data-money-form="save-campaign" data-id="${esc(campaign.id||'')}" data-operation="${crypto.randomUUID()}">
      <h3>${campaign.id?'Редактировать кампанию':'Новая кампания'}</h3>
      <label>Название<input name="title" value="${esc(campaign.title||'')}" required maxlength="120"></label>
      <label>Рекламодатель<input name="advertiser" value="${esc(campaign.advertiser||'')}" required maxlength="160"></label>
      <label>Дополнительная маркировка<input name="disclosure" value="${esc(campaign.disclosure||'')}" maxlength="160"></label>
      <label>Ссылка HTTPS<input name="destination" type="url" pattern="https://.+" value="${esc(campaign.destination||'')}" required></label>
      <label>Баннер<input name="banner" type="file" accept="image/jpeg,image/png,image/webp" ${campaign.id?'':'required'}></label>
      <label>Начало<input type="datetime-local" name="starts_at" value="${whenLocal(campaign.starts_at)}" required></label>
      <label>Окончание<input type="datetime-local" name="ends_at" value="${whenLocal(campaign.ends_at)}" required></label>
      <fieldset><legend>Рекламные места</legend>${checks('placements',placements,campaign.placements||[])}</fieldset>
      <fieldset><legend>Разделы</legend>${checks('sections',sections,campaign.sections||['home'])}</fieldset>
      <label><input name="enabled" type="checkbox" ${campaign.enabled?'checked':''}> Кампания включена</label>
      <button type="submit" class="primary">Сохранить кампанию</button><button type="button" data-money="cancel">Отмена</button></form>`;
  }
  function show(){
    for(const button of root.querySelectorAll('nav button'))button.setAttribute('aria-pressed',String(button.dataset.money===tab));
    closeBilling?.();
    closeBilling=null;
    if(tab==='billing'){
      container.replaceChildren();
      closeBilling=mountAdminBilling(container);
      return;
    }
    const {campaigns,active_count,mode,subscriptions,grants,payments,audit}=packet;
    container.innerHTML=tab==='ads'?`<button type="button" class="primary" data-money="new">Новая кампания</button>
      ${campaigns.map(c=>`<article class="card"><h3>${esc(c.title)}</h3><p>${esc(c.advertiser)} · ${c.enabled?'Включена':'Выключена'}</p>
        <p>${esc(displayDate(c.starts_at))} — ${esc(displayDate(c.ends_at))}</p><p>Показы ${esc(c.impressions)} · переходы ${esc(c.clicks)}</p>
        <button type="button" data-money="edit" data-id="${esc(c.id)}">Редактировать</button></article>`).join('') || '<p>Кампаний пока нет.</p>'}`:
      `<section class="card"><h3>Подписки</h3><p>Активных ${esc(active_count)}</p>
        <p>Режим оплаты ${esc({off:'выключен',test:'тестовый',live:'рабочий'}[mode])}</p>
        ${subscriptions.map(s=>`<p>${esc(s.user_id)} · до ${esc(displayDate(s.expires_at))}</p>`).join('')}
        <form class="admin-form" data-money-form="grant" data-operation="${crypto.randomUUID()}"><label>UUID пользователя<input name="user_id" required></label>
          <label>Выдать до<input type="datetime-local" name="expires_at" required></label><button type="submit">Выдать Premium</button></form>
        <h4>Ручные выдачи</h4>${grants.map(g=>`<div class="admin-item">${esc(g.user_id)} · до ${esc(displayDate(g.expires_at))}
          ${g.revoked_at?' · отозвана':`<button type="button" data-money="revoke" data-id="${esc(g.id)}">Отозвать</button>`}</div>`).join('')}
      </section><section class="card"><h3>Платежи</h3>${payments.map(p=>`<p>${esc(p.user_id)} · ${esc(paymentStatus[p.status])} · ${esc(money(p.amount))} · ${esc(planNames[p.plan]||'На месяц')}
         · ${esc(displayDate(p.created_at))}${p.mode==='test'?' · тестовый':''}${p.refunded?` · возвращено ${esc(money(p.refunded))}`:''}</p>`).join('')}</section>
      <section class="card"><h3>Журнал действий</h3>${audit.map(a=>`<p>${esc(displayDate(a.created_at))} · ${esc(a.actor_id)} · ${esc(a.action)}
        · ${esc(a.target_id)}</p>`).join('')}</section>`;
    const rows=[campaigns,subscriptions,grants,payments,audit];
    container.insertAdjacentHTML('beforeend',`<div class="admin-actions"><button type="button" data-money="prev" ${offset?'':'disabled'}>Назад</button>
      <button type="button" data-money="next" ${rows.some(items=>items.length===30)?'':'disabled'}>Далее</button></div>`);
  }
  async function load(){
    const result=await api('read',{offset});
    if(!closed){packet=result;show();}
  }
  async function click(event){
    const button=event.target.closest('[data-money]');
    if(!button||!packet)return;
    const {money,id}=button.dataset;
    button.disabled=true;
    try{
      if(['ads','subscriptions','billing'].includes(money)){tab=money;offset=0;editor.replaceChildren();await load();}
      if(money==='new'||money==='edit')campaignForm(packet.campaigns.find(c=>c.id===id));
      if(money==='cancel')editor.replaceChildren();
      if(money==='next'||money==='prev'){offset=Math.max(0,offset+(money==='next'?30:-30));editor.replaceChildren();await load();}
      if(money==='revoke'&&window.confirm('Отозвать ручную выдачу Premium?')){await api('revoke',{id},id);await load();}
    }catch(error){status.textContent=error.message;}finally{if(button.isConnected&& !['next','prev'].includes(money))button.disabled=false;}
  }
  async function submit(event){
    const form=event.target.closest('[data-money-form]');
    if(!form)return;
    event.preventDefault();
    const button=event.submitter;
    if(button)button.disabled=true;
    const fields=new FormData(form);
    const data=Object.fromEntries(fields);
    try{
      if(form.dataset.moneyForm==='save-campaign'){
        const destination=new URL(data.destination);
        if(destination.protocol!=='https:'||destination.username||destination.password)throw new Error('Укажите обычную ссылку HTTPS.');
        data.id=form.dataset.id||null;
        data.placements=fields.getAll('placements');data.sections=fields.getAll('sections');
        if(!data.placements.length||!data.sections.length)throw new Error('Выберите рекламные места и разделы.');
        data.starts_at=new Date(data.starts_at).toISOString();data.ends_at=new Date(data.ends_at).toISOString();
        if(data.starts_at>=data.ends_at)throw new Error('Окончание кампании должно быть позже начала.');
        const file=form.elements.banner.files[0];
        let uploaded=uploads.get(form);
        if(file&&uploaded?.file!==file){
          uploaded={file,path:await uploadAdBanner(file)};
          uploads.set(form,uploaded);
        }
        data.image_path=file?uploaded.path:packet.campaigns.find(c=>c.id===data.id)?.image_path;
        delete data.banner;
        data.destination=destination.href;data.enabled=fields.has('enabled');
      }else data.expires_at=new Date(data.expires_at).toISOString();
      await api(form.dataset.moneyForm,data,form.dataset.operation);
      if(!closed){editor.replaceChildren();await load();status.textContent='Изменения сохранены.';}
    }catch(error){if(!closed)status.textContent=error.message;}finally{if(button)button.disabled=false;}
  }
  root.addEventListener('click',click);root.addEventListener('submit',submit);
  void load().catch(error=>{if(!closed)status.textContent=error.message;});
  return ()=>{closed=true;closeBilling?.();root.removeEventListener('click',click);root.removeEventListener('submit',submit);};
}
