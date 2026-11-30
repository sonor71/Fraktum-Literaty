import * as Y from 'yjs';

const remote=Symbol('confirmed collaboration operation');
export const collaborationFragment='content';
const baseScope=(actor,project)=>`fraktum-collab:${actor}:${project}:`;

export function encodeCollaborationBytes(bytes){
  let text='';
  for(let i=0;i<bytes.length;i+=0x4000)text+=String.fromCharCode(...bytes.subarray(i,i+0x4000));
  return globalThis.btoa(text);
}
export function decodeCollaborationBytes(text){
  return Uint8Array.from(globalThis.atob(text),character=>character.charCodeAt(0));
}

function localOperations(storage,scope){
  const prefix=scope+'pending:';
  const rows=[];
  for(let i=0;i<storage.length;i++){
    const key=storage.key(i);
    if(!key?.startsWith(prefix))continue;
    try{
      const value=JSON.parse(storage.getItem(key));
      if(typeof value?.id==='string'&&key===prefix+value.id)rows.push(value);
    }catch{/* An unrelated or unreadable entry cannot become a protocol message. */}
  }
  return rows.sort((a,b)=>a.at-b.at||a.order-b.order);
}

export function collaborationRecovery(actor,project,storage=localStorage){
  return localOperations(storage,baseScope(actor,project)).filter(operation=>operation.recovery)
    .map(operation=>operation.text).filter(Boolean).join('\n');
}

