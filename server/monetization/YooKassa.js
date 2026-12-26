import {URLSearchParams} from 'node:url';

const base='https://api.yookassa.ru/v3';
export const uuid=/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const statuses=new Set(['pending','waiting_for_capture','succeeded','canceled']);
const receipts=new Set(['pending','succeeded','canceled']);

export class BillingError extends Error {
  constructor(code,status){
    super(code);
    this.code=code;
    this.status=status;
  }
}

function verified(condition){
  if(!condition)throw new BillingError('provider_mismatch',422);
}

export function asKopecks(amount){
  verified(amount?.currency==='RUB'&&typeof amount.value==='string'&&/^\d{1,8}\.\d{2}$/.test(amount.value));
  return Number(amount.value.replace('.',''));
}

export function confirmationUrl(value){
  const url=URL.canParse(value)?new URL(value):null;
  const host=url?.hostname;
  verified(url?.protocol==='https:'&&!url.port&&!url.username&&!url.password&&
    ['yookassa.ru','yoomoney.ru'].some(domain=>host===domain||host.endsWith('.'+domain)));
  return url.href;
}

export function checkPayment(payment,order,mode){
  verified(uuid.test(payment?.id)&&(!order.reference||order.reference===payment.id)&&
    payment.test===(mode==='test')&&payment.metadata?.order===order.id&&payment.metadata?.plan===order.plan&&
    payment.metadata?.version===String(order.price_version)&&asKopecks(payment.amount)===order.amount&&
    statuses.has(payment.status)&&(payment.status!=='succeeded'||payment.paid===true));
  return payment;
}

export function yooKassaClient({shop,secret,returnUrl,fetcher=fetch}){
  if(!/^\d+$/.test(shop||'')||!secret)throw new Error('Invalid YooKassa shop configuration');
  const returnTo=new URL(returnUrl);
  if(returnTo.protocol!=='https:'||returnTo.username||returnTo.password)throw new Error('Invalid YooKassa return URL');
  const authorization='Basic '+Buffer.from(shop+':'+secret).toString('base64');
  async function request(path,data,key){
    const headers={authorization,accept:'application/json'};
    if(data){headers['content-type']='application/json';headers['Idempotence-Key']=key;}
    const response=await fetcher(base+path,{headers,method:data?'POST':'GET',body:data?JSON.stringify(data):undefined,
      redirect:'error',signal:AbortSignal.timeout(7000)});
    // An uncertain POST outcome stays pending with its original idempotence key.
    if(!response.ok)throw new BillingError('provider_http_'+response.status,502);
    return response.json();
  }
  return {
    async checkShop(mode){
      const config=await request('/me');
      verified(String(config.account_id)===shop&&config.test===(mode==='test')&&config.status==='enabled');
    },
    create(order){
      const amount={value:Math.floor(order.amount/100)+'.'+String(order.amount%100).padStart(2,'0'),currency:'RUB'};
      const data={amount,capture:true,description:'Подписка Фрактум Библиотека Premium — '+order.months+
        ({1:' месяц',6:' месяцев',12:' месяцев',24:' месяца'})[order.months],
      metadata:{order:order.id,plan:order.plan,version:String(order.price_version)}};
      if(order.renewal)data.payment_method_id=order.method;
      else {
        data.confirmation={type:'redirect',return_url:returnTo.href};
        if(order.save_method)data.save_payment_method=true;
      }
      return request('/payments',data,order.id);
    },
    payment:id=>request('/payments/'+encodeURIComponent(id)),
    method:id=>request('/payment_methods/'+encodeURIComponent(id)),
    refund:id=>request('/refunds/'+encodeURIComponent(id)),
    refunds:(id,cursor)=>{
      const params=new URLSearchParams({payment_id:id,limit:'100'});
      if(cursor)params.set('cursor',cursor);
      return request('/refunds?'+params);
    }
  };
}

