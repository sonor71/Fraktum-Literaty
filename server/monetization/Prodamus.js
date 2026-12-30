import {createHmac,timingSafeEqual} from 'node:crypto';
import {URLSearchParams} from 'node:url';

const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const formHost=/^[a-z0-9-]+\.payform\.ru$/;
const statuses=['success','order_canceled','order_denied'];
const failure=(status)=>Object.assign(new Error('Payment request failed'),{status});

function canonical(value){
  if(Array.isArray(value))return value.map(canonical);
  if(value!==null&&typeof value==='object'){
    return Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])]));
  }
  return value==null||value===false?'':value===true?'1':String(value);
}

export function prodamusSignature(data,secret){
  const fields={...data};
  delete fields.signature;
  const payload=JSON.stringify(canonical(fields)).replaceAll('/','\\/');
  return createHmac('sha256',secret).update(payload).digest('hex');
}

function verified(data,signature,secret){
  return /^[\da-f]{64}$/i.test(signature||'')&&
    timingSafeEqual(Buffer.from(prodamusSignature(data,secret),'hex'),Buffer.from(signature,'hex'));
}

async function readBody(message,limit){
  const chunks=[];
  let size=0;
  for await(const chunk of message){
    const bytes=Buffer.from(chunk);
    size+=bytes.length;
    if(size>limit)throw failure(413);
    chunks.push(bytes);
  }
  return Buffer.concat(chunks);
}

function decodeForm(entries){
  const result=Object.create(null);
  for(const [key,value] of entries){
    const parts=key.match(/^([\w-]+)((?:\[[\w-]+\]){0,6})$/);
    if(!parts||typeof value!=='string')throw failure(400);
    const path=[parts[1],...Array.from(parts[2].matchAll(/\[([\w-]+)\]/g),part=>part[1])];
    let parent=result;
    for(const [index,name] of path.entries()){
      if(['__proto__','constructor','prototype'].includes(name))throw failure(400);
      if(Array.isArray(parent)&&(!/^(0|[1-9]\d?)$/.test(name)||Number(name)>parent.length))throw failure(400);
      if(index===path.length-1){
        if(Object.hasOwn(parent,name))throw failure(400);
        parent[name]=value;
      }else{
        parent[name]??=/^(0|[1-9]\d?)$/.test(path[index+1])?[]:Object.create(null);
        if(typeof parent[name]!=='object')throw failure(400);
        parent=parent[name];
      }
    }
  }
  return result;
}

function kopecks(value){
  const parts=typeof value==='string'&&value.match(/^(\d{1,8})(?:\.(\d{1,2}))?$/);
  if(!parts)throw failure(400);
  return Number(parts[1])*100+Number((parts[2]||'').padEnd(2,'0'));
}

