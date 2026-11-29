const ALLOWED_TAGS=new Set(['P','BR','DIV','SPAN','STRONG','B','EM','I','U','S','H1','H2','H3','UL','OL','LI','BLOCKQUOTE','A','FIGURE','FIGCAPTION','IMG']);
const SAFE_STYLE=new Set(['font-family','font-size','line-height','color','background-color','text-align','width','max-width','margin','margin-left','margin-right','float','shape-outside','object-fit','object-position']);
export function safeUrl(value,{image=false}={}){const raw=String(value||'').trim();if(!raw)return '';if(image&&raw.startsWith('blob:'))return raw;try{const url=new URL(raw,location.origin);if(!['http:','https:'].includes(url.protocol))return '';return url.href;}catch{return '';}}
function cleanStyle(value,studio){return String(value||'').split(';').map(rule=>rule.split(':')).filter(([property,...parts])=>(SAFE_STYLE.has(property?.trim().toLowerCase())||(studio&&STUDIO_STYLE.has(property?.trim().toLowerCase())))&&parts.length&& !/url\s*\(|expression\s*\(|javascript:/i.test(parts.join(':'))).map(([property,...parts])=>`${property.trim()}:${parts.join(':').trim()}`).join(';');}
const STUDIO_TAGS=new Set(['H4','H5','H6','TABLE','TBODY','THEAD','TFOOT','TR','TD','TH','COLGROUP','COL','HR','SUP','FONT','DEL','STRIKE','MARK','PRE','CODE']);
const STUDIO_STYLE=new Set(['margin-bottom','padding-left','text-indent','min-width','height','text-decoration','font-weight','font-style']);
const DROP_TAGS=new Set(['SCRIPT','STYLE','IFRAME','OBJECT','EMBED','SVG','MATH','TEMPLATE','NOSCRIPT']);
const STUDIO_ATTRIBUTES={
  IMG:['data-work-asset'], DIV:['data-studio-break','aria-label'], SUP:['data-studio-note','aria-label'], SPAN:['data-studio-size','data-studio-import-image'],
  TD:['colspan','rowspan','colwidth','data-colwidth'], TH:['colspan','rowspan','colwidth','data-colwidth'],
  COL:['width'], OL:['start','type'], FONT:['face','size','color']
};
export function sanitizeHtml(html,{studio=false}={}){
  const template=document.createElement('template');template.innerHTML=String(html||'');const nodes=[...template.content.querySelectorAll('*')];
  for(const node of nodes){if(DROP_TAGS.has(node.tagName.toUpperCase())||node.namespaceURI!=='http://www.w3.org/1999/xhtml'){node.remove();continue;}if(!ALLOWED_TAGS.has(node.tagName)&&!(studio&&STUDIO_TAGS.has(node.tagName))){node.replaceWith(...node.childNodes);continue;}for(const attribute of [...node.attributes]){const name=attribute.name.toLowerCase();if(name.startsWith('on')||(!['href','src','alt','title','class','style'].includes(name)&&!(studio&&(STUDIO_ATTRIBUTES[node.tagName]?.includes(name)||name==='data-studio-style'&&/^(?:P|H[1-6]|BLOCKQUOTE)$/.test(node.tagName)&&/^[a-z][a-z0-9-]{0,50}$/.test(attribute.value)))))node.removeAttribute(attribute.name);}
    if(node.hasAttribute('data-work-asset')&&!/^[\w-]+(?:\/[\w.-]+)+$/.test(node.getAttribute('data-work-asset')))node.removeAttribute('data-work-asset');
    if(node.hasAttribute('href')){const value=safeUrl(node.getAttribute('href'));if(value){node.setAttribute('href',value);node.setAttribute('rel','noopener noreferrer');}else node.removeAttribute('href');}
    if(node.hasAttribute('src')){const value=safeUrl(node.getAttribute('src'),{image:true});if(value)node.setAttribute('src',value);else node.removeAttribute('src');}
    if(node.hasAttribute('style')){const value=cleanStyle(node.getAttribute('style'),studio);if(value)node.setAttribute('style',value);else node.removeAttribute('style');}
    if(node.hasAttribute('class'))node.setAttribute('class',node.className.replace(/[^a-zA-Z0-9 _-]/g,''));
  }return template.innerHTML;
}
