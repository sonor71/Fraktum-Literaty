import {randomUUID} from 'node:crypto';
import {WebSocketServer,WebSocket} from 'ws';
import {CollaborationError} from './store.js';
import {writable} from './model.js';

const uuid=/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const updateLimit=262_144;
const maxFrame=354_000;
const text64=/^[A-Za-z0-9+/]+={0,2}$/;

function bytes(value,limit){
  if(typeof value!=='string'||value.length>Math.ceil(limit/3)*4||!text64.test(value)||value.length%4!==0){
    throw new CollaborationError('invalid');
  }
  const data=Buffer.from(value,'base64');
  if(data.length>limit)throw new CollaborationError('invalid');
  return data;
}
function emit(peer,message){
  if(peer.ws.readyState!==WebSocket.OPEN)return;
  if(peer.ws.bufferedAmount>12*1024*1024){peer.ws.close(1013,'Slow consumer');return;}
  peer.ws.send(JSON.stringify(message));
}
function emitPatch(peer,message){
  if(peer.block!==message.block)return;
  if(peer.loading){
    if(peer.loading.length>=32){peer.ws.close(1013,'Subscription changed too quickly');return;}
    peer.loading.push(message);
  }else emit(peer,message);
}
function requireBlock(peer,block){
  const seed=peer.blocks?.get(block);
  if(!seed)throw new CollaborationError('invalid');
  return seed;
}

