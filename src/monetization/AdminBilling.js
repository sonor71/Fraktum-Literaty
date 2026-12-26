import {rpc} from '../cloud.js';
import {esc} from '../ui.js';
import {displayDate,money,planNames} from './Premium.js';

const api=(action,data={},operation=null)=>rpc('lit_billing_admin',{p_action:action,p_data:data,p_operation:operation});
const amounts={gross:'Валовая выручка',refunded:'Сумма возвратов',net:'Выручка за вычетом возвратов',average:'Средний платёж',
  mrr:'MRR',arr:'ARR'};
const counts={active_count:'Активные Premium',recurring_count:'С автопродлением',nonrecurring_count:'Оплаченные без автопродления',
  new_subscribers:'Новые подписчики',expired:'Завершились',successful:'Успешные платежи',unsuccessful:'Отменённые и неуспешные платежи',
  refunds:'Возвраты',attention:'Заказы для ручной сверки',receipt_errors:'Ошибки регистрации чеков'};

export function mountAdminBilling(root){
  let closed=false;
  root.innerHTML=`<form class="card admin-form" data-billing="read">
    <label>Начало периода<input type="date" name="from"></label>
    <label>Конец периода включительно<input type="date" name="to"></label>
    <button type="submit">Применить период</button>
    </form><p role="status" data-billing-message></p><div data-billing-details></div>`;
  const message=root.querySelector('[data-billing-message]');
  const details=root.querySelector('[data-billing-details]');
  let filters={};
  async function load(){
    const report=await api('read',filters);
    if(closed)return;
    const healthy=report.worker_at&&Date.now()-new Date(report.worker_at)<120000&&report.mode===report.worker_mode;
    const metrics=(labels,format)=>Object.entries(labels).map(([field,label])=>
      `<dt>${esc(label)}</dt><dd>${esc(format(report[field]??0))}</dd>`).join('');
    details.innerHTML=`<section class="card"><h3>ЮKassa и Billing Worker</h3>
      <p>Режим ${esc({off:'выключен',test:'тестовый',live:'рабочий'}[report.mode]||'—')}</p>
      <p>${healthy?'Worker подключён':'Нет свежего отчёта Worker'} · ${esc(displayDate(report.worker_at))}</p>
      <p>Магазин ${healthy&&report.provider_ready?'проверен через API':'не подтверждён'}</p>
      <p>Автопродление ${report.recurring_ready&&healthy?'доступно':'недоступно'}</p>
      ${report.worker_error?`<p>Ошибка сверки ${esc(report.worker_error)}</p>`:''}</section>
      <section class="card"><h3>Подписки и платежи</h3><dl>${metrics(counts,String)}</dl></section>
      <section class="card"><h3>Фактические поступления за период</h3><dl>${metrics(Object.fromEntries(Object.entries(amounts).slice(0,4)),money)}</dl></section>
      <section class="card"><h3>Нормализованная регулярная выручка</h3><dl>${metrics({mrr:amounts.mrr,arr:amounts.arr},money)}</dl></section>
      <section class="card"><h3>Тарифы и цены</h3>
        ${report.plans.map(p=>{
          const sales=report.sales.find(s=>s.plan===p.id);
          return `<form class="admin-form" data-billing="price" data-plan="${esc(p.id)}" data-version="${esc(p.version)}">
            <h4>${esc(planNames[p.id])} · ${esc(p.months)} мес.</h4>
            <p>Продажи за период ${esc(sales?.orders??0)} · действующих подписок ${esc(sales?.subscribers??0)}</p>
            <label>Цена в копейках<input type="number" min="100" max="10000000" step="1" name="amount" value="${esc(p.amount)}" required></label>
            <label><input type="checkbox" name="enabled" ${p.enabled?'checked':''}> Продажи включены</label>
            <button type="submit">Сохранить тариф</button></form>`;
        }).join('')}
        <details><summary>История цен</summary><ul>${report.prices.map(p=>
          `<li>${esc(planNames[p.plan])} · v${esc(p.version)} · ${esc(money(p.amount))} · ${esc(displayDate(p.created_at))}</li>`).join('')}</ul></details>
      </section><section class="card"><h3>Условия оплаты</h3>
        <p>Публикуйте только согласованный текст. Новая версия сохраняется отдельно для подтверждения согласий.</p>
        <form class="admin-form" data-billing="terms">
          <label>Идентификатор новой версии<input name="version" maxlength="80" required></label>
          <label>Текст условий<textarea name="body" rows="12" maxlength="24000" required>${esc(report.terms?.body||'')}</textarea></label>
          <button type="submit">Опубликовать условия</button></form></section>`;
  }
  async function submit(event){
    const form=event.target.closest('[data-billing]');
    if(!form)return;
    event.preventDefault();
    const button=event.submitter;
    if(button)button.disabled=true;
    const values=Object.fromEntries(new FormData(form));
    try{
      if(form.dataset.billing==='read'){
        const end=values.to?new Date(values.to+'T00:00:00Z'):null;
        if(end)end.setUTCDate(end.getUTCDate()+1);
        filters={from:values.from?values.from+'T00:00:00Z':null,to:end?.toISOString()||null};
      }else if(form.dataset.billing==='price'){
        await api('price',{plan:form.dataset.plan,version:Number(form.dataset.version),amount:Number(values.amount),
          enabled:values.enabled==='on'},crypto.randomUUID());
      }else{
        if(!window.confirm('Опубликовать эту версию условий оплаты?'))return;
        await api('terms',values,crypto.randomUUID());
      }
      await load();
      if(!closed)message.textContent=form.dataset.billing==='read'?'':'Изменения сохранены.';
    }catch(error){if(!closed)message.textContent=error.message;}finally{if(button)button.disabled=false;}
  }
  root.addEventListener('submit',submit);
  void load().catch(error=>{if(!closed)message.textContent=error.message;});
  return ()=>{closed=true;root.removeEventListener('submit',submit);};
}
