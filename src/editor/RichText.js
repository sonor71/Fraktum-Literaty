import {Editor,Extension,Mark,Node,mergeAttributes,getMarkRange,getSchema} from '@tiptap/core';
import {StarterKit} from '@tiptap/starter-kit';
import * as Y from 'yjs';
import Collaboration from '@tiptap/extension-collaboration';
import {absolutePositionToRelativePosition,relativePositionToAbsolutePosition,ySyncPluginKey,yUndoPluginKey} from '@tiptap/y-tiptap';
import {collaborationFragment,encodeCollaborationBytes,decodeCollaborationBytes} from './CollaborationClient.js';
export {createCollaborationClient,collaborationRecovery} from './CollaborationClient.js';
import {TableKit} from '@tiptap/extension-table';
import {DOMParser,DOMSerializer,Fragment} from '@tiptap/pm/model';
import {Transform} from '@tiptap/pm/transform';
import {Plugin,PluginKey,TextSelection} from '@tiptap/pm/state';
import {Decoration,DecorationSet} from '@tiptap/pm/view';
export {paginateBody} from './DocumentPagination.js';
import {normalizeMediaObject} from './MediaModel.js';
import {workAssetPath} from './WorkAsset.js';
import {sanitizeHtml} from '../security/SanitizeHtml.js';

const exclusionKey=new PluginKey('canvasTextExclusions');
const CanvasExclusions=Extension.create({
  name:'canvasTextExclusions',
  addProseMirrorPlugins(){
    return [new Plugin({
      key:exclusionKey,
      state:{
        init:()=>[],
        apply: (transaction,previous)=>transaction.getMeta(exclusionKey)??previous
      },
      props:{
        decorations(state){
          const widgets=exclusionKey.getState(state).map(({className,style})=>
            Decoration.widget(0,()=>{
              const element=document.createElement('span');
              element.className=className;
              element.style.cssText=style;
              return element;
            },{side:-1,key:style})
          );
          return DecorationSet.create(state.doc,widgets);
        }
      }
    })];
  }
});

