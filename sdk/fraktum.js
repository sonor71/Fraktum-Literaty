import {createHash} from 'node:crypto';
import {WebSocket} from 'ws';
import {setTimeout as delay} from 'node:timers/promises';

export function eventMessageId(eventId,operation){
  const hex=createHash('sha256').update(String(eventId)+'/'+operation).digest('hex');
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-4${hex.slice(13,16)}-8${hex.slice(17,20)}-${hex.slice(20,32)}`;
}

export class FraktumBot {
  #token;
  constructor({url,token}){
    this.base=new URL(url);
    if(this.base.username||this.base.password||!['https:','http:'].includes(this.base.protocol)||
      this.base.protocol==='http:'&&!['127.0.0.1','localhost','[::1]'].includes(this.base.hostname)){
      throw new Error('Use HTTPS outside loopback');
    }
    if(!/^frk_bot_[a-f0-9]{64}$/.test(token||''))throw new Error('Invalid FRAKTUM bot token');
    this.#token=token;
  }

  async request(operation,payload={}){
    const response=await fetch(new URL('/v1/bots/'+encodeURIComponent(operation),this.base),{method:'POST',
      headers:{authorization:'Bot '+this.#token,'content-type':'application/json'},body:JSON.stringify(payload),
      signal:AbortSignal.timeout(12000),redirect:'error'});
    const data=await response.json();
    if(!response.ok)throw Object.assign(new Error(data.error||'FRAKTUM request failed'),{
      status:response.status,retryAfter:Number(response.headers.get('retry-after'))||undefined});
    return data;
  }

  send({club,channel,id,text}){return this.request('send',{club,channel,id,text});}
  hide({club,channel,id,reason}){return this.request('moderate',{club,channel,id,reason});}

  async subscribe({events,consume,after='0',saveCursor=async()=>{},signal}){
    let backoff=250;
    while(!signal?.aborted){
      const code=await this.#connect(events,()=>after,async batch=>{
        for(const event of batch.events)await consume(event);
        await saveCursor(batch.cursor);
        after=batch.cursor;
        backoff=250;
      },signal);
      if(signal?.aborted)return;
      if([4001,4003,4000].includes(code))throw new Error('Gateway rejected credentials or subscription');
      try{await delay(backoff,undefined,{signal});}catch(error){if(error.name==='AbortError')return;throw error;}
      backoff=Math.min(backoff*2,8000);
    }
  }

  #connect(events,after,handle,signal){
    const url=new URL('/v1/bots/gateway',this.base);
    url.protocol=url.protocol==='https:'?'wss:':'ws:';
    return new Promise(resolve=>{
      const ws=new WebSocket(url,{handshakeTimeout:8000,maxPayload:512_000});
      const abort=()=>ws.terminate();
      signal?.addEventListener('abort',abort,{once:true});
      if(signal?.aborted)abort();
      ws.on('open',()=>ws.send(JSON.stringify({op:'IDENTIFY',token:this.#token,events,after:after()})));
      ws.on('message',async bytes=>{
        try{
          const frame=JSON.parse(bytes.toString());
          if(frame.op==='READY'){this.botId=frame.bot;return;}
          if(frame.op!=='EVENTS')return;
          await handle(frame);
          if(ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify({op:'ACK',cursor:frame.cursor}));
        }catch{ws.close(1011,'Event handler failed');}
      });
      ws.on('error',()=>ws.terminate());
      ws.on('close',code=>{signal?.removeEventListener('abort',abort);resolve(code);});
    });
  }
}
