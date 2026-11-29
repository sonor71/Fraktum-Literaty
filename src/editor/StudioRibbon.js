import {esc} from '../ui.js';

const action=(name,label,attributes='')=>`<button type="button" data-action="${name}" ${attributes}>${label}</button>`;
const command=(name,label,title=label)=>action('editor-cmd',label,`data-cmd="${name}" title="${title}" aria-label="${title}"`);
function select(name,label,values,selected){
  return `<select class="editor-tool-select" data-editor-tool="${name}" aria-label="${label}" title="${label}">${values.map(option=>{
    const [value,text]=Array.isArray(option)?option:[option,option];
    return `<option value="${esc(value)}" ${String(value)===String(selected)?'selected':''}>${esc(text)}</option>`;
  }).join('')}</select>`;
}
const color=(name,label,value)=>`<label class="editor-color-tool">${label}<input aria-label="${label}" type="color" data-editor-tool="${name}" value="${value}"></label>`;

export function studioRibbon({tab='home',documentMode=false,zoom=100}={}){
  const tabs=[
    ['home','Главная',`
      ${select('fontFamily','Шрифт',['Georgia','Arial','Times New Roman','Verdana','Trebuchet MS','Courier New'])}
      ${select('fontSize','Размер',[12,14,16,18,20,24,30,36,48,54,64],18)}
      ${command('bold','<b>B</b>','Жирный')}${command('italic','<i>I</i>','Курсив')}${command('underline','<u>U</u>','Подчёркивание')}${command('strikeThrough','<s>S</s>','Зачёркивание')}
      ${color('color','Цвет','#171717')}${color('backgroundColor','Выделение','#fff2a8')}
      ${select('block','Стиль абзаца',[['P','Обычный текст'],['H1','Заголовок 1'],['H2','Заголовок 2'],['H3','Заголовок 3'],['H4','Заголовок 4'],['BLOCKQUOTE','Цитата']])}
      ${command('insertUnorderedList','• Список')}${command('insertOrderedList','1. Список')}
      ${command('removeFormat','Очистить форматирование')}${action('studio-styles','Стили')}`],
    ['insert','Вставка',`
      ${action('editor-link','Ссылка')}${command('removeLink','Убрать ссылку')}${command('horizontalRule','Линия')}
      ${action('studio-footnote','Сноска')}${documentMode?command('pageBreak','Разрыв страницы'):''}
      ${command('insertTable','Таблица')}${command('addRow','+ Строка')}${command('addColumn','+ Столбец')}
      ${command('deleteRow','− Строка')}${command('deleteColumn','− Столбец')}${command('deleteTable','Удалить таблицу')}
      ${action('studio-open-upload','Загрузить изображения')}`],
    ['layout','Макет',`
      ${command('justifyLeft','≡←','По левому краю')}${command('justifyCenter','≡','По центру')}
      ${command('justifyRight','→≡','По правому краю')}${command('justifyFull','☰','По ширине')}
      ${select('lineHeight','Межстрочный интервал',['1','1.2','1.4','1.55','1.6','1.8','2','2.5'],'1.55')}
      ${select('marginBottom','Интервал после абзаца',[['0','0 em'],['0.42','0,42 em'],['0.75','0,75 em'],['1','1 em'],['1.5','1,5 em']],'0.42')}
      ${command('outdent','Уменьшить отступ')}${command('indent','Увеличить отступ')}
      ${action('studio-margins','Параметры листа')}${action('studio-templates','Шаблоны')}${action('studio-page-role','Тип страницы')}${action('studio-toggle-grid','Сетка')}`],
    ['images','Изображения',`${action('studio-open-upload','Загрузить')}${action('studio-focus-media','Медиатека и свойства')}
      ${action('canvas-full-page','Во весь лист')}${action('canvas-photo-layer','За текстом','data-layer="behind"')}
      ${action('canvas-photo-layer','Поверх текста','data-layer="above"')}${action('canvas-photo-layer','Обтекание','data-layer="wrap"')}`],
    ['review','Рецензирование',`${action('studio-search','Найти и заменить')}
      ${action('studio-review-publish','Открыть оценку отрывка')}`],
    ['view','Вид',`${action('studio-fullscreen','Полный экран')}${action('studio-focus','Режим концентрации')}
      ${action('studio-toggle-outline','Страницы и главы')}${action('studio-focus-media','Свойства')}
      ${action('preview-studio-sheet','Предпросмотр листа')}${action('studio-statistics','Статистика')}
      <label class="studio-zoom">Масштаб <select aria-label="Масштаб документа" data-studio-zoom>${[50,75,90,100,110,125,150,175,200].map(value=>`<option ${value===zoom?'selected':''} value="${value}">${value}%</option>`).join('')}</select></label>`]
  ];
  return `<div class="word-ribbon studio-ribbon-v2"><div class="word-tabs" role="tablist" aria-label="Инструменты">${tabs.map(([id,label])=>
    `<button type="button" role="tab" id="studio-tab-${id}" aria-selected="${tab===id}" aria-controls="studio-tools-${id}" class="${tab===id?'active':''}" data-action="studio-ribbon-tab" data-tab="${id}">${label}</button>`).join('')}
    ${command('undo','↶','Отменить')}${command('redo','↷','Повторить')}${action('studio-toggle-outline','☰','class="studio-mobile-outline" aria-label="Страницы и главы"')}${action('studio-focus','◉','class="studio-focus-toggle" aria-label="Режим концентрации"')}</div>
    ${tabs.map(([id,,html])=>`<div class="word-tools" role="tabpanel" id="studio-tools-${id}" aria-labelledby="studio-tab-${id}" ${id===tab?'':'hidden'}>${html}</div>`).join('')}</div>`;
}
