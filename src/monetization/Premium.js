import {esc} from '../ui.js';
import {ensureSession,rpc} from '../cloud.js';

export const paymentStatus={pending:'Ожидает оплаты',paid:'Оплачен',cancelled:'Отменён или не удался'};
export const displayDate=value=>value?new Date(value).toLocaleString('ru-RU'):'—';
export const money=kopecks=>new Intl.NumberFormat('ru-RU',{style:'currency',currency:'RUB',minimumFractionDigits:0}).format(kopecks/100);
export const planNames={monthly:'На месяц',semiannual:'На полгода',annual:'На год',biennial:'На два года'};
const duration={1:'1 месяц',6:'6 месяцев',12:'12 месяцев',24:'24 месяца'};
const labels={annual:'Рекомендуем',biennial:'Максимальная экономия'};
const load=(action='status',data={})=>rpc('lit_subscription',{p_action:action,p_data:data});

export function comparePlans(plans){
  const monthly=plans.find(plan=>plan.months===1)?.amount;
  return plans.map(plan=>({...plan,monthly:Math.round(plan.amount/plan.months/100)*100,
    saving:monthly?Math.max(0,Math.round((1-plan.amount/(plan.months*monthly))*100)):0}));
}

function planCard(plan,enabled,hasAccess,canSwitch){
  return `<article class="card premium-plan"><h3>${esc(planNames[plan.id])}</h3>
    ${labels[plan.id]?`<p class="premium-plan-label">${labels[plan.id]}</p>`:''}
    <p class="premium-price">${esc(money(plan.amount))}</p>
    <p>${esc(duration[plan.months])} · ≈ ${esc(money(plan.monthly))} в месяц</p>
    ${plan.saving?`<p class="premium-plan-label">Экономия ${plan.saving}%</p>`:''}
    ${plan.enabled?`${enabled?`<button type="button" class="primary" data-premium-action="select" data-plan="${esc(plan.id)}">${hasAccess?'Продлить подписку':'Подключить'}</button>`:''}
      ${canSwitch?`<button type="button" data-premium-action="select-change" data-plan="${esc(plan.id)}">Изменить тариф</button>`:''}`:'<p>Продажи приостановлены</p>'}
    </article>`;
}

