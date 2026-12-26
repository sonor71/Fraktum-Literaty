/**
 * Keeps small page patches in project/mode order. Existing pages outside a
 * patch retain their identity, so an edit does not copy the whole manuscript.
 */
export function createPageHistory({readContext,apply,onChange,limit=100}){
  let context=null,past=[],future=[],transaction=null;
  function scope(){
    const current=readContext();
    if(current?.key!==context){
      context=current?.key;past=[];future=[];transaction=null;
    }
    return current;
  }
  function record(patch,group){
    const time=Date.now();
    const last=past.at(-1);
    const previousCaret=last?.afterSelection?.text?.selection;
    const nextCaret=patch.beforeSelection?.text?.selection;
    if(group&&last?.group===group&&time-last.time<600&&patch.before.length===1&&last.after.length===1&&last.index===patch.index&&previousCaret?.anchor===nextCaret?.anchor&&previousCaret?.head===nextCaret?.head){
      last.after=patch.after;
      last.afterSelection=patch.afterSelection;
      last.time=time;
    }else{
      past.push({...patch,group,time});
      if(past.length>limit)past.shift();
    }
    future=[];
    onChange(group&&patch.before.length===1&&patch.after.length===1?{pageIndex:patch.index,before:patch.before[0],after:patch.after[0]}:null);
  }
  function travel(source,target,side,current){
    const entry=source.pop();
    if(!entry)return false;
    const other=side==='before'?'after':'before';
    for(const change of entry.changes||[entry])current.pages.splice(change.index,change[other].length,...structuredClone(change[side]));
    if(entry.media)current.work.mediaLibrary=structuredClone(entry.media[side]);
    target.push(entry);
    apply(entry[`${side}Selection`]);
    onChange();
    return true;
  }
  return {
    begin(_label,{selection,group,count=1,media=false}={}){
      const current=scope();
      if(!current||transaction)return;
      transaction={index:current.index,before:structuredClone(current.pages.slice(current.index,current.index+count)),
        beforeSelection:selection||{index:current.index},group,media:media?structuredClone(current.work.mediaLibrary):null};
    },
    commit({count=1,selection}={}){
      const current=scope();
      if(!transaction||!current)return false;
      const {index,before,beforeSelection,group,media}=transaction;
      transaction=null;
      const after=structuredClone(current.pages.slice(index,index+count));
      if(!media&&JSON.stringify(before)===JSON.stringify(after))return false;
      record({index,before,after,media:media?{before:media,after:structuredClone(current.work.mediaLibrary)}:null,beforeSelection,afterSelection:selection||{index:current.index}},group);
      return true;
    },
    cancel(){transaction=null;},
    splice(index,deleteCount,pages,selection){
      const current=scope();
      if(!current)return;
      const before=structuredClone(current.pages.slice(index,index+deleteCount));
      current.pages.splice(index,deleteCount,...pages);
      record({index,before,after:structuredClone(pages),beforeSelection:{index:current.index},afterSelection:selection});
      apply(selection);
    },
    replace(changes,selection){
      const current=scope();
      if(!current)return;
      const patches=changes.map(({index,page})=>{
        const before=[structuredClone(current.pages[index])];
        current.pages[index]=page;
        return {index,before,after:[structuredClone(page)]};
      });
      record({changes:patches,beforeSelection:{index:current.index},afterSelection:selection});
      apply(selection);
    },
    undo(){const current=scope();return !!current&&travel(past,future,'before',current);},
    redo(){const current=scope();return !!current&&travel(future,past,'after',current);}
  };
}
