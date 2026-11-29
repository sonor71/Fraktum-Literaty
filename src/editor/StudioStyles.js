import {esc} from '../ui.js';

export const studioFonts=['Georgia','Arial','Times New Roman','Verdana','Trebuchet MS','Courier New'];
const preset=(name,size,font='Georgia',color='#232020',extra={})=>({name,font,size,color,lineHeight:1.5,spacing:7,indent:0,...extra});
const defaults={
  body:preset('Основной текст',18),
  title:preset('Название книги',44),
  chapter:preset('Название главы',30),
  subtitle:preset('Подзаголовок',24),
  quote:preset('Цитата',17,'Georgia','#484044',{indent:16}),
  epigraph:preset('Эпиграф',17,'Georgia','#484044',{indent:22}),
  footnote:preset('Сноска',12,'Georgia','#454040'),
  caption:preset('Подпись к изображению',13,'Arial','#ffffff')
};
export const templates={
  classic:{name:'Классический роман',font:'Georgia',paper:'#f7f1e5',size:18,indent:22,format:'a5'},
  modern:{name:'Современный роман',font:'Arial',paper:'#fffdfa',size:17,indent:0,format:'a5'},
  fantasy:{name:'Фэнтези',font:'Georgia',paper:'#f4e6c8',size:18,indent:22,format:'a5'},
  scifi:{name:'Научная фантастика',font:'Arial',paper:'#eef3fb',size:17,indent:8,format:'letter'},
  mystery:{name:'Детектив',font:'Times New Roman',paper:'#f3ede1',size:18,indent:20,format:'a5'},
  stories:{name:'Сборник рассказов',font:'Georgia',paper:'#f9f4eb',size:18,indent:18,format:'a5'},
  diary:{name:'Дневник',font:'Trebuchet MS',paper:'#fdf3d9',size:17,indent:0,format:'a6'},
  poetry:{name:'Поэзия',font:'Times New Roman',paper:'#fdfcfa',size:18,indent:0,format:'a5'},
  illustrated:{name:'Иллюстрированная книга',font:'Verdana',paper:'#fffdfa',size:16,indent:0,format:'a4'},
  empty:{name:'Пустой шаблон',font:'Georgia',paper:'#ffffff',size:18,indent:0,format:'a4'}
};
export const pageRoles={
  front:'Передняя обложка',back:'Задняя обложка',title:'Титульная страница',copyright:'Страница авторских прав',
  dedication:'Посвящение',epigraph:'Эпиграф',preface:'Предисловие',prologue:'Пролог',chapter:'Глава',
  interlude:'Интерлюдия',epilogue:'Эпилог',afterword:'Послесловие',acknowledgements:'Благодарности',appendix:'Приложение',custom:'Своя страница'
};
const bounded=(value,min,max,fallback)=>Number.isFinite(Number(value))&&value!==''?Math.min(max,Math.max(min,Number(value))):fallback;
export function normalizedTextStyle(input={},fallback=defaults.body){
  return {name:String(input.name||fallback.name).trim().slice(0,120),
    font:studioFonts.includes(input.font)?input.font:fallback.font,
    color:/^#[0-9a-f]{6}$/i.test(input.color||'')?input.color:fallback.color,
    size:bounded(input.size,8,88,fallback.size),lineHeight:bounded(input.lineHeight,.8,4,fallback.lineHeight),
    spacing:bounded(input.spacing,0,120,fallback.spacing),indent:bounded(input.indent,0,200,fallback.indent)};
}

export function studioStyles(value){
  const styles={...defaults};
  if(value&&typeof value==='object'){
    for(const [id,style] of Object.entries(value)){
      if(/^[a-z][a-z0-9-]{0,50}$/.test(id)&&style&&typeof style==='object')styles[id]=normalizedTextStyle(style,defaults[id]);
    }
  }
  return styles;
}

export function styleProperties(style,scale=true){
  const length=value=>scale?`calc(${value} * .131579cqw)`:`${value}px`;
  return {'font-family':style.font,'font-size':length(style.size),'line-height':String(style.lineHeight),color:style.color,
    'margin-bottom':length(style.spacing),'text-indent':length(style.indent)};
}

export function studioStylesheet(work,pageId){
  if(!work.textStyles)return '';
  const prefix=`[data-page-id="${CSS.escape(pageId)}"]`;
  return Object.entries(studioStyles(work.textStyles)).map(([id,style])=>{
    const subset=styleProperties(style);
    const declarations=Object.entries(subset).map(([name,value])=>`${name}:${value}`).join(';');
    const inset=id==='footnote'?'.studio-page-notes':id==='caption'?'.canvas-image-caption':null;
    const caption=inset?`${prefix} ${inset}{font-family:${style.font};font-size:${subset['font-size']};color:${style.color}}`:'';
    return `${prefix} [data-studio-style="${id}"]{${declarations}}${caption}`;
  }).join('');
}

export function styleDialog(work,id='body'){
  const styles=studioStyles(work.textStyles),current=styles[id]||styles.body;
  const select=Object.entries(styles).map(([key,value])=>`<option value="${key}" ${key===id?'selected':''}>${esc(value.name)}</option>`).join('');
  return `<h2>Стили произведения</h2><label>Стиль<select data-studio-style-select>${select}</select></label>
    <form id="studioTextStyleForm" class="publishing-form"><input type="hidden" name="styleId" value="${esc(id)}">
      <div class="studio-margin-inputs">
        <label>Название<input name="name" maxlength="120" value="${esc(current.name)}" required></label>
        <label>Шрифт<select name="font">${studioFonts.map(font=>`<option ${font===current.font?'selected':''}>${font}</option>`).join('')}</select></label>
        <label>Размер<input name="size" type="number" min="8" max="88" value="${current.size}"></label>
        <label>Цвет<input name="color" type="color" value="${current.color}"></label>
        <label>Межстрочный интервал<input name="lineHeight" type="number" min=".8" max="4" step=".01" value="${current.lineHeight}"></label>
        <label>После абзаца<input name="spacing" type="number" min="0" max="120" step=".1" value="${current.spacing}"></label>
        <label>Красная строка<input name="indent" type="number" min="0" max="200" step=".1" value="${current.indent}"></label>
      </div><p>Ручные настройки абзаца и выделенного текста имеют приоритет.</p>
      <div class="studio-dialog-actions"><button type="submit" class="primary">${id==='new'?'Создать стиль':'Сохранить изменения'}</button>
        ${id==='new'?'':`<button type="button" data-action="studio-style-apply" data-id="${esc(id)}">Применить к выделению</button><button type="button" data-action="studio-style-duplicate" data-id="${esc(id)}">Дублировать</button>`}
        <button type="button" data-action="studio-style-new">Новый стиль</button>
        ${Object.hasOwn(defaults,id)||id==='new'?'':`<button type="button" data-action="studio-style-delete" data-id="${esc(id)}">Удалить</button>`}
      </div></form>`;
}