export function attachCollaborationSocket(server,{store,authenticate,origin,maxPeers=160,heartbeat=2000}){
  const sockets=new WebSocketServer({noServer:true,maxPayload:maxFrame,perMessageDeflate:false});
  const peers=new Set();
  const projects=new Map();
  const ipCounts=new Map();
  const actorCount=new Map();
  const allowedOrigins=new Set(Array.isArray(origin)?origin:[origin]);

  function presence(project){
    const members=projects.get(project);
    if(!members)return;
    const people=[...members].filter(peer=>!peer.revoked).map(peer=>({
      id:peer.id,actor:peer.actor,name:peer.name,role:peer.role.role,paused:peer.role.paused,
      block:peer.block,cursor:peer.cursor
    }));
    for(const peer of members)if(!peer.revoked)emit(peer,{type:'presence',people});
  }

  async function refresh(peer,verify=false){
    if(peer.revoked||peer.closed)return false;
    const now=Date.now();
    if(now>=peer.expiresAt){
      peer.revoked=true;peer.ws.close(4401,'Session expired');return false;
    }
    try{
      if(verify&&now-peer.verifiedAt>=30_000){
        const identity=await authenticate(peer.token);
        if(identity.id!==peer.actor)throw new CollaborationError('session');
        peer.verifiedAt=now;
      }
      const role=await store.access(peer.project,peer.actor);
      if(peer.revoked||peer.closed)return false;
      if(peer.role&&(role.role!==peer.role.role||role.paused!==peer.role.paused)){
        emit(peer,{type:'role',role});
      }
      peer.role=role;
      return true;
    }catch(error){
      if(['access','session'].includes(error.code)){
        peer.revoked=true;
        peer.ws.close(error.code==='session'?4401:4403,'Access unavailable');
      }else peer.ws.close(1013,'Service unavailable');
      return false;
    }
  }

  async function checkProject(project){
    const members=projects.get(project)||[];
    await Promise.all([...members].map(peer=>refresh(peer,true)));
    presence(project);
  }

  async function handle(peer,message){
    if(!peer.actor){
      if(message.type!=='hello'||typeof message.token!=='string'||message.token.length>6000)throw new CollaborationError('session');
      const identity=await authenticate(message.token);
      if(!uuid.test(identity.id)||!Number.isFinite(identity.expiresAt)||identity.expiresAt<=Date.now())throw new CollaborationError('session');
      const room=await store.enter(peer.project,identity.id);
      if(peer.closed)return;
      const active=actorCount.get(identity.id)||0;
      if(active>=12)throw new CollaborationError('busy');
      peer.actor=identity.id;actorCount.set(peer.actor,active+1);
      peer.token=message.token;peer.expiresAt=identity.expiresAt;peer.verifiedAt=Date.now();
      Object.assign(peer,{name:room.name,role:room.role,blocks:room.blocks,images:room.images});
      if(!await refresh(peer))return;
      clearTimeout(peer.helloTimer);
      if(!projects.has(peer.project))projects.set(peer.project,new Set());
      projects.get(peer.project).add(peer);
      emit(peer,{type:'room',layout:room.layout,role:peer.role,self:peer.id});
      presence(peer.project);
      return;
    }
    if(peer.revoked||peer.closed)return;
    if(Date.now()>=peer.expiresAt)throw new CollaborationError('session');

    if(message.type==='open'){
      peer.block=null;
      peer.cursor=null;
      if(message.block!==null){
        const seed=requireBlock(peer,message.block);
        const vector=message.vector?bytes(message.vector,16_384):undefined;
        // Subscribe before reading the checkpoint, then replay overlapping commits in wire order.
        peer.block=message.block;peer.loading=[];
        const {data}=await store.state(peer.project,peer.actor,message.block,seed,vector);
        if(!await refresh(peer))return;
        emit(peer,{type:'initial',id:message.id,block:peer.block,data:Buffer.from(data).toString('base64'),role:peer.role});
        const buffered=peer.loading;peer.loading=null;
        for(const patch of buffered)emitPatch(peer,patch);
      }
      presence(peer.project);
      return;
    }

    if(message.type==='update'){
      if(!uuid.test(message.id)||message.block!==peer.block)throw new CollaborationError('invalid');
      const seed=requireBlock(peer,message.block);
      const data=bytes(message.data,updateLimit);
      const result=await store.update(peer.project,peer.actor,message.block,seed,message.id,data);
      emit(peer,{type:'ack',id:message.id,block:message.block,revision:result.revision});
      if(!result.empty){
        const receivers=[...(projects.get(peer.project)||[])].filter(other=>other!==peer&&other.block===message.block);
        await Promise.all(receivers.map(async other=>{
          if(await refresh(other))emitPatch(other,{type:'patch',block:message.block,data:message.data,revision:result.revision});
        }));
      }
      return;
    }

    if(message.type==='threads'||message.type==='discuss'){
      const {id,block,action,thread}=message;
      if(!uuid.test(id)||block!==peer.block)throw new CollaborationError('invalid');
      const seed=requireBlock(peer,block);
      if(message.type==='threads'){
        const threads=await store.threads(peer.project,peer.actor,block);
        emit(peer,{type:'request-ok',id,threads});
        return;
      }
      if(!['new','reply','close','reopen','accept','decline'].includes(action))throw new CollaborationError('invalid');
      const body=typeof message.body==='string'?message.body.trim():'';
      if((['new','reply'].includes(action)&&!body)||body.length>4000)throw new CollaborationError('invalid-update');
      const replacement=message.replacement==null?null:message.replacement;
      if(replacement!==null&&(typeof replacement!=='string'||replacement.length>2000||/[\r\n]/.test(replacement))){
        throw new CollaborationError('invalid-update');
      }
      const options=action==='new'?{anchor:bytes(message.anchor,256),head:bytes(message.head,256),body,replacement}:{thread,body};
      if(action!=='new'&&!uuid.test(thread))throw new CollaborationError('invalid');
      const result=await store.discuss(peer.project,peer.actor,block,seed,id,action,options,peer.name);
      emit(peer,{type:'request-ok',id});
      const receivers=[...(projects.get(peer.project)||[])].filter(other=>other.block===block);
      await Promise.all(receivers.map(async other=>{
        if(!await refresh(other))return;
        if(result.data)emitPatch(other,{type:'patch',block,data:result.data,revision:result.revision});
        emit(other,{type:'threads-changed',block});
      }));
      return;
    }
    if(message.type==='geometry'){
      const seed=peer.images.get(message.object);
      if(!seed||!uuid.test(message.id))throw new CollaborationError('invalid');
      const result=await store.move(peer.project,peer.actor,message.object,seed,message.id,message.geometry);
      emit(peer,{type:'request-ok',id:message.id,revision:result.revision});
      if(!result.empty){
        await Promise.all([...(projects.get(peer.project)||[])].map(async other=>{
          if(await refresh(other))emit(other,{type:'geometry',object:message.object,geometry:result.geometry,revision:result.revision});
        }));
      }
      return;
    }
    if(message.type==='history'){
      if(!uuid.test(message.id)||(message.before!=null&&(!Number.isSafeInteger(message.before)||message.before<1))){
        throw new CollaborationError('invalid');
      }
      const rows=await store.history(peer.project,peer.actor,message.before);
      emit(peer,{type:'request-ok',id:message.id,rows});
      return;
    }
    if(message.type==='snapshot'){
      if(!uuid.test(message.id))throw new CollaborationError('invalid');
      const result=await store.snapshot(peer.project,peer.actor);
      emit(peer,{type:'request-ok',id:message.id,...result});
      return;
    }
    if(message.type==='cursor'){
      if(message.block!==peer.block||!peer.block||Date.now()-peer.cursorAt<70)return;
      const anchor=bytes(message.anchor,256),head=bytes(message.head,256);
      peer.cursor={anchor:anchor.toString('base64'),head:head.toString('base64')};peer.cursorAt=Date.now();
      presence(peer.project);
      return;
    }
    if(message.type==='ping'){emit(peer,{type:'pong'});return;}
    throw new CollaborationError('invalid');
  }

  server.on('upgrade',(request,socket,head)=>{
    const match=/^\/collaboration\/([a-f\d-]{36})$/i.exec(request.url||'');
    const ip=request.socket.remoteAddress||'unknown';
    if(!match||!uuid.test(match[1])||!allowedOrigins.has(request.headers.origin)||
       peers.size>=maxPeers||(ipCounts.get(ip)||0)>=40){
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    sockets.handleUpgrade(request,socket,head,ws=>{
      const peer={ws,ip,project:match[1].toLowerCase(),id:randomUUID(),cursorAt:0,queue:Promise.resolve(),waiting:0,
        count:0,second:0,closed:false,missedPongs:0};
      peers.add(peer);ipCounts.set(ip,(ipCounts.get(ip)||0)+1);
      peer.helloTimer=setTimeout(()=>ws.close(4401,'Session required'),6000);
      ws.on('error',()=>{});
      ws.on('pong',()=>peer.missedPongs=0);
      ws.on('close',()=>{
        peer.closed=true;clearTimeout(peer.helloTimer);peers.delete(peer);
        const left=ipCounts.get(ip)-1;
        if(left)ipCounts.set(ip,left);else ipCounts.delete(ip);
        if(!peer.actor)return;
        const actorLeft=actorCount.get(peer.actor)-1;
        if(actorLeft)actorCount.set(peer.actor,actorLeft);else actorCount.delete(peer.actor);
        const members=projects.get(peer.project);
        members?.delete(peer);
        if(!members?.size)projects.delete(peer.project);else presence(peer.project);
      });
      ws.on('message',(raw,binary)=>{
        const now=Math.floor(Date.now()/1000);
        if(peer.second!==now){peer.count=0;peer.second=now;}
        if(binary||++peer.count>80||peer.waiting>=32){peer.revoked=true;ws.close(1008,'Protocol limit');return;}
        peer.waiting++;
        peer.queue=peer.queue.then(async ()=>{
          if(peer.closed||peer.revoked)return;
          let message;
          try{message=JSON.parse(raw.toString());}catch{throw new CollaborationError('invalid');}
          if(!message||typeof message!=='object'||Array.isArray(message))throw new CollaborationError('invalid');
          try{await handle(peer,message);}
          catch(error){
            if(error.code==='read-only'||error.code==='invalid-update'){
              emit(peer,{type:'rejected',id:message.id,block:message.block,code:error.code});
              await refresh(peer);
            }else throw error;
          }
        }).catch(error=>{
          peer.revoked=true;
          const code={session:4401,access:4403,busy:1013,invalid:1008}[error.code]||1013;
          ws.close(code,'Collaboration request failed');
        }).finally(()=>peer.waiting--);
      });
    });
  });

  const timer=setInterval(()=>{
    const now=Date.now();
    for(const peer of peers){
      if(peer.ws.readyState!==WebSocket.OPEN)continue;
      if(peer.actor&&now>=peer.expiresAt){void refresh(peer);continue;}
      if(peer.missedPongs>=2){peer.ws.terminate();continue;}
      peer.missedPongs++;peer.ws.ping();
    }
    for(const project of projects.keys())void checkProject(project);
  },heartbeat);
  timer.unref();
  return {
    checkProject,
    close(){clearInterval(timer);for(const peer of peers)peer.ws.terminate();sockets.close();}
  };
}
