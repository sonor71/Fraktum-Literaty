import {createServer} from 'node:http';
import {performance} from 'node:perf_hooks';
import {WebSocket} from 'ws';
import * as Y from 'yjs';
import {attachCollaborationSocket} from '../server/collaboration/socket.js';
import {createCollaborationStore,CollaborationError} from '../server/collaboration/store.js';
import {createBrowserHarness,createBackendFixture,PROFILE} from '../tests/e2e/browser-harness.js';
import {collaborationDatabase,author,collaborationProject,sampleBlock} from '../tests/helpers/collaboration-database.js';

const profiles=[
  {participants:2,pages:500,delay:0,images:0},
  {participants:5,pages:500,delay:0,images:500},
  {participants:10,pages:1000,delay:45,images:1000}
];
const origin='http://localhost:5173';
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const round=value=>Math.round(value*10)/10;
const median=values=>round([...values].sort((a,b)=>a-b)[Math.floor(values.length/2)]);

function manuscript(pages,images){
  const text='ветер море книга туман берег ночь тихо тропа маяк свет '.repeat(20).trim();
  return {id:collaborationProject,authorId:author,creationType:'work',title:'Проверка нагрузки',editorMode:'document',bookPages:[],
    documentPages:Array.from({length:pages},(_,index)=>{
      const n=index+1;
      const objects=[{id:`body-${n}`,type:'text',role:'body',textDocument:{version:1,doc:{type:'doc',
        content:[{type:'paragraph',content:[{type:'text',text}]}]}}}];
      if(index<images)objects.push({id:`image-${n}`,type:'image',x:74,y:160,w:144,h:180});
      return {id:`sheet-${n}`,canvas:{objects}};
    })};
}

async function openPeer(url,token,previous=null){
  const socket=new WebSocket(url,{origin});
  const doc=previous||new Y.Doc();
  doc.getXmlFragment('content');
  const received=[],waiting=new Map();
  let bytes=0;
  let failures;
  socket.on('message',frame=>{
    bytes+=frame.length;
    const event=JSON.parse(frame);
    if(event.type==='initial'||event.type==='patch'){
      Y.applyUpdate(doc,Buffer.from(event.data,'base64'));
    }
    const action=waiting.get(event.type);
    if(action){waiting.delete(event.type);action.resolve(event);}
    else received.push(event);
  });
  socket.on('error',error=>{failures=error;for(const action of waiting.values())action.reject(error);waiting.clear();});
  const event=type=>{
    if(failures)return Promise.reject(failures);
    const at=received.findIndex(message=>message.type===type);
    if(at>=0)return Promise.resolve(received.splice(at,1)[0]);
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{waiting.delete(type);reject(new Error(`Timed out waiting for ${type}`));},15_000);
      waiting.set(type,{resolve:msg=>{clearTimeout(timer);resolve(msg);},reject:error=>{clearTimeout(timer);reject(error);}});
    });
  };
  const send=message=>{
    const packet=JSON.stringify(message);bytes+=Buffer.byteLength(packet);socket.send(packet);
  };
  await new Promise((resolve,reject)=>{socket.once('open',resolve);socket.once('error',reject);});
  send({type:'hello',token});await event('room');
  send({type:'open',block:sampleBlock,id:crypto.randomUUID(),
    ...(previous?{vector:Buffer.from(Y.encodeStateVector(doc)).toString('base64')}:{})});
  await event('initial');
  return {socket,doc,event,send,traffic:()=>bytes};
}

