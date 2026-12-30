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

function planCard(plan,enabled,hasAccess){
  return `<article class="card premium-plan"><h3>${esc(planNames[plan.id])}</h3>
    ${labels[plan.id]?`<p class="premium-plan-label">${labels[plan.id]}</p>`:''}
    <p class="premium-price">${esc(money(plan.amount))}</p>
    <p>${esc(duration[plan.months])} · ≈ ${esc(money(plan.monthly))} в месяц</p>
    ${plan.saving?`<p class="premium-plan-label">Экономия ${plan.saving}%</p>`:''}
    <button type="button" class="primary" data-premium-action="select" data-plan="${esc(plan.id)}"
      ${enabled&&plan.enabled?'':'disabled'+(!enabled?' aria-describedby="premium-availability"':'')}>${hasAccess?'Продлить Premium':'Подключить Premium'}</button>
    ${plan.enabled?'':'<p>Продажи тарифа приостановлены.</p>'}
    </article>`;
}

export function mountPremium(root,onChange){
  let closed=false,data,selected,operation,busy=false;
  const endpoint=globalThis.__FRAKTUM_CONFIG__?.VITE_COMMUNICATION_URL?.replace(/\/$/,'');
  const status=root.querySelector('[data-premium-status]');
  const content=root.querySelector('[data-premium-content]');
  const documents=globalThis.__FRAKTUM_CONFIG__?.legal?.documents;
  const canCheckout=()=>Boolean(endpoint&&data.provider==='prodamus'&&data.terms&&
    (data.checkout_mode==='test'||data.checkout_mode==='live'&&documents?.offer&&
      documents['subscription-terms']?.version===data.terms.version));
  function show(next){
    if(closed)return;
    data=next;
    const pending=data.pending_order;
    const enabled=canCheckout();
    const available=enabled&&!pending;
    const availability=!enabled?'Оплата временно недоступна.':pending?
      'У вас есть незавершённый платёж. '+(pending.resumable?'Откройте платёж, чтобы продолжить.':'Если статус не меняется, обратитесь в поддержку.'):'';
    content.innerHTML=`<section class="card premium-card"><h2>Подписка</h2>
      <dl><dt>Статус</dt><dd>${data.active?'Premium активен':'Premium неактивен'}</dd>
      <dt>Текущий тариф</dt><dd>${esc(planNames[data.current?.plan]||(data.current?'На месяц':'—'))}</dd>
      <dt>Действует до</dt><dd>${esc(displayDate(data.expires_at))}</dd></dl>
      <p>Разовая оплата. Без автопродления.</p>
      ${data.checkout_mode==='test'?'<p>Тестовая оплата не включает Premium на платформе.</p>':''}
      ${pending?.resumable&&enabled?`<button type="button" data-premium-action="resume" data-id="${esc(pending.id)}">Открыть незавершённый платёж</button>`:''}
      <p id="premium-availability" ${availability?'':'hidden'}>${availability}</p>
      </section>
      <div class="premium-plans">${comparePlans(data.plans).map(p=>planCard(p,available,data.active)).join('')}</div>
      <p>Все функции Фрактум Библиотеки остаются бесплатными. Premium позволяет пользоваться платформой без рекламы.</p>
      <div data-premium-confirm></div>
      <section class="card"><h2>История платежей</h2>
      ${data.payments.length?`<ul>${data.payments.map(p=>`<li>${esc(displayDate(p.created_at))} · ${esc(planNames[p.plan]||'На месяц')}
        · ${esc(paymentStatus[p.status])} · ${esc(money(p.amount))}${p.mode==='test'?' · тестовый':''}
        ${p.refunded?` · возвращено ${esc(money(p.refunded))}`:''}
        ${p.receipt_state==='canceled'?' · ошибка регистрации чека':''}</li>`).join('')}</ul>`:'<p>Платежей пока нет.</p>'}</section>`;
    status.textContent='';
  }
  function choose(plan){
    if(!plan?.enabled||!canCheckout()||data.pending_order)return;
    selected=plan;
    operation=crypto.randomUUID();
    const box=content.querySelector('[data-premium-confirm]');
    box.innerHTML=`<form class="card premium-confirm"><h3>Подтверждение покупки</h3>
      <p>${esc(money(plan.amount))} за ${esc(duration[plan.months])}. Без автопродления.</p>
      ${data.active?'<p>Новый период прибавится к уже оплаченному сроку.</p>':''}
      ${data.checkout_mode==='test'?'<p>Тестовая оплата. Доступ без рекламы не изменится.</p>':''}
      <p><a href="/offer" target="_blank" rel="noopener">Публичная оферта</a> ·
        <a href="/subscription-terms" target="_blank" rel="noopener">Условия подписки и возврата</a></p>
      <label><input type="checkbox" name="terms" required> Я принимаю условия оплаты и подписки.</label>
      <button type="submit" class="primary">Перейти к оплате</button>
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
    if(!button||!data||busy||button.disabled)return;
    button.disabled=true;
    try{
      const action=button.dataset.premiumAction;
      if(action==='select')choose(data.plans.find(p=>p.id===button.dataset.plan));
      if(action==='close')content.querySelector('[data-premium-confirm]').replaceChildren();
      if(action==='resume'&&canCheckout()){
        busy=true;
        await checkout({resume:true,order:button.dataset.id});
      }
    }catch(error){if(!closed)status.textContent=error.message;}finally{busy=false;button.disabled=false;}
  }
  async function submit(event){
    if(!event.target.matches('.premium-confirm'))return;
    event.preventDefault();
    if(busy||!selected||!canCheckout()||!new FormData(event.target).has('terms'))return;
    const button=event.submitter;
    if(button)button.disabled=true;
    busy=true;
    try{
      await checkout({plan:selected.id,version:selected.version,terms:data.terms.version,accepted:true,order:operation});
    }catch(error){if(!closed)status.textContent=error.message;}finally{busy=false;if(button)button.disabled=false;}
  }
  root.addEventListener('click',click);
  root.addEventListener('submit',submit);
  void load().then(show).catch(error=>{if(!closed)status.textContent=error.message;});
  let polling=false;
  const timer=setInterval(async ()=>{
    if(closed||busy||polling||!(data?.pending_order||data?.active))return;
    if(content.querySelector('.premium-confirm'))return;
    polling=true;
    try{
      const next=await load();
      if(!closed&&!busy&&!content.querySelector('.premium-confirm')&&JSON.stringify(data)!==JSON.stringify(next)){
        const changed=data.active!==next.active;
        show(next);
        if(!closed&&changed)onChange();
      }
    }catch{/* Existing status remains visible while offline. */}finally{polling=false;}
  },5000);
  return ()=>{closed=true;clearInterval(timer);root.removeEventListener('click',click);root.removeEventListener('submit',submit);};
}
