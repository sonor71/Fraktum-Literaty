import {esc} from '../ui.js';
import {ensureSession,rpc} from '../cloud.js';

export const paymentStatus={pending:'Ожидает оплаты',paid:'Оплачен',cancelled:'Отменён'};
export const displayDate=value=>value?new Date(value).toLocaleString('ru-RU'):'—';

export function mountPremium(root,onChange){
  let closed=false;
  const endpoint=globalThis.__FRAKTUM_CONFIG__?.VITE_COMMUNICATION_URL;
  const status=root.querySelector('[data-premium-status]');
  const content=root.querySelector('[data-premium-content]');
  const load=(action='status',id=null)=>rpc('lit_premium',{p_action:action,p_id:id});
  function show(data){
    if(closed)return;
    const pending=data.payments.find(payment=>payment.mode==='test'&&payment.status==='pending');
    const checkout=data.checkout_mode==='test'?'start-test':data.checkout_mode==='live'&&endpoint?'checkout':'';
    content.innerHTML=`<section class="card premium-card"><h2>${esc(data.price)} ₽ в месяц</h2>
      <p>Единственное преимущество подписки — отсутствие рекламы.</p>
      <dl><dt>Статус</dt><dd>${data.active?'Premium активен':'Premium неактивен'}</dd>
      <dt>Действует до</dt><dd>${esc(displayDate(data.expires_at))}</dd>
      <dt>Автопродление</dt><dd>Не подключено</dd></dl>
      ${pending?`<p>Тестовая оплата • ${esc(data.price)} ₽ • деньги не списываются</p>
        <button type="button" class="primary" data-premium-action="confirm-test" data-id="${esc(pending.id)}">Подтвердить тестовую оплату</button>
        <button type="button" data-premium-action="cancel-test" data-id="${esc(pending.id)}">Отменить тестовую оплату</button>`:
        checkout?`<button type="button" class="primary" data-premium-action="${checkout}">${checkout==='start-test'?'Оформить в тестовом режиме':'Оформить Premium'}</button>`:
        '<p>Оплата подписки пока недоступна.</p>'}
      </section><section class="card"><h2>История платежей</h2>
      ${data.payments.length?`<ul>${data.payments.map(payment=>`<li>${esc(displayDate(payment.created_at))} · ${esc(paymentStatus[payment.status])}
      · ${esc(payment.amount/100)} ₽${payment.mode==='test'?' · тестовый':''}</li>`).join('')}</ul>`:'<p>Платежей пока нет.</p>'}</section>`;
    status.textContent='';
  }
  const operation=crypto.randomUUID();
  async function click(event){
    const button=event.target.closest('[data-premium-action]');
    if(!button)return;
    button.disabled=true;
    try{
      const action=button.dataset.premiumAction;
      if(action==='checkout'){
        const session=await ensureSession();
        const response=await fetch(endpoint+'/v1/billing/checkout',{method:'POST',
          headers:{authorization:'Bearer '+session.access_token,'content-type':'application/json'},
          body:JSON.stringify({order:operation})});
        if(!response.ok)throw new Error('Не удалось открыть страницу оплаты.');
        const url=new URL((await response.json()).url);
        if(url.protocol!=='https:')throw new Error('Не удалось открыть защищённую страницу оплаты.');
        if(!closed)location.assign(url.href);
      }else{
        show(await load(action,button.dataset.id||null));
        if(!closed&&action==='confirm-test')onChange();
      }
    }catch(error){if(!closed)status.textContent=error.message;}finally{button.disabled=false;}
  }
  root.addEventListener('click',click);
  void load().then(show).catch(error=>{if(!closed)status.textContent=error.message;});
  return ()=>{closed=true;root.removeEventListener('click',click);};
}
