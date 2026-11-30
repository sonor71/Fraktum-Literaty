import {createHash} from 'node:crypto';
import {WebSocketServer,WebSocket} from 'ws';

export const BOT_EVENTS=new Set(['MESSAGE_CREATE','MESSAGE_UPDATE','MESSAGE_DELETE','MEMBER_JOIN','MEMBER_LEAVE',
  'CHANNEL_CREATE','CHANNEL_UPDATE','REACTION_ADD','INTERACTION_CREATE']);
const ops=new Set(['identify','channels','messages','send','edit','delete','moderate']);
const tokenPattern=/^frk_bot_[a-f0-9]{64}$/;
export const botHash=token=>tokenPattern.test(token||'')?createHash('sha256').update(token).digest('hex'):'';
const cursor=value=>typeof value==='string'&&/^\d{1,19}$/.test(value)&&BigInt(value)<=9223372036854775807n;

export function botDatabase(pool){
  return async (hash,action,data={})=>{
    if(!hash)throw Object.assign(new Error(),{code:'42501'});
    const {rows}=await pool.query('select lit_private.bot_request($1,$2,$3) result',[hash,action,data]);
    return rows[0].result;
  };
}

export function botApi(database){
  const rates=new Map();
  return {
    async handle(request,response,operation){
      const respond=(status,data)=>{
        response.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
        response.end(JSON.stringify(data));
      };
      if(request.method!=='POST'||!ops.has(operation))return respond(404,{error:'Unknown operation'});
      const hash=botHash(request.headers.authorization?.match(/^Bot (.+)$/)?.[1]);
      if(!hash)return respond(401,{error:'Invalid bot token'});
      let packet='';
      try{
        for await(const part of request){packet+=part; if(Buffer.byteLength(packet)>8192)return respond(413,{error:'Request too large'});}
        const data=packet?JSON.parse(packet):{};
        if(!data||typeof data!=='object'||Array.isArray(data))return respond(400,{error:'Expected JSON object'});
        // Separate valid credentials from permission checks on the target.
        let identity;
        try{identity=await database(hash,'identify');}
        catch(error){if(error.code==='42501')return respond(401,{error:'Invalid bot token'});throw error;}
        const now=Date.now();
        if(rates.size>1000)for(const [id,bucket] of rates)if(bucket.until<now)rates.delete(id);
        let rate=rates.get(identity.id);
        if(!rate||rate.until<now){
          if(rates.size>=2000)return respond(429,{error:'Too many requests'});
          rate={until:now+60_000,left:90};rates.set(identity.id,rate);
        }
        if(--rate.left<0){response.setHeader('Retry-After',Math.ceil((rate.until-now)/1000));return respond(429,{error:'Too many requests'});}
        return respond(200,await database(hash,operation,data));
      }catch(error){
        const status=error.code==='42501'?403:error.code==='PT429'?429:error instanceof SyntaxError||
          ['22P02','22023','23514','22003'].includes(error.code)?400:503;
        return respond(status,{error:status===403?'Insufficient permissions':status===503?'Temporarily unavailable':'Invalid operation data'});
      }
    },
    attach(server){
      const gateway=new WebSocketServer({noServer:true,maxPayload:4096,perMessageDeflate:false});
      server.on('upgrade',(request,socket,head)=>{
        if(request.url!=='/v1/bots/gateway'||gateway.clients.size>=120){socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n');return;}
        gateway.handleUpgrade(request,socket,head,connection=>gateway.emit('connection',connection));
      });
      gateway.on('connection',socket=>{
        let hash,kinds=[],last='0',awaiting=null,ackBy=0,polling=false,opened=false,received=0,resetAt=0;
        const authTimeout=setTimeout(()=>{if(!opened)socket.close(4001,'Authentication timeout');},6000).unref();
        function send(payload){if(socket.readyState===WebSocket.OPEN&&socket.bufferedAmount<128_000)socket.send(JSON.stringify(payload));}
        async function poll(){
          if(!opened||polling||socket.readyState!==WebSocket.OPEN)return;
          polling=true;
          try{
            if(awaiting){
              if(Date.now()>ackBy){socket.close(4008,'Acknowledgement timeout');return;}
              await database(hash,'identify');
              return;
            }
            const rows=await database(hash,'events',{after:last,kinds});
            if(rows.length){
              awaiting=rows.at(-1).id;ackBy=Date.now()+15000;
              send({op:'EVENTS',events:rows,cursor:awaiting});
            }
          }catch(error){socket.close(error.code==='42501'?4003:1013,error.code==='42501'?'Access revoked':'Try again');}
          finally{polling=false;}
        }
        const ticker=setInterval(()=>void poll(),1200).unref();
        socket.on('message',async(raw,binary)=>{
          const now=Date.now();
          if(now>=resetAt){received=0;resetAt=now+1000;}
          if(++received>15){socket.close(4008,'Too many frames');return;}
          let message;
          try{if(binary)throw new Error();message=JSON.parse(raw.toString());}
          catch{socket.close(4000,'JSON expected');return;}
          if(!hash&&message?.op==='IDENTIFY'){
            hash=botHash(message.token);
            if(!hash||!Array.isArray(message.events)||!message.events.length||message.events.length>BOT_EVENTS.size||
              !message.events.every(kind=>BOT_EVENTS.has(kind))||!cursor(message.after??'0')){
              socket.close(4001,'Invalid token or subscription');return;
            }
            kinds=[...new Set(message.events)];last=message.after??'0';
            try{
              const identity=await database(hash,'identify');
              opened=true;clearTimeout(authTimeout);send({op:'READY',bot:identity.id});await poll();
            }catch{socket.close(4003,'Access denied');}
          }else if(opened&&message?.op==='ACK'&&awaiting&&message.cursor===awaiting){
            last=awaiting;awaiting=null;
          }else if(opened&&message?.op==='PING')send({op:'PONG'});
          else socket.close(4000,'Unknown frame or cursor');
        });
        socket.on('error',()=>socket.close());
        socket.on('close',()=>{clearInterval(ticker);clearTimeout(authTimeout);});
      });
      return gateway;
    }
  };
}
