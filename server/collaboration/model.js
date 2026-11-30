import * as Y from 'yjs';
import {prosemirrorJSONToYDoc,yXmlFragmentToProsemirrorJSON,initProseMirrorDoc,relativePositionToAbsolutePosition,updateYFragment} from '@tiptap/y-tiptap';
import {Selection} from '@tiptap/pm/state';
import {Transform} from '@tiptap/pm/transform';
import {Fragment} from '@tiptap/pm/model';
import {studioTextSchema} from '../../src/editor/RichText.js';

export const fragmentName='content';
export const stateLimit=8*1024*1024;

export function writable(role){
  return !role?.paused&&['owner','coauthor','editor'].includes(role?.role);
}

function collectAssets(doc){
  const paths=new Set();
  doc.descendants(node=>{
    if(node.type.name==='inlineIllustration')paths.add(node.attrs.media?.assetPath);
  });
  return paths;
}

export function roomLayout(base,changes=[]){
  const layout={title:base.title,cover:base.cover,editorMode:base.editorMode,textStyles:base.textStyles};
  const blocks=new Map(),images=new Map();
  const geometry=new Map(changes.map(entry=>[entry.object_id,entry]));
  for(const mode of ['documentPages','bookPages']){
    layout[mode]=(base[mode]||[]).map(page=>({
      ...page,html:undefined,canvas:{...page.canvas,objects:(page.canvas?.objects||[]).map(object=>{
        const block=JSON.stringify([mode,page.id,object.id]);
        if(object.type==='image'){
          if(block.length>512||images.has(block))throw new Error('Invalid illustration identity');
          images.set(block,{locked:!!object.locked});
          const edited=geometry.get(block);
          return {...object,...edited?.geometry,collaborationGeometryRevision:Number(edited?.revision||0),collaborationImage:block};
        }
        if(object.type!=='text')return object;
        if(block.length>512||blocks.has(block))throw new Error('Invalid manuscript identity');
        blocks.set(block,{source:object.textDocument?.doc,locked:!!object.locked});
        const {textDocument,html,plainText,...attributes}=object;
        return {...attributes,collaborationBlock:block};
      })}
    }));
  }
  return {layout,blocks,images};
}

export function seedBlock(block){
  const node=studioTextSchema.nodeFromJSON(block.source);
  node.check();
  if(node.type!==studioTextSchema.topNodeType)throw new Error('Invalid draft text');
  return prosemirrorJSONToYDoc(studioTextSchema,node.toJSON(),fragmentName);
}

export function openBlock(checkpoint,deltas=[]){
  const doc=new Y.Doc();
  doc.getXmlFragment(fragmentName);
  Y.applyUpdate(doc,checkpoint);
  for(const {delta} of deltas)Y.applyUpdate(doc,delta);
  return doc;
}

function checkMarkup(node,assets){
  if(node.type.name==='inlineIllustration'){
    const media=node.attrs.media;
    if(!media?.assetPath||!assets.has(media.assetPath)||media.url!=='/__lit_work_asset__/'+media.assetPath){
      throw new Error('Inline asset unavailable');
    }
  }
  for(const mark of node.marks){
    if(mark.type.name==='link'&&(!/^(?:https?:\/\/|\/(?!\/))[^\s\\]*$/i.test(mark.attrs.href||'')||mark.attrs.href.length>4096)){
      throw new Error('Invalid link');
    }
  }
  for(const value of Object.values(node.attrs)){
    if(typeof value==='string'&&value.length>12_000)throw new Error('Oversized attribute');
  }
}

export function checkBlock(doc,seed){
  if(doc.share.size!==1||doc.store.pendingStructs||doc.store.pendingDs)throw new Error('Unexpected document state');
  const fragment=doc.getXmlFragment(fragmentName);
  let visited=0;
  function checkNodes(parent,depth){
    if(depth>48)throw new Error('Text nesting is too deep');
    for(const node of parent.toArray()){
      if(++visited>100_000)throw new Error('Oversized text block');
      if(node instanceof Y.XmlElement)checkNodes(node,depth+1);
      else if(!(node instanceof Y.XmlText)||node.toDelta().some(part=>typeof part.insert!=='string')){
        throw new Error('Unsupported text content');
      }
    }
  }
  checkNodes(fragment,0);
  const model=studioTextSchema.nodeFromJSON(yXmlFragmentToProsemirrorJSON(fragment));
  model.check();
  if(model.type!==studioTextSchema.topNodeType)throw new Error('Invalid text block');
  const source=studioTextSchema.nodeFromJSON(seed.source);
  const assets=collectAssets(source);
  model.descendants(node=>checkMarkup(node,assets));
  const state=Y.encodeStateAsUpdate(doc);
  if(state.length>stateLimit)throw new Error('Text block exceeds storage budget');
  return state;
}

const bound=(input,min,max)=>typeof input==='number'&&Number.isFinite(input)&&input>=min&&input<=max;
export function imageGeometry(input){
  if(!input||!bound(input.x,0,760)||!bound(input.y,0,1080)||!bound(input.w,10,760)||!bound(input.h,10,1080)||
     input.x+input.w>760||input.y+input.h>1080||!bound(input.rotation,-180,180)||!bound(input.opacity,0,1)||
     !Number.isInteger(input.z)||!bound(input.z,-10000,10000)||!['normal','behind','above'].includes(input.stack)){
    throw new Error('Invalid image geometry');
  }
  const {x,y,w,h,z,rotation,opacity,stack}=input;
  return {x,y,w,h,z,rotation,opacity,stack};
}

export function snapshotDocument(doc){
  const model=studioTextSchema.nodeFromJSON(yXmlFragmentToProsemirrorJSON(doc.getXmlFragment(fragmentName)));
  model.check();
  return {version:1,doc:model.toJSON()};
}

export function anchoredRange(y,anchor,head){
  const fragment=y.getXmlFragment(fragmentName);
  const {doc,meta,mapping}=initProseMirrorDoc(fragment,studioTextSchema);
  const resolve=position=>relativePositionToAbsolutePosition(y,fragment,Y.decodeRelativePosition(position),mapping);
  const start=resolve(anchor),end=resolve(head);
  if(!Number.isInteger(start)||!Number.isInteger(end)||start===end||start<0||end<0||Math.max(start,end)>doc.content.size)return null;
  const left=doc.resolve(Math.min(start,end)),right=doc.resolve(Math.max(start,end));
  const from=left.parent.isTextblock?left.pos:Selection.near(left,1).from;
  const to=right.parent.isTextblock?right.pos:Selection.near(right,-1).to;
  if(from>=to)return null;
  const sameTextblock=doc.resolve(from).sameParent(doc.resolve(to))&&doc.resolve(from).parent.isTextblock;
  const quote=doc.textBetween(from,to,'\n','\uFFFC');
  return {doc,meta,fragment,from,to,quote,sameTextblock};
}

export function replaceAnchoredText(y,range,text){
  const marks=range.doc.resolve(range.from).marks();
  const change=new Transform(range.doc).replaceWith(range.from,range.to,text?studioTextSchema.text(text,marks):Fragment.empty);
  const before=Y.encodeStateVector(y);
  y.transact(()=>updateYFragment(y,range.fragment,change.doc,range.meta));
  return Y.encodeStateAsUpdate(y,before);
}
