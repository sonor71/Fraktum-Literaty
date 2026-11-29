import test from 'node:test';
import assert from 'node:assert/strict';
import {createDraftJournal} from '../../src/editor/StudioDraft.js';
import {HistoryManager} from '../../src/editor/HistoryManager.js';
import {assertPersistableDocument} from '../../src/editor/Serialization.js';
import {AssetService,AssetValidationError,validateImageFile} from '../../src/editor/AssetService.js';

test('history treats a gesture as one undoable transaction',()=>{
  let current={x:0};const history=new HistoryManager({apply:value=>{current=value;}});
  history.begin(current,'move');current={x:10};history.commit(current);
  assert.equal(history.canUndo,true);history.undo();assert.deepEqual(current,{x:0});history.redo();assert.deepEqual(current,{x:10});
});

test('serialization rejects embedded data URLs',()=>{
  assert.throws(()=>assertPersistableDocument({pages:[{objects:[{src:'data:image/png;base64,AA=='}]}]}),/embedded binary/);
  assert.doesNotThrow(()=>assertPersistableDocument({storagePath:'user/work/image.webp',text:'data: место для заметок'}));
});

test('asset service validates and persists only storage metadata',async()=>{
  const calls=[];const service=new AssetService({upload:async(path,file)=>calls.push([path,file]),resolveUrl:path=>`https://assets.test/${path}`});
  const file={name:'cover photo.png',type:'image/png',size:42};const result=await service.uploadImage(file,{workId:'work-1'});
  assert.equal(calls.length,1);assert.match(result.storagePath,/^work-1\/[\w-]+-cover-photo\.png$/);assert.equal('data' in result,false);
});

test('asset validation blocks SVG and oversized files',()=>{
  assert.throws(()=>validateImageFile({name:'x.svg',type:'image/svg+xml',size:10}),AssetValidationError);
  assert.throws(()=>validateImageFile({name:'x.png',type:'image/png',size:13_000_000}),AssetValidationError);
});


test('the recovery journal compresses a large textual draft on quota errors and reloads it exactly',()=>{
  const entries=new Map();
  const storage={
    get length(){return entries.size;},
    key:index=>[...entries.keys()][index],
    getItem:key=>entries.get(key)??null,
    removeItem:key=>entries.delete(key),
    setItem(key,value){
      if(value.length>1200)throw new globalThis.DOMException('Browser storage quota','QuotaExceededError');
      entries.set(key,value);
    }
  };
  const owner=crypto.randomUUID(),id=crypto.randomUUID(),mutation=crypto.randomUUID();
  const text='Авторская рукопись с иллюстрациями и сносками. '.repeat(800);
  const entry={id,mutation,savedAt:12,snapshot:{authorId:owner,content:text}};
  const key=createDraftJournal(storage,'local-fixture').write(owner,id,entry);
  const reloaded=createDraftJournal(storage,'local-fixture');
  assert.deepEqual(reloaded.read(owner),[{...entry,storageKey:key}]);
  assert.deepEqual(reloaded.read(crypto.randomUUID()),[]);
  reloaded.clear(key,crypto.randomUUID());
  assert.equal(storage.length,1);
  reloaded.clear(key,mutation);
  assert.equal(storage.length,0);
});

test('page journal overlays a checkpoint, retains changes across a stale clearance and releases on acknowledgement',()=>{
  const entries=new Map();
  const storage={get length(){return entries.size;},key:index=>[...entries.keys()][index],
    getItem:key=>entries.get(key)??null,setItem:(key,value)=>entries.set(key,value),removeItem:key=>entries.delete(key)};
  const owner=crypto.randomUUID(),id=crypto.randomUUID(),baseMutation=crypto.randomUUID(),mutation=crypto.randomUUID();
  const journal=createDraftJournal(storage,'local-fixture');
  const key=journal.write(owner,id,{id,mutation:baseMutation,revision:1,savedAt:1,snapshot:{authorId:owner,documentPages:[
    {id:'first',html:'Первая страница'},{id:'second',html:'Старый текст'}
  ]}});
  const pages=[['documentPages',1,{id:'second',html:'Новый текст'}]];
  assert.equal(journal.writePages(owner,id,{baseMutation,mutation,revision:2,savedAt:2,pages}),key);
  journal.clear(key,baseMutation);
  const recovered=createDraftJournal(storage,'local-fixture').read(owner)[0];
  assert.equal(recovered.mutation,mutation);
  assert.equal(recovered.revision,2);
  assert.equal(recovered.snapshot.documentPages[1].html,'Новый текст');
  assert.equal(recovered.snapshot.documentPages[0].html,'Первая страница');
  journal.clear(key,mutation);
  assert.equal(storage.length,0);
});
