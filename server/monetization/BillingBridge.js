import {createHmac,timingSafeEqual} from 'node:crypto';

const orderId=/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const maxBody=8192;

export function verifyPaymentWebhook(raw,timestamp,signature,secret,now=Date.now()){
  if(!/^\d{10}$/.test(timestamp||'')||Math.abs(now/1000-Number(timestamp))>300||!/^[a-f\d]{64}$/i.test(signature||''))return false;
  const expected=createHmac('sha256',secret).update(timestamp+'.').update(raw).digest();
  return timingSafeEqual(expected,Buffer.from(signature,'hex'));
}

async function bodyOf(request){
  const chunks=[];
  let size=0;
  for await (const chunk of request){
    size+=chunk.length;
    if(size>maxBody)throw Object.assign(new Error('Body too large'),{status:413});
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export function billingHandler({pool,authenticate,origin,adapterUrl,adapterKey,checkoutOrigin,webhookSecret}){
  const adapter=new URL(adapterUrl);
  const checkout=new URL(checkoutOrigin);
  if(adapter.protocol!=='https:'||checkout.protocol!=='https:'||adapter.username||adapter.password||checkout.username||checkout.password||
    !adapterKey||!webhookSecret||Buffer.byteLength(webhookSecret)<32)throw new Error('Invalid billing bridge configuration');
  const limits=new Map();
  return async (request,response)=>{
    const endpoint=request.url;
    const browser=endpoint==='/v1/billing/checkout';
    const send=(status,body)=>response.writeHead(status,{'content-type':'application/json','cache-control':'no-store'}).end(JSON.stringify(body));
    if(browser){
      if(request.headers.origin!==origin)return send(403,{error:'origin'});
      response.setHeader('access-control-allow-origin',origin);
      response.setHeader('vary','Origin');
      response.setHeader('access-control-allow-headers','authorization, content-type');
      response.setHeader('access-control-allow-methods','POST, OPTIONS');
      if(request.method==='OPTIONS')return response.writeHead(204).end();
    }
    if(request.method!=='POST')return send(405,{error:'method'});
    try{
      const raw=await bodyOf(request);
      if(!browser&&!verifyPaymentWebhook(raw,request.headers['x-lit-timestamp'],request.headers['x-lit-signature'],webhookSecret)){
        return send(401,{error:'signature'});
      }
      const data=JSON.parse(raw.toString('utf8'));
      if(!orderId.test(data?.order||''))return send(400,{error:'order'});
      if(browser){
        const token=request.headers.authorization?.match(/^Bearer (\S+)$/i)?.[1];
        if(!token)return send(401,{error:'session'});
        const actor=await authenticate(token);
        const now=Date.now();
        for(const [id,entry] of limits)if(entry.until<=now)limits.delete(id);
        const limit=limits.get(actor.id)||{count:0,until:now+60000};
        if(limit.count>=5||limits.size>=10000&&!limits.has(actor.id))return send(429,{error:'rate'});
        limit.count++;limits.set(actor.id,limit);
        await pool.query('select lit_private.billing_start($1,$2)',[actor.id,data.order]);
        const upstream=await fetch(adapter,{
          method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),
          headers:{authorization:'Bearer '+adapterKey,'content-type':'application/json','idempotency-key':data.order},
          body:JSON.stringify({order:data.order,amount:19900,currency:'RUB',return_url:origin+'/#/premium'})
        });
        if(!upstream.ok)return send(502,{error:'provider'});
        const url=new URL((await upstream.json()).url);
        if(url.origin!==checkout.origin||url.username||url.password)return send(502,{error:'checkout_url'});
        return send(200,{url:url.href});
      }
      if(data.type!=='payment.succeeded'||data.amount!==19900||data.currency!=='RUB'||
        typeof data.reference!=='string'||!data.reference||data.reference.length>200)return send(400,{error:'payment'});
      await pool.query('select lit_private.billing_paid($1,$2,$3,$4)',[data.order,data.reference,data.amount,data.currency]);
      return send(200,{received:true});
    }catch(error){
      const status=error.status===413?413:error instanceof SyntaxError?400:error.code==='session'?401:
        error.code==='42501'?403:['23505','PT409'].includes(error.code)?409:error.code==='22023'?400:503;
      return send(status,{error:'billing'});
    }
  };
}