export function createCollaborationClient({url,actor,project,token,storage=localStorage,onRoom,onBlock,onRole,onPresence,onStatus,onRevoked,onGeometry,onThreads}){
  const scope=baseScope(actor,project);
  const key=operation=>scope+'pending:'+operation.id;
  const pending=localOperations(storage,scope).filter(operation=>!operation.recovery);
  const docs=new Map(),requests=new Map();
  let current=null,desired=null,opening=null,active=null,confirmedRole=null,sequence=0,retry=0,timer,ws;
  let closed=false,ready=false,sending=null,typed='',storageError=false;
  const endpoint=new URL(url);
  endpoint.pathname=endpoint.pathname.replace(/\/$/,'')+'/collaboration/'+project;
  function preventUnprotectedExit(event){
    if(storageError&&pending.length){event.preventDefault();event.returnValue='';}
  }
  window.addEventListener('beforeunload',preventUnprotectedExit);
  function status(value){onStatus?.(storageError?'storage-error':value);}
  function send(value){
    if(ws?.readyState!==globalThis.WebSocket.OPEN)return false;
    ws.send(JSON.stringify(value));return true;
  }
  function remember(block){
    let entry=docs.get(block);
    if(!entry){
      const doc=new Y.Doc();
      doc.getXmlFragment(collaborationFragment);
      entry={doc,loaded:false,applied:new Set()};
      docs.set(block,entry);
      doc.on('update',(data,origin)=>{
        if(origin===remote||closed)return;
        const operation={id:crypto.randomUUID(),block,data:encodeCollaborationBytes(data),text:typed,at:Date.now(),order:++sequence};
        typed='';
        entry.applied.add(operation.id);
        pending.push(operation);
        try{storage.setItem(key(operation),JSON.stringify(operation));}
        catch{storageError=true;}
        status(ready?'syncing':'offline');
        pump();
      });
    }
    return entry;
  }
  function setViewing(block){
    if(current===block)return;
    current=block;
    onBlock?.(block,block?docs.get(block)?.doc:null);
  }
  function trimDocs(){
    for(const [block,entry] of docs){
      if(docs.size<=8)break;
      if([current,desired,active].includes(block)||pending.some(operation=>operation.block===block))continue;
      entry.doc.destroy();docs.delete(block);
    }
  }
  function quarantine(){
    for(const operation of pending.splice(0)){
      try{
        if(operation.text)storage.setItem(key(operation),JSON.stringify({
          id:operation.id,text:operation.text,at:operation.at,order:operation.order,recovery:true
        }));
        else storage.removeItem(key(operation));
      }catch{storageError=true;}
    }
  }
  function resetDocs(){
    setViewing(null);
    for(const entry of docs.values())entry.doc.destroy();
    docs.clear();
  }
  function pump(){
    if(!ready||sending||opening)return;
    const next=pending[0];
    const target=next?.block||desired;
    if(active!==target){
      if(target===null){send({type:'open',block:null});active=null;return;}
      const entry=remember(target);
      const vector=entry.loaded?Y.encodeStateVector(entry.doc):null;
      const id=crypto.randomUUID();
      if(send({type:'open',block:target,id,...(vector?.length<=16_384?{vector:encodeCollaborationBytes(vector)}:{})})){
        opening={id,block:target};status('syncing');
      }
      return;
    }
    if(next){
      if(send({type:'update',id:next.id,block:next.block,data:next.data}))sending=next.id;
      return;
    }
    if(target&&docs.get(target)?.loaded)setViewing(target);
    status('saved');
  }
  function finishRequest(id,value,error){
    const request=requests.get(id);
    if(!request)return false;
    requests.delete(id);clearTimeout(request.timer);
    if(error)request.reject(new Error(error));else request.resolve(value);
    return true;
  }
  function request(type,body={}){
    if(!ready||pending.length)return Promise.reject(new Error('Дождитесь подтверждения изменений.'));
    const id=crypto.randomUUID();
    return new Promise((resolve,reject)=>{
      const timeout=setTimeout(()=>finishRequest(id,null,'Сервер ещё не подтвердил операцию.'),15_000);
      requests.set(id,{resolve,reject,timer:timeout});
      if(!send({type,id,...body}))finishRequest(id,null,'Требуется подключение.');
    });
  }
  function handle(message){
    if(message.type==='room'){
      ready=true;retry=0;active=null;confirmedRole=message.role;
      onRoom?.(message.layout,message.role,message.self);
      if(!canWrite()&&pending.length){quarantine();resetDocs();}
      status('connected');pump();
    }else if(message.type==='initial'&&opening?.id===message.id){
      active=message.block;opening=null;confirmedRole=message.role;
      const entry=remember(active);
      Y.applyUpdate(entry.doc,decodeCollaborationBytes(message.data),remote);
      if(canWrite()){
        for(const operation of pending.filter(operation=>operation.block===active&&!entry.applied.has(operation.id))){
          Y.applyUpdate(entry.doc,decodeCollaborationBytes(operation.data),remote);
          entry.applied.add(operation.id);
        }
      }
      entry.loaded=true;
      if(active===desired)setViewing(active);
      trimDocs();pump();
    }else if(message.type==='patch'&&active===message.block){
      const entry=docs.get(active);
      if(entry?.loaded)Y.applyUpdate(entry.doc,decodeCollaborationBytes(message.data),remote);
    }else if(message.type==='ack'&&sending===message.id){
      const operation=pending.shift();sending=null;
      try{storage.removeItem(key(operation));}catch{storageError=true;}
      docs.get(operation.block)?.applied.delete(operation.id);
      if(!pending.length)storageError=false;
      pump();
    }else if(message.type==='request-ok'){
      finishRequest(message.id,message);
    }else if(message.type==='threads-changed'){
      onThreads?.(message.block);
    }else if(message.type==='geometry'){
      onGeometry?.(message);
    }else if(message.type==='rejected'&&finishRequest(message.id,null,'Сервер отклонил операцию. Проверьте права и значения.')){
      return;
    }else if(message.type==='rejected'&&sending===message.id){
      sending=null;opening=null;active=null;
      quarantine();resetDocs();
      onRevoked?.(message.code,collaborationRecovery(actor,project,storage));
      pump();
    }else if(message.type==='role'){
      confirmedRole=message.role;
      if(!canWrite()&&pending.length){
        quarantine();resetDocs();sending=null;opening=null;active=null;
        onRevoked?.('read-only',collaborationRecovery(actor,project,storage));
        pump();
      }
      onRole?.(confirmedRole);
    }else if(message.type==='presence')onPresence?.(message.people);
  }
  function canWrite(){return !confirmedRole?.paused&&['owner','coauthor','editor'].includes(confirmedRole?.role);}
  function scheduleReconnect(){
    if(closed)return;
    clearTimeout(timer);
    const delay=Math.min(10_000,450*2**Math.min(retry++,5));
    timer=setTimeout(connect,delay);
    status('offline');
  }
  async function connect(){
    if(closed||ws&&ws.readyState<=globalThis.WebSocket.OPEN)return;
    status(retry?'reconnecting':'connecting');
    let credential;
    try{credential=await token();}catch{scheduleReconnect();return;}
    if(closed)return;
    if(!credential){status('auth');return;}
    const socket=new globalThis.WebSocket(endpoint);
    ws=socket;
    socket.addEventListener('open',()=>send({type:'hello',token:credential}));
    socket.addEventListener('message',event=>{
      if(!closed&&ws===socket)handle(JSON.parse(event.data));
    });
    socket.addEventListener('close',event=>{
      if(closed||ws!==socket)return;
      ws=null;ready=false;sending=null;active=null;opening=null;
      for(const id of requests.keys())finishRequest(id,null,'Соединение прервано.');
      onPresence?.([]);
      if(event.code===4403){
        closed=true;resetDocs();quarantine();status('revoked');
        onRevoked?.('access',collaborationRecovery(actor,project,storage));return;
      }
      if(event.code===1008){
        resetDocs();quarantine();status('save-error');
        onRevoked?.('invalid-update',collaborationRecovery(actor,project,storage));return;
      }
      scheduleReconnect();
    });
  }
  void connect();
  return {
    open(block){
      if(desired===block&&current===block)return;
      desired=block;setViewing(null);
      if(!ready&&docs.get(block)?.loaded)setViewing(block);
      pump();
    },
    request,
    capture(text){typed=(typed+text).slice(-40_000);},
    cursor(block,selection){if(ready&&active===block)send({type:'cursor',block,...selection});},
    close(){
      closed=true;clearTimeout(timer);ws?.close();resetDocs();
      window.removeEventListener('beforeunload',preventUnprotectedExit);
      for(const id of requests.keys())finishRequest(id,null,'Проект закрыт.');
    }
  };
}