export function prodamusClient({formUrl,secret,webhookSecret=secret,sys,returnUrl,mode,fetcher=fetch}){
  const form=new URL(formUrl);
  const checkLink=(url)=>url.protocol==='https:'&&!url.username&&!url.password&&!url.port;
  if(!checkLink(form)||!formHost.test(form.hostname)||form.pathname!=='/'||form.search||form.hash||
    !secret?.trim()||!webhookSecret?.trim()||!['test','live'].includes(mode))throw new Error('Invalid Prodamus configuration');

  return {
    async link(order,amount,months){
      const price=Math.floor(amount/100)+'.'+String(amount%100).padStart(2,'0');
      const product={name:'Фрактум Библиотека Premium — '+months+(months===1?' месяц':' месяцев'),price,quantity:'1'};
      const data={do:'link',order_id:order,currency:'rub',products:[product],payments_limit:'1',
        installments_disabled:'1',urlReturn:returnUrl,urlSuccess:returnUrl,
        ...(mode==='test'?{demo_mode:'1'}:{}),...(sys?{sys}:{})};
      const {products,...fields}=data;
      const body=new URLSearchParams(fields);
      for(const [key,value] of Object.entries(products[0]))body.set('products[0]['+key+']',value);
      body.set('signature',prodamusSignature(data,secret));
      const response=await fetcher(form.href,{method:'POST',body,redirect:'error',signal:AbortSignal.timeout(8000)});
      if(!response.ok)throw failure(502);
      const url=new URL((await readBody(response.body,4096)).toString().trim());
      if(!checkLink(url)||!['payform.ru',form.hostname].includes(url.hostname)||url.href.length>2048)throw failure(502);
      return url.href;
    },
    async notification(request,raw){
      const type=request.headers['content-type']||'';
      const [media]=type.split(';');
      let entries;
      if(media==='application/x-www-form-urlencoded')entries=new URLSearchParams(raw.toString());
      else if(media==='multipart/form-data'){
        try{entries=await new Response(raw,{headers:{'content-type':type}}).formData();}
        catch{throw failure(400);}
      }else throw failure(415);
      const data=decodeForm(entries);
      if(!verified(data,request.headers.sign,webhookSecret))throw failure(401);
      if(!uuid.test(data.order_num||'')||!/^\d{1,30}$/.test(data.order_id||'')||
        data.domain!==form.hostname||data.currency!=='rub'||data.subscription||
        (data.payment_init&&data.payment_init!=='manual')||
        (mode==='live'&&data.demo_mode&&data.demo_mode!=='0')||
        !statuses.includes(data.payment_status))throw failure(400);
      return [data.order_num,mode,data.order_id,kopecks(data.sum),data.payment_status];
    }
  };
}

export function prodamusHandler({pool,mode,client,authenticate,origin,legalVersion}){
  const limits=new Map();
  async function checkout(request,raw){
    const token=request.headers.authorization?.match(/^Bearer (\S+)$/i)?.[1];
    if(!token)throw failure(401);
    const actor=await authenticate(token);
    const now=Date.now();
    for(const [id,entry] of limits)if(entry.until<=now)limits.delete(id);
    const limit=limits.get(actor.id)||{count:0,until:now+60000};
    if(limit.count>=5||limits.size>=10000&&!limits.has(actor.id))throw failure(429);
    limit.count++;
    limits.set(actor.id,limit);

    const data=JSON.parse(raw.toString());
    const resume=data?.resume===true;
    if(!uuid.test(data?.order||'')||(!resume&&(
      !['monthly','semiannual','annual','biennial'].includes(data.plan)||!Number.isInteger(data.version)||
      data.version<1||data.version>2147483647||!/^[-\w.]{1,80}$/.test(data.terms||'')||data.accepted!==true
    )))throw failure(400);
    if(mode==='live'&&!resume&&data.terms!==legalVersion)throw failure(409);
    const {rows:[{payment}]}=await pool.query(
      'select lit_private.prodamus_checkout($1,$2,$3,$4,$5,$6,$7) payment',
      [actor.id,data.order,resume?null:data.plan,resume?null:data.version,resume?null:data.terms,mode,resume]);
    if(!payment.dispatch)return payment;
    const url=await client.link(data.order,payment.amount,payment.months);
    const {rows:[saved]}=await pool.query('select lit_private.prodamus_link($1,$2,$3) url',[data.order,mode,url]);
    return {url:saved.url};
  }
  return async (request,response)=>{
    const browser=request.url==='/v1/billing/checkout';
    const send=(status,body)=>response.writeHead(status,{'content-type':'application/json','cache-control':'no-store'})
      .end(JSON.stringify(body));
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
      const raw=await readBody(request,16384);
      if(browser)return send(200,await checkout(request,raw));
      const params=await client.notification(request,raw);
      await pool.query('select lit_private.prodamus_settle($1,$2,$3,$4,$5)',params);
      return response.writeHead(200,{'content-type':'text/plain'}).end('success');
    }catch(error){
      const status=error.status||({session:401,'42501':403,PT409:409,'23505':409,'22023':400,P0002:404}[error.code])||
        (error instanceof SyntaxError?400:503);
      return send(status,{error:'billing'});
    }
  };
}
