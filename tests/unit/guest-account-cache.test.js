import test from 'node:test';
import assert from 'node:assert/strict';

test('a guest cannot persist a cleared account and signing in preserves another account cache',async()=>{
  const key='d20-platform-v4';
  const data=new Map([[key,JSON.stringify({user:{id:'first'},privateNotes:'First account notes',legacyWorks:[
    {id:'older',authorId:'first',title:'Private earlier draft',publicationStatus:'draft'}
  ]})]]);
  globalThis.localStorage={getItem:name=>data.get(name)??null,setItem:(name,value)=>data.set(name,value)};
  const original=data.get(key);
  const local=await import('../../src/state.js');
  local.clearAccountState();
  local.save();
  assert.equal(local.state.user,null);
  assert.deepEqual(local.state.legacyWorks,[]);
  assert.equal(data.get(key),original);

  local.restoreAccountState('second');
  assert.deepEqual(local.state.legacyWorks,[]);
  local.update(s=>{s.user={id:'second'};s.privateNotes='Second account notes';});
  assert.equal(data.get(key),original);
  local.clearAccountState();
  local.restoreAccountState('second');
  assert.equal(local.state.privateNotes,'Second account notes');
  local.clearAccountState();
  local.restoreAccountState('first');
  assert.equal(local.state.privateNotes,'First account notes');
  assert.equal(local.state.legacyWorks[0].title,'Private earlier draft');
});
