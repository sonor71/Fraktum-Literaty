import {esc} from '../ui.js';

export const exportChoices=[
  ['docx','DOCX · редактируемый документ'],
  ['pdf','PDF · печать оформленной книги'],
  ['epub','EPUB 3 · адаптивная электронная книга'],
  ['txt','TXT · простой текст'],
  ['md','Markdown'],
  ['fraktum','FRAKTUM · резервная копия обеих раскладок']
];

export const exportWarnings=warnings=>warnings.length?`<ul>${warnings.map(warning=>`<li>${esc(warning)}</li>`).join('')}</ul>`:'';

export function exportForm(work,warnings){
  return `<h2>Экспорт рукописи</h2><form id="manuscriptExportForm" class="publishing-form">
    <p>${esc(work.title||'Без названия')}</p><label>Формат<select name="format">
    ${exportChoices.map(([format,label])=>`<option value="${format}">${label}</option>`).join('')}</select></label>
    <div class="publishing-warnings" data-export-warnings aria-live="polite">${exportWarnings(warnings)}</div>
    <p>Файлы формируются в браузере. В резервную копию входят приватные материалы проекта.</p>
    <button type="submit" class="primary">Экспортировать</button></form>`;
}