export function yooKassaBilling({pool,client,mode,recurring,legalVersion}){
  const rpc=async(name,args)=>(await pool.query(
    'select lit_private.yk_'+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') result',args)).rows[0].result;
  const order=id=>rpc('order',[id,mode]);
  const runtime=(ready,error)=>rpc('release_runtime',[mode,ready,ready&&recurring,error,legalVersion??null]);
  let shopVerifiedUntil=0;
  async function checkShop(){
    if(shopVerifiedUntil>Date.now())return;
    await client.checkShop(mode);
    shopVerifiedUntil=Date.now()+60000;
  }
  const receipt=value=>receipts.has(value)?value:null;
  async function sync(payment,local){
    checkPayment(payment,local,mode);
    const method=local.save_method&&payment.status==='succeeded'&&payment.payment_method?.saved===true
      && typeof payment.payment_method.id==='string'?payment.payment_method.id:null;
    await rpc('sync',[local.id,mode,payment.id,payment.status,local.amount,local.plan,local.price_version,method,receipt(payment.receipt_registration)]);
    return payment;
  }
  async function refund(item,local){
    verified(uuid.test(item?.id)&&item.payment_id===local.reference);
    if(item.status!=='succeeded')return;
    await rpc('refund',[local.id,mode,item.id,item.payment_id,asKopecks(item.amount),receipt(item.receipt_registration)]);
  }
  async function reconcileRefunds(payment,local){
    if(!payment.refunded_amount||asKopecks(payment.refunded_amount)===0)return;
    const verifiedOrder={...local,reference:payment.id};
    let cursor;
    do{
      const data=await client.refunds(payment.id,cursor);
      for(const item of data.items)await refund(item,verifiedOrder);
      const next=typeof data.next_cursor==='string'?data.next_cursor:null;
      if(next&&next===cursor)throw new BillingError('provider_cursor',502);
      cursor=next;
    }while(cursor);
  }
  async function reconcile(id,{dispatch=false,refunds=false}={}){
    const local=await order(id);
    if(!local)return null;
    if(local.reference){
      const payment=await sync(await client.payment(local.reference),local);
      if(refunds&&payment.status==='succeeded')await reconcileRefunds(payment,local);
      return payment;
    }
    if(!dispatch)return null;
    let method=null;
    if(local.renewal){
      method=await rpc('method',[id,mode]);
      if(method){
        let saved;
        try{saved=await client.method(method);}
        catch(error){if(error.code!=='provider_http_404')throw error;}
        if(saved)verified(saved.id===method);
        if(!saved||saved.status==='inactive'){
          await rpc('unavailable',[id,mode,method]);
          return null;
        }
        if(saved.status==='pending')return null;
        verified(saved.saved===true&&saved.status==='active');
      }
    }
    await checkShop();
    const claim=await rpc('dispatch',[id,mode,method]);
    if(!claim)return null;
    return sync(await client.create(claim),claim);
  }
  return {
    async checkout(user,data){
      if(mode==='live'&&(!legalVersion||data.resume!==true&&data.terms!==legalVersion)){
        throw new BillingError('approved_terms',409);
      }
      const id=data.resume===true?await rpc('resume',[user,data.order,mode]):
        await rpc('checkout',[user,data.order,data.plan,data.version,data.terms,data.recurring,mode]);
      if(!id)throw new BillingError('order',404);
      const payment=await reconcile(id,{dispatch:true});
      if(!payment)throw new BillingError('pending',409);
      if(payment.status!=='pending')return {status:payment.status};
      return {url:confirmationUrl(payment.confirmation?.confirmation_url)};
    },
    async webhook(event,id){
      if(event==='refund.succeeded'){
        const item=await client.refund(id);
        verified(item.id===id&&uuid.test(item.payment_id));
        const payment=await client.payment(item.payment_id);
        verified(payment.id===item.payment_id);
        const local=uuid.test(payment.metadata?.order)?await order(payment.metadata.order):null;
        if(!local)return;
        await sync(payment,local);
        await refund(item,{...local,reference:payment.id});
        return;
      }
      const payment=await client.payment(id);
      verified(payment.id===id);
      const local=uuid.test(payment.metadata?.order)?await order(payment.metadata.order):null;
      if(local)await sync(payment,local);
    },
    async tick(){
      try{await checkShop();}
      catch(issue){
        await runtime(false,issue instanceof BillingError?issue.code:'provider_connection');
        return;
      }
      if(!await runtime(true,null))return;
      let error=null;
      for(const id of await rpc('queue',[mode])){
        try{if(!await reconcile(id,{dispatch:true,refunds:true}))await rpc('touch',[id,mode]);}
        catch(issue){
          error=issue instanceof BillingError?issue.code:'reconcile';
          await rpc('touch',[id,mode]);
        }
      }
      await rpc('notices',[mode]);
      if(error)await runtime(true,error);
    }
  };
}

const webhookEvents=new Set(['payment.succeeded','payment.canceled','payment.waiting_for_capture','refund.succeeded']);
export function yooKassaHandler({billing,authenticate,origin}){
  let webhookWindow={expires:0,count:0};
  return async (request,response)=>{
    const browser=request.url==='/v1/billing/checkout';
    const send=(status,body)=>response.writeHead(status,{'content-type':'application/json','cache-control':'no-store'}).end(JSON.stringify(body));
    if(browser){
      if(request.headers.origin!==origin)return send(403,{error:'origin'});
      response.setHeader('access-control-allow-origin',origin);
      response.setHeader('vary','Origin');
      response.setHeader('access-control-allow-headers','authorization,content-type');
      response.setHeader('access-control-allow-methods','POST,OPTIONS');
      if(request.method==='OPTIONS')return response.writeHead(204).end();
    }
    if(request.method!=='POST')return send(405,{error:'method'});
    try{
      let actor;
      if(browser){
        const token=request.headers.authorization?.match(/^Bearer (\S+)$/i)?.[1];
        if(!token)return send(401,{error:'session'});
        actor=await authenticate(token);
      }else{
        const now=Date.now();
        if(webhookWindow.expires<=now)webhookWindow={expires:now+60000,count:0};
        if(++webhookWindow.count>240)return send(429,{error:'rate'});
      }
      let size=0;
      const chunks=[];
      for await(const chunk of request){
        size+=chunk.length;
        if(size>16384)return send(413,{error:'size'});
        chunks.push(chunk);
      }
      const data=JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if(browser){
        if(!uuid.test(data?.order)||data.resume!==true&&(!/^(monthly|semiannual|annual|biennial)$/.test(data.plan)||
          !Number.isSafeInteger(data.version)||data.version<1||data.version>2147483647||
          typeof data.terms!=='string'||data.terms.length>80||typeof data.recurring!=='boolean'))return send(400,{error:'order'});
        return send(200,await billing.checkout(actor.id,data));
      }
      if(data?.type!=='notification'||!webhookEvents.has(data.event)||!uuid.test(data.object?.id))return send(400,{error:'event'});
      await billing.webhook(data.event,data.object.id);
      return send(200,{received:true});
    }catch(error){
      const mapped={session:401,'42501':403,PT409:409,'23505':409,PT429:429,'22023':422};
      const status=error instanceof SyntaxError?400:error instanceof BillingError?error.status:mapped[error.code]||503;
      return send(status,{error:error instanceof BillingError?error.code:'billing'});
    }
  };
}
