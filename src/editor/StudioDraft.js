import {publicationDetails} from '../publishing/PublicationModel.js';
import {serializeWorkContent} from './MediaModel.js';
import {decodeDraftRecovery,encodeDraftRecovery} from './DraftCompression.js';
import {assertPersistableDocument} from './Serialization.js';

const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export function draftIdentity(work){
  const id=work.draftId||work.cloudId||work.fragmentCloudId||work.id;
  return UUID.test(id)?id:crypto.randomUUID();
}

function compactPages(pages){
  return pages?.map(page=>{
    if(!Array.isArray(page.canvas?.objects))return page;
    const {html,...layout}=page;
    if(html&&html!==page.canvas.objects.filter(object=>object.type==='text').map(object=>object.html||'').join(''))layout.html=html;
    const objects=page.canvas.objects.map(object=>{
      if(object.type!=='text'||object.textDocument?.version!==1||typeof object.html!=='string')return object;
      const {plainText,...text}=object;
      return text;
    });
    return {...layout,canvas:{...page.canvas,objects}};
  });
}

export function studioSnapshot(work){
  const {draftId,draftRevision,draftMutation,recovery,saveStatus,saveConflict,inFlightMutation,cloud,cloudId,cloudVersionId,fragmentCloudId,...snapshot}=work;
  snapshot.documentPages=compactPages(snapshot.documentPages);
  snapshot.bookPages=compactPages(snapshot.bookPages);
  assertPersistableDocument(snapshot);
  return structuredClone(snapshot);
}

export function studioCommitPayload(snapshot,action,kind){
  if(action==='draft'||action==='close')return {};
  const {title,summary,genres,topics,contentRating,formatId,genreIds,audienceIds,tagIds,editorMode}=snapshot;
  const meta={title:title||'Без названия',kind};
  if(action==='evaluation')return {
    ...meta,excerpt:snapshot.evaluationText,
    evaluationMeta:{kind,genres:genres||[],targetType:snapshot.targetType,evaluationTarget:snapshot.evaluationTarget,feedbackWanted:snapshot.feedbackWanted}
  };
  const content=serializeWorkContent(structuredClone(snapshot));
  delete content.mediaLibrary;
  const details=publicationDetails(snapshot.publication);
  const {comment,...publicDetails}=details;
  content.publication=publicDetails;
  if(editorMode==='book')delete content.documentPages;
  else delete content.bookPages;
  return assertPersistableDocument({
    ...meta,summary,genres,topics,contentRating,formatId,genreIds,audienceIds,tagIds,
    cover:snapshot.cover,plainText:snapshot.content,content
  });
}

export function copyRecoveredDraft(work){
  const id=crypto.randomUUID();
  return {
    ...studioSnapshot(work),id,draftId:id,draftRevision:0,publicationStatus:'draft',
    evaluationStatus:'closed',status:'draft',title:`${work.title} — восстановленная копия`
  };
}

