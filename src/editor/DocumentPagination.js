import {Fragment} from '@tiptap/pm/model';
import {splitBlock,mergeBlockSlices,mapBlockPosition} from './BlockPagination.js';

const WRAP_SPACE=/\s/u;

/**
 * Projects the currently edited body to pages using the laid-out line boxes.
 * Slices use ProseMirror positions, so characters, inline nodes and marks move
 * together. Tables and lists split only at schema-valid boundaries.
 */
export function paginateBody(editor){
  const {view,state:{doc,selection}}=editor;
  const rect=view.dom.getBoundingClientRect();
  const scale=rect.height/view.dom.offsetHeight;
  if(!scale||view.composing)return null;
  const style=getComputedStyle(view.dom);
  const overflowRatio=Number(view.dom.closest('.page-composition')?.dataset.sheetOverflow)||1;
  const available=rect.height/overflowRatio-(parseFloat(style.paddingTop)+parseFloat(style.paddingBottom))*scale;
  if(available<=0)return null;
  const pages=[],breaks=[],overflow=[];
  let oversized=1;
  let chunks=[],origin=rect.top+(parseFloat(style.paddingTop)-view.dom.scrollTop)*scale,previousBottom=origin;
  let selectedPage=0,selectedRange=null,localSize=0;
  function finish(kind='block'){
    const content=chunks.length?Fragment.fromArray(chunks):Fragment.from(doc.type.schema.nodes.paragraph.create());
    pages.push(doc.type.createChecked(doc.attrs,content));
    breaks.push(kind);
    overflow.push(oversized);oversized=1;
    chunks=[];localSize=0;
  }
  function append(node,originalStart,originalEnd,inline=false){
    if(selection.head>=originalStart&&selection.head<=originalEnd){
      selectedPage=pages.length;
      const translate=pos=>localSize+(inline?1:0)+Math.max(0,Math.min(originalEnd-originalStart,pos-originalStart));
      selectedRange={head:translate(selection.head),anchor:translate(selection.anchor)};
    }
    chunks.push(node);localSize+=node.nodeSize;
  }
  doc.forEach((node,pos)=>{
    if(node.type.name==='pageBreak'){
      if(chunks.length)finish('explicit');
      origin=previousBottom;
      if(selection.head>=pos&&selection.head<=pos+1){selectedPage=pages.length;selectedRange={head:1,anchor:1};}
      return;
    }
    const element=view.nodeDOM(pos);
    const bounds=element?.getBoundingClientRect?.();
    if(!bounds){
      append(node,pos,pos+node.nodeSize);
      return;
    }
    if(bounds.bottom<=origin+available+1){
      append(node,pos,pos+node.nodeSize);
      previousBottom=bounds.bottom;
      return;
    }
    const parts=splitBlock(node,pos,view);
    if(parts.length>1){
      let batch=null;
      const commitBatch=()=>{
        if(!batch)return;
        if(selection.head>=batch.from&&selection.head<=batch.to){
          selectedPage=pages.length;
          selectedRange={head:mapBlockPosition(batch,selection.head,localSize),
            anchor:mapBlockPosition(batch,selection.anchor,localSize)};
        }
        chunks.push(batch.node);localSize+=batch.node.nodeSize;
        oversized=Math.max(oversized,Math.ceil((batch.bottom-origin+3)/available*1000)/1000);
        batch=null;
      };
      for(const part of parts){
        if(part.bottom>origin+available+1&&(batch||chunks.length)){
          commitBatch();
          finish('block');
          origin=part.top;
        }
        const merged=batch&&mergeBlockSlices(batch,part);
        if(batch&&!merged)commitBatch();
        batch=merged||part;
      }
      commitBatch();
      previousBottom=bounds.bottom;
      return;
    }
    if(!node.isTextblock||node.content.size<2||node.type.name==='heading'){
      if(chunks.length){finish();origin=bounds.top;}
      append(node,pos,pos+node.nodeSize);
      if(bounds.bottom>origin+available+1)oversized=Math.max(oversized,Math.ceil((bounds.bottom-origin+3)/available*1000)/1000);
      previousBottom=bounds.bottom;
      return;
    }
    let start=0;
    while(bounds.bottom>origin+available+1&&start<node.content.size){
      let low=start,high=node.content.size;
      while(low<high){
        const middle=Math.ceil((low+high)/2);
        if(view.coordsAtPos(pos+1+middle,-1).bottom<=origin+available+1)low=middle;
        else high=middle-1;
      }
      if(low<=start){
        if(!chunks.length)break;
        finish();
        origin=view.coordsAtPos(pos+1+start,1).top;
        continue;
      }
      let end=low;
      // At a wrapping boundary the next page starts with a complete word.
      while(end>start&&end>low-40&&!WRAP_SPACE.test(node.textBetween(end-1,end,'','\uFFFC')))end--;
      if(end<=start||end<=low-40)end=low;
      const textBeforeCut=node.textBetween(Math.max(0,end-1),end);
      if(/[\uD800-\uDBFF]$/.test(textBeforeCut)&&end>start+1)end--;
      if(end>=node.content.size)break;
      append(node.cut(start,end),pos+1+start,pos+1+end,true);
      finish('paragraph');
      start=end;
      origin=view.coordsAtPos(pos+1+start,1).top;
    }
    append(node.cut(start),pos+1+start,pos+node.nodeSize-1,true);
    previousBottom=bounds.bottom;
  });
  finish();
  if(pages.length<2&&overflow[0]===1)return null;
  return {pages,overflow,breaks:breaks.slice(0,-1),selectedPage,selection:selectedRange||{anchor:1,head:1}};
}