export function mountPremium(root,onChange){
  let closed=false,data,selected,changing=false,operation;
  const endpoint=globalThis.__FRAKTUM_CONFIG__?.VITE_COMMUNICATION_URL?.replace(/\/$/,'');
  const status=root.querySelector('[data-premium-status]');
  const content=root.querySelector('[data-premium-content]');
  const publicTerms=globalThis.__FRAKTUM_CONFIG__?.legal?.documents?.['subscription-terms'];
  const canCheckout=()=>Boolean(endpoint&&(data.checkout_mode==='test'||
    data.checkout_mode==='live'&&publicTerms?.version===data.terms?.version));
  function show(next){
    if(closed)return;
    data=next;
    const r=data.recurring;
    const live=data.checkout_mode==='live';
    const canSwitch=canCheckout()&&r.saved&&data.recurring_ready&&new Date(r.paid_until)>new Date();
    const pending=data.payments.find(p=>p.resumable&&p.mode===data.checkout_mode);
    content.innerHTML=`<section class="card premium-card"><h2>Подписка</h2>
      <dl><dt>Статус</dt><dd>${data.active?'Premium активен':'Premium неактивен'}</dd>
      <dt>Текущий тариф</dt><dd>${esc(planNames[data.current?.plan]||(data.current?'На месяц':'—'))}</dd>
      <dt>Дата подключения</dt><dd>${esc(displayDate(data.current?.since))}</dd>
      <dt>Действует до</dt><dd>${esc(displayDate(data.expires_at))}</dd>
      <dt>Автопродление</dt><dd>${r.enabled?'Включено':'Отключено'}</dd>
      <dt>Следующее списание</dt><dd>${r.next_at?`${esc(displayDate(r.next_at))} · ${esc(money(r.amount))} · ${esc(planNames[r.plan])}`:'—'}</dd></dl>
      ${r.enabled?'<button type="button" data-premium-action="disable">Отключить автопродление</button>':''}
      ${!r.enabled&&canSwitch?`<button type="button" data-premium-action="select-change" data-plan="${esc(r.plan)}">Включить автопродление</button>`:''}
      ${r.saved||data.payments.length?'<button type="button" data-premium-action="detach">Отвязать способ оплаты</button>':''}
      ${data.checkout_mode==='test'?'<p>Тестовый магазин. Оплата не включает Premium на платформе.</p>':''}
      ${pending&&canCheckout()?`<button type="button" data-premium-action="resume" data-id="${esc(pending.id)}">Открыть незавершённый платёж</button>`:''}
      ${canCheckout()?'':'<p>Оплата подписки пока недоступна.</p>'}
      </section>
      <div class="premium-plans">${comparePlans(data.plans).map(p=>planCard(p,canCheckout()&&!pending,data.active,canSwitch)).join('')}</div>
      <p>Все функции Фрактум Библиотеки остаются бесплатными. Premium позволяет пользоваться платформой без рекламы.</p>
      <div data-premium-confirm></div>
      ${data.terms?`<details class="card premium-terms"><summary>Условия оплаты и подписки</summary><p>${esc(data.terms.body)}</p></details>`:''}
      <section class="card"><h2>История платежей</h2>
      ${data.payments.length?`<ul>${data.payments.map(p=>`<li>${esc(displayDate(p.created_at))} · ${esc(planNames[p.plan]||'На месяц')}
        · ${esc(paymentStatus[p.status])} · ${esc(money(p.amount))}${p.mode==='test'?' · тестовый':''}
        ${p.refunded?` · возвращено ${esc(money(p.refunded))}`:''}
        ${live&&p.receipt_state==='canceled'?' · ошибка регистрации чека':''}</li>`).join('')}</ul>`:'<p>Платежей пока нет.</p>'}</section>`;
    status.textContent='';
  }
  function choose(plan,change){
    if(!plan?.enabled||!data.terms)return;
    selected=plan;
    changing=change;
    operation=crypto.randomUUID();
    const box=content.querySelector('[data-premium-confirm]');
    box.innerHTML=`<form class="card premium-confirm"><h3>${change?'Условия следующего продления':'Подтверждение покупки'}</h3>
      <p>${esc(money(plan.amount))} за ${esc(duration[plan.months])}.${change?' Уже оплаченный период сохраняется.':''}</p>
      ${change?`<p>Следующее списание ${esc(displayDate(data.recurring.paid_until))}.</p>`:''}
      <p>${change?'Условия автоматического продления меняются со следующего списания.':'Автопродление включается только с отдельного согласия.'}
        Отключить его можно в разделе Premium кнопкой «Отключить автопродление» или «Отвязать способ оплаты».</p>
      ${data.checkout_mode==='live'?'<p><a href="/offer" target="_blank" rel="noopener">Публичная оферта</a> · <a href="/subscription-terms" target="_blank" rel="noopener">Условия подписки и возврата</a></p>':''}
      <label><input type="checkbox" name="terms" required> Я принимаю условия оплаты и подписки.</label>
      ${data.recurring_ready?`<label><input type="checkbox" name="recurring" ${change?'required':''}>
        Я согласен на автоматическое списание ${esc(money(plan.amount))} каждые ${esc(duration[plan.months])}.</label>`:''}
      <button type="submit" class="primary">${change?'Подтвердить изменение':'Перейти к оплате'}</button>
      <button type="button" data-premium-action="close">Отмена</button></form>`;
    box.querySelector('input').focus();
    box.scrollIntoView({block:'nearest'});
  }
  async function checkout(params){
    const session=await ensureSession();
    const res=await fetch(endpoint+'/v1/billing/checkout',{method:'POST',
      headers:{authorization:'Bearer '+session.access_token,'content-type':'application/json'},body:JSON.stringify(params)});
    if(!res.ok){
      const message=res.status===409?'Проверьте незавершённый платёж или выберите актуальные условия.':'Не удалось открыть страницу оплаты. Проверьте историю платежей.';
      show(await load());
      throw new Error(message);
    }
    const result=await res.json();
    if(result.url){
      const url=new URL(result.url);
      if(url.protocol!=='https:')throw new Error('Не удалось открыть защищённую страницу оплаты.');
      if(!closed)location.assign(url.href);
    }else{
      show(await load());
      if(!closed)onChange();
    }
  }
  async function click(event){
    const button=event.target.closest('[data-premium-action]');
    if(!button||!data)return;
    button.disabled=true;
    try{
      const action=button.dataset.premiumAction;
      if(['select','select-change'].includes(action))choose(data.plans.find(p=>p.id===button.dataset.plan),action==='select-change');
      if(action==='close')content.querySelector('[data-premium-confirm]').replaceChildren();
      if(action==='resume')await checkout({resume:true,order:button.dataset.id});
      if(action==='disable'||action==='detach')show(await load(action));
    }catch(error){if(!closed)status.textContent=error.message;}finally{button.disabled=false;}
  }
  async function submit(event){
    if(!event.target.matches('.premium-confirm')||!selected)return;
    event.preventDefault();
    const button=event.submitter;
    if(button)button.disabled=true;
    const payload={plan:selected.id,version:selected.version,terms:data.terms.version,recurring:new FormData(event.target).has('recurring')};
    try{
      if(changing)show(await load('change',payload));
      else await checkout({...payload,order:operation});
    }catch(error){if(!closed)status.textContent=error.message;}finally{if(button)button.disabled=false;}
  }
  root.addEventListener('click',click);
  root.addEventListener('submit',submit);
  void load().then(show).catch(error=>{if(!closed)status.textContent=error.message;});
  let polling=false;
  const timer=setInterval(async ()=>{
    if(closed||polling||!data?.payments.some(p=>p.status==='pending'&&p.resumable))return;
    if(content.querySelector('.premium-confirm'))return;
    polling=true;
    try{
      const next=await load();
      if(JSON.stringify(data)!==JSON.stringify(next)){
        const changed=data.active!==next.active;
        show(next);
        if(!closed&&changed)onChange();
      }
    }catch{/* Existing status remains visible while offline. */}finally{polling=false;}
  },5000);
  return ()=>{closed=true;clearInterval(timer);root.removeEventListener('click',click);root.removeEventListener('submit',submit);};
}