async function measure({participants,pages,delay,images}){
  const db=await collaborationDatabase();
  const server=createServer();
  const identities=new Map([['actor-0',author]]);
  const peers=[];
  let sync;
  try{
    await db.save(author,0,manuscript(pages,images));
    await db.start();
    for(let i=1;i<participants;i++){
      const id=crypto.randomUUID();identities.set(`actor-${i}`,id);
      await db.admin(sql=>sql.query("insert into public.lit_profiles(id,account_role,author_verified) values($1,'reader',false)",[id]));
      await db.change(author,id,'invite','coauthor');
      await db.change(id,id,'accept');
    }
    sync=attachCollaborationSocket(server,{store:createCollaborationStore(db.pool),
      authenticate:async token=>{
        if(!identities.has(token))throw new CollaborationError('session');
        return {id:identities.get(token),expiresAt:Date.now()+300_000};
      },origin,heartbeat:10_000});
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const url=`ws://127.0.0.1:${server.address().port}/collaboration/${collaborationProject}`;
    const open=performance.now();
    for(const token of identities.keys())peers.push(await openPeer(url,token));
    const connected=performance.now()-open;
    const drafting=[],delivery=[],confirmed=[],traffic=[];
    const [writer,...followers]=peers;
    let reconnect;
    for(let step=0;step<9;step++){
      if(step===7){const last=followers.pop();last.socket.terminate();reconnect=last.doc;}
      const initial=peers.reduce((sum,item)=>sum+item.traffic(),0);
      const mutation=performance.now();
      const before=Y.encodeStateVector(writer.doc);
      writer.doc.getXmlFragment('content').get(0).get(0).insert(step,'ё');
      const data=Buffer.from(Y.encodeStateAsUpdate(writer.doc,before)).toString('base64');
      drafting.push(performance.now()-mutation);
      if(delay)await wait(delay);
      writer.send({type:'update',block:sampleBlock,id:crypto.randomUUID(),data});
      await Promise.all([
        writer.event('ack').then(async()=>{if(delay)await wait(delay);confirmed.push(performance.now()-mutation);}),
        Promise.all(followers.map(peer=>peer.event('patch'))).then(async()=>{if(delay)await wait(delay);delivery.push(performance.now()-mutation);})
      ]);
      traffic.push(peers.reduce((sum,item)=>sum+item.traffic(),0)-initial);
    }
    const resumed=performance.now();
    if(delay)await wait(delay);
    const returning=await openPeer(url,`actor-${participants-1}`,reconnect);
    const resumeMs=performance.now()-resumed;
    const equivalent=peers.filter(peer=>peer.doc!==reconnect).concat(returning).every(peer=>
      peer.doc.getXmlFragment('content').toString()===writer.doc.getXmlFragment('content').toString());
    returning.socket.terminate();
    if(!equivalent)throw new Error('Peers diverged');
    return {participants,pages,words:pages*200,images,extraTransportDelayMs:2*delay,openAllMs:round(connected),
      localOperationMedianMs:median(drafting),deliveryMedianMs:median(delivery),durableAckMedianMs:median(confirmed),
      trafficPerEditMedianBytes:median(traffic),reconnectMs:round(resumeMs)};
  }finally{
    for(const peer of peers){peer.socket.terminate();peer.doc.destroy();}
    sync?.close();
    if(server.listening)await new Promise(resolve=>server.close(resolve));
    await db.close();
  }
}

async function measureBrowser(pages){
  const db=await collaborationDatabase();
  const server=createServer();
  let sync,harness,context,peer;
  try{
    await db.save(author,0,manuscript(pages,0));
    await db.start();
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const endpoint=`ws://127.0.0.1:${server.address().port}`;
    harness=await createBrowserHarness({environment:{VITE_COLLABORATION_URL:endpoint}});
    sync=attachCollaborationSocket(server,{store:createCollaborationStore(db.pool),
      authenticate:async token=>{
        if(token!=='local-author')throw new CollaborationError('session');
        return {id:author,expiresAt:Date.now()+300_000};
      },origin:[origin,harness.baseURL],heartbeat:10_000});
    peer=await openPeer(`${endpoint}/collaboration/${collaborationProject}`,'local-author');
    const fixture=createBackendFixture({posts:false,profile:{...PROFILE,id:author}});
    fixture.session={...fixture.session,access_token:'local-author',user:{id:author}};
    const opened=await harness.scenario({after(){}},{fixture,path:`/#/create/collaboration/${collaborationProject}`,viewport:{width:1440,height:1000}});
    const {page}=opened;context=opened.context;
    const input=page.locator('[data-collab-editor] .ProseMirror');
    await input.waitFor();
    const samples=[];
    for(let step=0;step<5;step++){
      await input.press('Control+End');
      const started=performance.now();
      await page.keyboard.insertText('ё');
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      samples.push(performance.now()-started);
      await peer.event('patch');
      await page.waitForFunction(()=>document.querySelector('[data-collab-status]').dataset.collabStatus==='saved');
    }
    const confirmed=peer.doc.getXmlFragment('content').toString();
    if(!confirmed.includes('ёёёёё'))throw new Error('Browser input did not reach the other connection');
    return {browser:true,participants:2,pages,words:pages*200,localInputMedianMs:median(samples),localInputMaxMs:round(Math.max(...samples))};
  }finally{
    peer?.socket.terminate();peer?.doc.destroy();
    await context?.close();await harness?.close();
    sync?.close();
    if(server.listening)await new Promise(resolve=>server.close(resolve));
    await db.close();
  }
}
if(process.argv.includes('--browser')){
  for(const pages of [500,1000])console.log(JSON.stringify(await measureBrowser(pages)));
}else{
  for(const profile of profiles)console.log(JSON.stringify(await measure(profile)));
}
