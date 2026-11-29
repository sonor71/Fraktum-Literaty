import {diffLines} from 'diff';

export function compareManuscripts(older,newer){
  const oldText=String(older||''),newText=String(newer||'');
  if(oldText===newText)return {changed:false,changes:[]};
  const result=diffLines(oldText,newText,{timeout:250,maxEditLength:8000});
  if(result)return {changed:true,changes:result.filter(item=>item.added||item.removed).map(item=>({kind:item.added?'added':'removed',text:item.value}))};
  return {changed:true,truncated:true,changes:[]};
}