const textProperties={fontFamily:'font-family',fontSize:'font-size',color:'color',backgroundColor:'background-color'};
const paragraphProperties={textAlign:'text-align',lineHeight:'line-height',marginBottom:'margin-bottom',textIndent:'text-indent',paddingLeft:'padding-left',marginLeft:'margin-left',marginRight:'margin-right'};
const pixelSize=/^(?:[1-9]\d?(?:\.\d+)?|100)px$/;
const CSS_VALUE=/^[\w\s#.,%()/'"-]+$/;

function styleAttributes(properties){
  return Object.fromEntries(Object.entries(properties).map(([name,property])=>[name,{
    default:null,
    parseHTML:element=>element.style.getPropertyValue(property)||null,
    renderHTML:attributes=>{
      const value=attributes[name];
      if(typeof value!=='string'||!CSS_VALUE.test(value))return {};
      if(name==='fontSize'&&pixelSize.test(value)){
        return {style:`${property}: calc(${parseFloat(value)} * .131579cqw)`, 'data-studio-size':value};
      }
      return {style:`${property}: ${value}`};
    }
  }]));
}

const TextAppearance=Mark.create({
  name:'textAppearance',
  addAttributes(){
    const attributes=styleAttributes(textProperties);
    attributes.fontSize.parseHTML=element=>element.dataset.studioSize||element.style.fontSize||null;
    return attributes;
  },
  parseHTML(){
    return [{tag:'span[style]',getAttrs:element=>Object.values(textProperties).some(property=>element.style.getPropertyValue(property))?{}:false},
      {tag:'font',getAttrs:element=>({fontFamily:element.face||null,color:element.color||null,
        fontSize:element.style.fontSize||[null,'10px','13px','16px','18px','24px','32px','48px'][Number(element.size)]||null})}];
  },
  renderHTML({HTMLAttributes}){return ['span',HTMLAttributes,0];}
});

const ParagraphAppearance=Extension.create({
  name:'paragraphAppearance',
  addGlobalAttributes(){
    return [{types:['paragraph','heading','blockquote'],attributes:{...styleAttributes(paragraphProperties),studioStyle:{default:null,parseHTML:element=>element.dataset.studioStyle||null,
      renderHTML:attrs=>/^[a-z][a-z0-9-]{0,50}$/.test(attrs.studioStyle||'')?{'data-studio-style':attrs.studioStyle}:{}}}}];
  }
});

const PageBreak=Node.create({
  name:'pageBreak',group:'block',atom:true,selectable:true,
  parseHTML:()=>[{tag:'div[data-studio-break]'}],
  renderHTML:()=>['div',{'data-studio-break':'','aria-label':'Разрыв страницы'}]
});

const Footnote=Node.create({
  name:'footnote',group:'inline',inline:true,atom:true,
  addAttributes(){
    return {text:{
      default:'',
      parseHTML:element=>element.getAttribute('data-studio-note')||'',
      renderHTML:attrs=>({'data-studio-note':attrs.text,title:attrs.text})
    }};
  },
  parseHTML:()=>[{tag:'sup[data-studio-note]'}],
  renderHTML:({HTMLAttributes})=>['sup',mergeAttributes(HTMLAttributes,{'aria-label':'Сноска'}),'⁎']
});

const InlineIllustration=Node.create({
  name:'inlineIllustration',group:'inline',inline:true,atom:true,draggable:true,
  addAttributes(){return {media:{default:null,rendered:false}};},
  parseHTML(){
    return [{tag:'img[data-studio-owned-image]',getAttrs:element=>{
      const path=element.dataset.studioOwnedImage;
      if(!/^[\w-]+(?:\/[\w.-]+)+$/.test(path))return false;
      return {media:normalizeMediaObject({assetPath:path,layoutMode:'inline',alt:element.getAttribute('alt')})};
    }}];
  },
  renderHTML({node}){
    const media=node.attrs.media||{};
    const path=workAssetPath(media.url||'');
    const attrs={alt:String(media.alt||''),class:'studio-inline-image',draggable:'false'};
    if(path&&path===media.assetPath)attrs['data-work-asset']=path;
    else if(/^(https?:\/\/|\/(?!\/))/i.test(media.url||''))attrs.src=media.url;
    return ['img',attrs];
  }
});

export function insertInlineIllustration(editor,asset){
  if(!editor?.isEditable)return false;
  const media=normalizeMediaObject({...asset,layoutMode:'inline',alt:asset.name},'');
  return editor.chain().focus().insertContent({type:'inlineIllustration',attrs:{media}}).run();
}

export function hasSelectedIllustration(editor){
  return editor?.isEditable&&editor.state.selection.node?.type.name==='inlineIllustration';
}

export function removeSelectedIllustration(editor){
  return hasSelectedIllustration(editor)&&editor.chain().focus().deleteSelection().run();
}

const extensions=()=>[
  StarterKit.configure({link:{openOnClick:false,defaultProtocol:'https',protocols:['http','https'],isAllowedUri:url=>/^(?:https?:\/\/|\/(?!\/))/i.test(url)},undoRedo:false,trailingNode:false}),
  TableKit,TextAppearance,ParagraphAppearance,PageBreak,Footnote,InlineIllustration,CanvasExclusions
];
export const studioTextSchema=getSchema(extensions());
const schema=studioTextSchema;

function legacyDocument(html,assets){
  const template=document.createElement('template');
  template.innerHTML=sanitizeHtml(html,{studio:true});
  for(const element of template.content.querySelectorAll('img,figure'))element.remove();
  if(assets)for(const placeholder of template.content.querySelectorAll('[data-studio-import-image]')){
    const asset=assets.get(placeholder.dataset.studioImportImage);
    if(!asset){placeholder.remove();continue;}
    const image=document.createElement('img');
    image.dataset.studioOwnedImage=asset.storagePath;
    image.alt=placeholder.getAttribute('title')||asset.name||'';
    placeholder.replaceWith(image);
  }
  for(const div of template.content.querySelectorAll('div:not([data-studio-break])')){
    if([...div.children].some(child=>/^(P|DIV|H[1-6]|UL|OL|TABLE|BLOCKQUOTE)$/.test(child.tagName)))continue;
    const paragraph=document.createElement('p');
    if(div.getAttribute('style'))paragraph.setAttribute('style',div.getAttribute('style'));
    paragraph.append(...div.childNodes);
    div.replaceWith(paragraph);
  }
  for(const block of template.content.querySelectorAll('p,h1,h2,h3,h4,h5,h6')){
    if(block.childNodes.length===1&&block.firstChild.nodeName==='BR')block.firstChild.remove();
  }
  return DOMParser.fromSchema(schema).parse(template.content);
}

export function readImportedDocument(html,assets){return legacyDocument(html,assets);}

export function readTextDocument(object){
  if(object?.textDocument?.version===1){
    try{
      const doc=schema.nodeFromJSON(object.textDocument.doc);
      doc.check();
      if(doc.type===schema.topNodeType)return doc;
    }catch{/* Keep the HTML projection available if a newer client wrote the JSON. */}
  }
  return legacyDocument(object?.html);
}

export function joinTextDocuments(left,right,joinParagraph){
  const last=left.lastChild,first=right.firstChild;
  if(joinParagraph&&last?.isTextblock&&first?.isTextblock&&last.sameMarkup(first)){
    const joined=last.copy(last.content.append(first.content));
    const before=left.content.cut(0,left.content.size-last.nodeSize);
    const after=right.content.cut(first.nodeSize);
    return left.copy(before.append(Fragment.from(joined)).append(after));
  }
  if(left.childCount===1&&!last.content.size&&last.type.name==='paragraph')return left.copy(right.content);
  return left.copy(left.content.append(right.content));
}

export function updateTextDocument(editor,doc,selection){
  const {view,state}=editor;
  const transaction=state.tr.replaceWith(0,state.doc.content.size,doc.content).setMeta('preventUpdate',true);
  const clamp=pos=>Math.max(0,Math.min(transaction.doc.content.size,pos));
  const anchor=transaction.doc.resolve(clamp(selection.anchor??1));
  const head=transaction.doc.resolve(clamp(selection.head??selection.anchor??1));
  view.dispatch(transaction.setSelection(TextSelection.between(anchor,head)));
}

export function textSnapshot(doc){
  const container=document.createElement('div');
  container.append(DOMSerializer.fromSchema(schema).serializeFragment(doc.content));
  return {textDocument:{version:1,doc:doc.toJSON()},html:container.innerHTML,plainText:doc.textBetween(0,doc.content.size,'\n',node=>node.type.name==='footnote'?node.attrs.text:'')};
}

const peersKey=new PluginKey('collaborationPeers');
const collaborationUndo=new WeakMap();
const CollaborationPeers=Extension.create({
  name:'collaborationPeers',
  addProseMirrorPlugins(){
    return [new Plugin({
      key:peersKey,
      state:{init:()=>[],apply:(tr,peers)=>tr.getMeta(peersKey)||peers},
      props:{decorations(state){
        const sync=ySyncPluginKey.getState(state);
        if(!sync)return null;
        const resolve=value=>relativePositionToAbsolutePosition(sync.doc,sync.type,
          Y.decodeRelativePosition(decodeCollaborationBytes(value)),sync.binding.mapping);
        const decorations=[];
        for(const peer of peersKey.getState(state)){
          let anchor,head;
          try{anchor=resolve(peer.cursor.anchor);head=resolve(peer.cursor.head);}catch{continue;}
          if(!Number.isInteger(anchor)||!Number.isInteger(head)||anchor<0||head<0||Math.max(anchor,head)>state.doc.content.size)continue;
          if(anchor!==head)decorations.push(Decoration.inline(Math.min(anchor,head),Math.max(anchor,head),{
            class:'studio-collab-selection',style:`--peer-color:${peer.color}`
          }));
          decorations.push(Decoration.widget(head,()=>{
            const caret=document.createElement('span');
            caret.className='studio-collab-caret';caret.style.setProperty('--peer-color',peer.color);
            caret.dataset.peer=peer.name;caret.setAttribute('aria-hidden','true');
            return caret;
          },{key:peer.id,side:-1}));
        }
        return DecorationSet.create(state.doc,decorations);
      }}
    })];
  }
});

export function collaborationSelection(editor){
  const {state}=editor;
  const sync=ySyncPluginKey.getState(state);
  if(!sync)return null;
  const encode=pos=>encodeCollaborationBytes(Y.encodeRelativePosition(absolutePositionToRelativePosition(pos,sync.type,sync.binding.mapping)));
  return {anchor:encode(state.selection.anchor),head:encode(state.selection.head)};
}

export function collaborationQuote(editor,selection){
  const sync=ySyncPluginKey.getState(editor.state);
  if(!sync)return null;
  const resolve=value=>relativePositionToAbsolutePosition(sync.doc,sync.type,
    Y.decodeRelativePosition(decodeCollaborationBytes(value)),sync.binding.mapping);
  try{
    const from=resolve(selection.anchor),to=resolve(selection.head);
    if(!Number.isInteger(from)||!Number.isInteger(to)||from===to)return null;
    return editor.state.doc.textBetween(Math.min(from,to),Math.max(from,to),'\n','\uFFFC');
  }catch{return null;}
}

export function showCollaborationPeers(editor,peers){
  editor.view.dispatch(editor.state.tr.setMeta(peersKey,peers).setMeta('addToHistory',false));
}

export function mountRichText(frame,object,{onChange,onFocus,onSelection,save,invalidPaste,initialSelection,history,collaboration}){
  let mounted=false;
  const editor=new Editor({
    element:frame,injectCSS:false,
    extensions:collaboration?[...extensions(),Collaboration.configure({document:collaboration.doc,field:collaborationFragment,
      yUndoOptions:{undoManager:collaborationUndo.get(collaboration.doc)}}),CollaborationPeers]:extensions(),
    ...(collaboration?{}:{content:readTextDocument(object).toJSON()}),
    editable:!object.locked&&(!collaboration||collaboration.editable),
    editorProps:{
      attributes:{class:'canvas-text-content',spellcheck:'true','aria-label':'Текст страницы'},
      transformPastedHTML:html=>{
        const template=document.createElement('template');
        template.innerHTML=sanitizeHtml(html,{studio:true});
        const media=template.content.querySelectorAll('img,figure');
        if(media.length)invalidPaste();
        media.forEach(el=>el.remove());
        return template.innerHTML;
      },
      handleDOMEvents:{
        beforeinput:(_view,event)=>{
          if(collaboration&&event.inputType==='insertText'&&event.data)collaboration.capture(event.data);
          return false;
        },
        paste:(_view,event)=>{
          if(![...event.clipboardData?.files||[]].some(file=>file.type.startsWith('image/')))return false;
          // The canvas owns image upload, including project and page ownership.
          event.preventDefault();
          return true;
        },
        keydown:(_view,event)=>{
          if(!(event.ctrlKey||event.metaKey))return false;
          const key=event.key.toLowerCase();
          if(key==='s'){
            event.preventDefault();save();return true;
          }
          if(key==='z'||key==='y'){
            event.preventDefault();
            const step=key==='y'||event.shiftKey?'redo':'undo';
            if(collaboration){if(editor.isEditable)editor.commands[step]();}else history(step);
            return true;
          }
          return false;
        }
      }
    },
    onBeforeTransaction:({editor:current,transaction})=>{if(transaction.docChanged)transaction.setMeta('studioSelectionBefore',current.state.selection.toJSON());},
    onUpdate:({editor:current,transaction})=>{if(mounted)onChange(current,transaction);},
    onFocus:({editor:current})=>onFocus(current),
    onSelectionUpdate:({editor:current})=>onSelection(current)
  });
  if(collaboration)collaborationUndo.set(collaboration.doc,yUndoPluginKey.getState(editor.state).undoManager);
  if(frame.dataset.textStyle)editor.view.dom.style.cssText=frame.dataset.textStyle;
  if(initialSelection)focusText(editor,initialSelection);
  mounted=true;
  return editor;
}

export function focusText(editor,{anchor,head=anchor}){
  const {doc,tr}=editor.state;
  const clamp=pos=>Math.max(0,Math.min(doc.content.size,pos));
  editor.view.dispatch(tr.setSelection(TextSelection.between(doc.resolve(clamp(anchor)),doc.resolve(clamp(head)))).setMeta('preventUpdate',true));
  editor.view.focus();
}

export function setTextExclusions(editor,widgets){
  const previous=exclusionKey.getState(editor.state);
  if(previous.length===widgets.length&&previous.every((widget,index)=>widget.style===widgets[index].style))return;
  editor.view.dispatch(editor.state.tr.setMeta(exclusionKey,widgets).setMeta('addToHistory',false));
}

const toggleCommands={bold:'toggleBold',italic:'toggleItalic',underline:'toggleUnderline',strikeThrough:'toggleStrike',
  insertUnorderedList:'toggleBulletList',insertOrderedList:'toggleOrderedList',horizontalRule:'setHorizontalRule',
  addRow:'addRowAfter',addColumn:'addColumnAfter',deleteRow:'deleteRow',deleteColumn:'deleteColumn',deleteTable:'deleteTable',
  };
const alignment={justifyLeft:'left',justifyCenter:'center',justifyRight:'right',justifyFull:'justify'};

function setParagraphStyle(editor,attribute,value){
  const {state,view}=editor;
  const {from,to}=state.selection;
  const transaction=state.tr;
  state.doc.nodesBetween(from,to,(node,pos)=>{
    if(Object.hasOwn(node.attrs,attribute)){
      transaction.setNodeMarkup(pos,undefined,{...node.attrs,[attribute]:value});
    }
  });
  if(transaction.docChanged)view.dispatch(transaction);
  return true;
}

function setTextStyle(editor,tool,value){
  const {state,view}=editor;
  const mark=state.schema.marks.textAppearance;
  const {from,to,empty,$from}=state.selection;
  const transaction=state.tr;
  if(empty){
    const marks=state.storedMarks||$from.marks();
    transaction.addStoredMark(mark.create({...mark.isInSet(marks)?.attrs,[tool]:value}));
  }else{
    state.doc.nodesBetween(from,to,(node,pos)=>{
      if(!node.isText)return;
      const start=Math.max(from,pos),end=Math.min(to,pos+node.nodeSize);
      transaction.removeMark(start,end,mark).addMark(start,end,mark.create({...mark.isInSet(node.marks)?.attrs,[tool]:value}));
    });
  }
  view.dispatch(transaction);
  return true;
}

export function runTextCommand(editor,command,value){
  if(!editor?.isEditable)return false;
  if(toggleCommands[command])return editor.chain().focus()[toggleCommands[command]]().run();
  if(alignment[command]){
    editor.view.focus();
    return setParagraphStyle(editor,'textAlign',alignment[command]);
  }
  const chain=editor.chain().focus();
  switch(command){
    case 'removeFormat':return chain.unsetAllMarks().clearNodes().run();
    case 'createLink':return /^https?:\/\//i.test(value)&&chain.extendMarkRange('link').setLink({href:value}).run();
    case 'removeLink':return chain.extendMarkRange('link').unsetLink().run();
    case 'insertTable':return chain.insertTable({rows:3,cols:3,withHeaderRow:true}).run();
    case 'footnote':return chain.insertContent({type:'footnote',attrs:{text:value}}).run();
    case 'pageBreak':return chain.insertContent({type:'pageBreak'}).run();
    case 'indent':
    case 'outdent':{
      if(editor.isActive('listItem'))return chain[command==='indent'?'sinkListItem':'liftListItem']('listItem').run();
      const current=parseFloat(editor.state.selection.$from.parent.attrs.textIndent)||0;
      editor.view.focus();
      return setParagraphStyle(editor,'textIndent',`${Math.max(0,Math.min(180,current+(command==='indent'?24:-24)))}px`);
    }
    default:return false;
  }
}

export function applyTextTool(editor,tool,value){
  if(!editor?.isEditable)return false;
  editor.view.focus();
  if(Object.hasOwn(textProperties,tool))return setTextStyle(editor,tool,tool==='fontSize'?`${Number(value)}px`:value);
  if(tool==='studioStyle')return setParagraphStyle(editor,tool,value);
  if(Object.hasOwn(paragraphProperties,tool))return setParagraphStyle(editor,tool,tool==='marginBottom'?`${Number(value)}em`:value);
  if(tool==='block'){
    if(value==='BLOCKQUOTE')return editor.commands.toggleBlockquote();
    if(value==='P')return editor.commands.setParagraph();
    if(/^H[1-6]$/.test(value))return editor.commands.setHeading({level:Number(value[1])});
  }
  return false;
}

export function textTools(editor){
  const {$from}=editor.state.selection;
  const marks=editor.state.storedMarks||$from.marks();
  const style=editor.state.schema.marks.textAppearance.isInSet(marks)?.attrs||{};
  const link=getMarkRange($from,editor.state.schema.marks.link);
  return {...style,fontSize:parseFloat(style.fontSize),lineHeight:$from.parent.attrs.lineHeight,
    marginBottom:parseFloat($from.parent.attrs.marginBottom),block:editor.isActive('blockquote')?'BLOCKQUOTE':$from.parent.type.name==='heading'?`H${$from.parent.attrs.level}`:'P',
    bold:editor.isActive('bold'),italic:editor.isActive('italic'),underline:editor.isActive('underline'),strikeThrough:editor.isActive('strike'),link};
}

export function findText(doc,needle){
  const matches=[];
  if(!needle)return matches;
  doc.descendants((node,pos)=>{
    if(!node.isTextblock)return;
    let segment='',offset=0;
    const scan=()=>{
      for(let from=segment.indexOf(needle);from!==-1;from=segment.indexOf(needle,from+needle.length)){
        matches.push({from:pos+1+offset+from,to:pos+1+offset+from+needle.length});
      }
      segment='';
    };
    node.forEach((child,index)=>{
      if(!child.isText){scan();return;}
      if(!segment)offset=index;
      segment+=child.text;
    });
    scan();
  });
  return matches;
}

export function replaceDocumentText(doc,needle,replacement){
  const matches=findText(doc,needle);
  if(!matches.length)return null;
  const change=new Transform(doc);
  for(const {from,to} of matches.reverse()){
    const marks=doc.resolve(from).nodeAfter?.marks||[];
    if(replacement)change.replaceWith(from,to,doc.type.schema.text(replacement,marks));
    else change.delete(from,to);
  }
  return {doc:change.doc,count:matches.length};
}
