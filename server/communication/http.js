const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

async function jsonBody(request){
  if(!request.headers['content-type']?.startsWith('application/json'))throw Object.assign(new Error(),{status:415});
  const chunks=[];
  let size=0;
  for await(const chunk of request){
    size+=chunk.length;
    if(size>2048)throw Object.assign(new Error(),{status:413});
    chunks.push(chunk);
  }
  try{return JSON.parse(Buffer.concat(chunks).toString());}
  catch{throw Object.assign(new Error(),{status:400});}
}

export function communicationHandler({voice,authenticate,origin,report=()=>{},issueTurn}){
  const limits=new Map();
  return async (request,response)=>{
    response.setHeader('Cache-Control','no-store');
    response.setHeader('X-Content-Type-Options','nosniff');
    const send=(status,body)=>{
      response.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});
      response.end(JSON.stringify(body));
    };
    if(request.headers.origin&&request.headers.origin!==origin)return send(403,{error:'Origin not allowed'});
    if(request.headers.origin){
      response.setHeader('Access-Control-Allow-Origin',origin);
      response.setHeader('Vary','Origin');
    }
    if(request.method==='OPTIONS'){
      response.setHeader('Access-Control-Allow-Methods','POST,OPTIONS');
      response.setHeader('Access-Control-Allow-Headers','Authorization,Content-Type');
      response.writeHead(204);response.end();return;
    }
    const turn=request.url==='/v1/voice/turn'&&issueTurn;
    if(request.method!=='POST'||!(turn||['/v1/voice/join','/v1/voice/leave'].includes(request.url)))return send(404,{error:'Not found'});
    const bearer=request.headers.authorization?.match(/^Bearer ([A-Za-z0-9_.-]{10,4096})$/i);
    if(!bearer)return send(401,{error:'Sign in required'});
    try{
      const actor=await authenticate(bearer[1]);
      const now=Date.now();
      if(limits.size>1500)for(const [id,bucket] of limits)if(bucket.until<now)limits.delete(id);
      let bucket=limits.get(actor.id);
      if(!bucket||bucket.until<now){
        if(limits.size>=2500)return send(429,{error:'Too many requests'});
        bucket={until:now+60_000,remaining:30};limits.set(actor.id,bucket);
      }
      if(--bucket.remaining<0)return send(429,{error:'Too many requests'});
      const data=await jsonBody(request);
      if(turn){
        if(!uuid.test(data?.id))return send(400,{error:'Invalid call'});
        return send(200,await issueTurn(data.id,actor));
      }
      if(request.url.endsWith('/leave')){
        if(!uuid.test(data?.seat))return send(400,{error:'Invalid reservation'});
        await voice.leave(data.seat,actor.id);
        return send(200,{ok:true});
      }
      if(!uuid.test(data?.id)||!['group','voice'].includes(data.scope))return send(400,{error:'Invalid room'});
      return send(200,await voice.join(data.scope,data.id,actor));
    }catch(error){
      const status=error.status||(error.code==='session'?401:error.code==='42501'?403:error.code==='PT409'?409:503);
      if(status>=500)report(error);
      return send(status,{error:({401:'Sign in required',403:'Room access denied',409:'В звонке уже 10 участников',413:'Body too large',415:'Expected JSON'})[status]||
        (status>=500?'Сервис звонков временно недоступен':'Invalid request')});
    }
  };
}