export function createDraftJournal(storage,project){
  const writer=crypto.randomUUID();
  const compressedKeys=new Set(),checkpointMutations=new Map();
  const scope=owner=>`fraktum-studio:${encodeURIComponent(project)}:${owner}:`;
  const key=(owner,id)=>`${scope(owner)}${id}:${writer}`;
  const patchKey=storageKey=>`${storageKey}:pages`;
  const header=storageKey=>JSON.parse(storage.getItem(storageKey)||'null');
  function pagePatches(storageKey){
    try{return header(patchKey(storageKey));}catch{return null;}
  }
  return {
    write(owner,id,entry){
      const storageKey=key(owner,id);
      const serialized=JSON.stringify(entry);
      if(compressedKeys.has(storageKey))storage.setItem(storageKey,encodeDraftRecovery(serialized,entry.mutation));
      else{
        try{storage.setItem(storageKey,serialized);}
        catch(error){
          if(error?.name!=='QuotaExceededError')throw error;
          storage.setItem(storageKey,encodeDraftRecovery(serialized,entry.mutation));
          compressedKeys.add(storageKey);
        }
      }
      checkpointMutations.set(storageKey,entry.mutation);
      storage.removeItem(patchKey(storageKey));
      return storageKey;
    },
    writePages(owner,id,{baseMutation,revision,mutation,priorMutation,savedAt,pages,writingStats}){
      const storageKey=key(owner,id);
      if(checkpointMutations.get(storageKey)!==baseMutation||storage.getItem(storageKey)===null)throw new Error('Локальный снимок изменился');
      assertPersistableDocument(pages);
      storage.setItem(patchKey(storageKey),JSON.stringify({baseMutation,id,revision,mutation,priorMutation,savedAt,pages,writingStats}));
      return storageKey;
    },
    read(owner){
      const prefix=scope(owner),items=[];
      for(let index=0;index<storage.length;index++){
        const storageKey=storage.key(index);
        if(!storageKey?.startsWith(prefix)||storageKey.endsWith(':pages'))continue;
        try{
          const entry=decodeDraftRecovery(storage.getItem(storageKey));
          if(entry?.snapshot?.authorId===owner&&UUID.test(entry.id)&&UUID.test(entry.mutation)){
            const changes=pagePatches(storageKey);
            if(changes?.baseMutation===entry.mutation&&changes.id===entry.id&&UUID.test(changes.mutation)&&Array.isArray(changes.pages)){
              const valid=changes.pages.every(([field,index,page])=>['documentPages','bookPages'].includes(field)&&
                Number.isInteger(index)&&entry.snapshot[field]?.[index]?.id===page?.id);
              if(valid){
                for(const [field,index,page] of changes.pages)entry.snapshot[field][index]=page;
                if(changes.writingStats)entry.snapshot.writingStats=changes.writingStats;
                Object.assign(entry,{mutation:changes.mutation,revision:changes.revision,priorMutation:changes.priorMutation,savedAt:changes.savedAt});
              }
            }
            items.push({...entry,storageKey});
          }
        }catch{/* An invalid recovery entry remains available on the device. */}
      }
      return items.sort((a,b)=>b.savedAt-a.savedAt);
    },
    clear(storageKey,mutation){
      if(!storageKey)return;
      const base=header(storageKey);
      const changes=pagePatches(storageKey);
      const latest=changes?.baseMutation===base?.mutation?changes?.mutation:base?.mutation;
      if(latest!==mutation)return;
      storage.removeItem(storageKey);
      storage.removeItem(patchKey(storageKey));
      compressedKeys.delete(storageKey);checkpointMutations.delete(storageKey);
    }
  };
}

export function recoverStudioDrafts(remote,local,journal){
  const result=new Map();
  for(const work of [...local,...remote])result.set(work.draftId,work);
  for(const entry of journal){
    const server=result.get(entry.id);
    if(server?.draftMutation===entry.mutation)continue;
    if(server?.recovery){
      const copy=copyRecoveredDraft(entry.snapshot);
      result.set(copy.draftId,{...copy,recovery:{...entry,id:copy.draftId,revision:0,ready:false},saveStatus:'Восстановленная копия с этого устройства'});
      continue;
    }
    const revision=server?.draftMutation&&server.draftMutation===entry.priorMutation?server.draftRevision:entry.revision;
    const conflicted=server&&server.draftRevision>revision;
    const work={...entry.snapshot,saveConflict:!!conflicted,draftId:entry.id,draftRevision:revision,recovery:{...entry,revision,ready:false},
      saveStatus:conflicted?'Конфликт версий. Правки сохранены на устройстве.':'Восстановлено с этого устройства'};
    if(server&&server.draftRevision>=revision){
      for(const field of ['cloudId','fragmentCloudId','publicationStatus','evaluationStatus','version','draftMutation'])work[field]=server[field];
    }
    result.set(entry.id,work);
  }
  return [...result.values()];
}
