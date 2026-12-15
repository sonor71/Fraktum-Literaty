import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {WebSocket} from 'ws';
import * as Y from 'yjs';
import {attachCollaborationSocket} from '../../server/collaboration/socket.js';
import {supabaseAuthenticator} from '../../server/collaboration/auth.js';
import {createCollaborationStore} from '../../server/collaboration/store.js';
import {collaborationDatabase,collaborationProject,author,collaborator,outsider,sampleBlock} from '../helpers/collaboration-database.js';

const origin='http://localhost:5173';
const listen=async server=>{
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  return server.address().port;
};

function token(id,expiresAt){
  return 'header.'+Buffer.from(JSON.stringify({sub:id,exp:expiresAt})).toString('base64url')+'.fixture-signature';
}

async function peer(url,credential){
  const socket=new WebSocket(url,{origin});
  const frames=[];
  socket.on('message',data=>frames.push(JSON.parse(data)));
  await once(socket,'open');
  const send=message=>socket.send(JSON.stringify(message));
  const close=once(socket,'close');
  send({type:'hello',token:credential,actor:author});
  return {socket,send,close,frames,
    async wait(type){
      const limit=Date.now()+8000;
      while(Date.now()<limit){
        const at=frames.findIndex(message=>message.type===type);
        if(at!==-1)return frames.splice(at,1)[0];
        await new Promise(resolve=>setTimeout(resolve,10));
      }
      throw new Error(`Expected ${type}; received ${JSON.stringify(frames.map(message=>message.type))}`);
    }
  };
}

test('the real WebSocket checks authenticated identity, operation privileges and expiry',async t=>{
  const db=await collaborationDatabase();
  await db.save(author,0);
  await db.start();
  await db.change(author,collaborator,'invite','observer');
  await db.change(collaborator,collaborator,'accept');
  const future=Math.floor(Date.now()/1000)+30;
  const observer=token(collaborator,future),uninvited=token(outsider,future),ownerToken=token(author,future+1);
  const verified=new Map([[observer,collaborator],[uninvited,outsider],[ownerToken,author]]);
  const auth=createServer((request,response)=>{
    assert.equal(request.url,'/auth/v1/user');
    assert.equal(request.headers.apikey,'sb_publishable_fixture');
    const id=verified.get(request.headers.authorization?.slice(7));
    response.writeHead(id?200:401,{'content-type':'application/json'}).end(JSON.stringify(id?{id}:{}));
  });
  const authPort=await listen(auth);
  const server=createServer();
  const store=createCollaborationStore(db.pool);
  let readCheckpoint,unblockCheckpoint;
  const checkpointReady=new Promise(resolve=>readCheckpoint=resolve);
  const checkpointGate=new Promise(resolve=>unblockCheckpoint=resolve);
  const state=store.state.bind(store);
  const gateway=attachCollaborationSocket(server,{store:{...store,async state(project,actor,...rest){
    const saved=await state(project,actor,...rest);
    if(actor===author){readCheckpoint();await checkpointGate;}
    return saved;
  }},
    authenticate:supabaseAuthenticator({url:`http://127.0.0.1:${authPort}`,key:'sb_publishable_fixture'}),origin,heartbeat:100});
  const url=`ws://127.0.0.1:${await listen(server)}/collaboration/${collaborationProject}`;
  t.after(async()=>{
    gateway.close();
    await Promise.all([new Promise(resolve=>server.close(resolve)),new Promise(resolve=>auth.close(resolve)),db.close()]);
  });

  const denied=await peer(url,uninvited);
  assert.equal((await denied.close)[0],4403);
  assert.ok(!denied.frames.some(frame=>frame.type==='room'));
  const invalid=await peer(url,token(author,future));
  assert.equal((await invalid.close)[0],4401);
  const user=await peer(url,observer);
  assert.equal((await user.wait('room')).role.role,'observer');
  user.send({type:'open',id:crypto.randomUUID(),block:sampleBlock});
  const initial=await user.wait('initial');
  const doc=new Y.Doc();
  t.after(()=>doc.destroy());
  const fragment=doc.getXmlFragment('content');
  Y.applyUpdate(doc,Buffer.from(initial.data,'base64'));
  const vector=Y.encodeStateVector(doc);
  fragment.get(0).get(0).insert(0,'Правка ');
  const data=Buffer.from(Y.encodeStateAsUpdate(doc,vector)).toString('base64');
  const op=crypto.randomUUID();
  user.send({type:'update',id:op,block:sampleBlock,data,actor:author});
  assert.equal((await user.wait('rejected')).code,'read-only');
  await db.change(author,collaborator,'role','editor');
  assert.equal((await user.wait('role')).role.role,'editor');
  user.send({type:'update',id:op,block:sampleBlock,data,actor:author});
  assert.equal((await user.wait('ack')).revision,1);
  assert.equal((await db.admin(sql=>sql.query('select actor from lit_private.collab_receipts'))).rows[0].actor,collaborator);
  const overlap=await peer(url,ownerToken);
  await overlap.wait('room');
  overlap.send({type:'open',id:crypto.randomUUID(),block:sampleBlock});
  await checkpointReady;
  const nextVector=Y.encodeStateVector(doc);
  fragment.get(0).get(0).insert(0,'Между снимком и подпиской ');
  const next=Buffer.from(Y.encodeStateAsUpdate(doc,nextVector)).toString('base64');
  user.send({type:'update',id:crypto.randomUUID(),block:sampleBlock,data:next});
  assert.equal((await user.wait('ack')).revision,2);
  unblockCheckpoint();
  await overlap.wait('initial');
  assert.equal((await overlap.wait('patch')).data,next);
  overlap.socket.close();

  await db.change(author,collaborator,'pause');
  assert.equal((await user.wait('role')).role.paused,true);
  user.send({type:'update',id:crypto.randomUUID(),block:sampleBlock,data});
  assert.equal((await user.wait('rejected')).code,'read-only');
  await db.change(author,collaborator,'remove');
  assert.equal((await user.close)[0],4403);

  const short=token(author,Math.floor(Date.now()/1000)+2);
  verified.set(short,author);
  const ending=await peer(url,short);
  await ending.wait('room');
  assert.equal((await ending.close)[0],4401);
});

test('session expiry sends a close frame even when the previous heartbeat has no pong',{timeout:10000},async t=>{
  const server=createServer();
  const role={role:'observer',paused:false};
  const now=Date.now();
  const expiresAt=now+60_000;
  let time=now;
  t.mock.method(Date,'now',()=>time);
  const gateway=attachCollaborationSocket(server,{
    store:{access:async()=>role,enter:async()=>({name:'Читатель',role,layout:{},blocks:new Map(),images:new Map()})},
    authenticate:async()=>({id:author,expiresAt}),origin,heartbeat:100
  });
  const url=`ws://127.0.0.1:${await listen(server)}/collaboration/${collaborationProject}`;
  const socket=new WebSocket(url,{origin,autoPong:false});
  t.after(async()=>{
    gateway.close();
    await new Promise(resolve=>server.close(resolve));
  });
  await once(socket,'open');
  const firstFrame=once(socket,'message');
  const closing=once(socket,'close');
  socket.send(JSON.stringify({type:'hello',token:'session-fixture'}));
  assert.equal(JSON.parse((await firstFrame)[0]).type,'room');
  await once(socket,'ping');
  time=expiresAt;
  assert.equal((await closing)[0],4401);
});
