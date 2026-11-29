import {esc} from '../ui.js';

export function importFileForm(){
  return `<h2>Импорт рукописи</h2><form id="manuscriptFileForm" class="publishing-form">
    <label>Файл<input name="manuscript" type="file" accept=".docx,.epub,.txt,.md,.markdown,.html,.htm,.fraktum" required></label>
    <p>DOCX, EPUB, TXT, Markdown, HTML и резервные копии FRAKTUM.</p>
    <button type="submit" class="primary">Проверить файл</button></form>`;
}

export function importPreview(plan,{canAppend=false,mode='document'}={}){
  const chapters=plan.backup
    ?[...new Map([...plan.backup.documentPages,...plan.backup.bookPages].filter(page=>page.chapter)
      .map(page=>[page.chapter.id,{title:page.chapter.title}])).values()]
    :plan.chapters;
  const restore=!!plan.backup;
  return `<h2>${restore?'Восстановить резервную копию':'Предпросмотр импорта'}</h2>
    <dl class="publishing-summary"><dt>Файл</dt><dd>${esc(plan.filename)}</dd><dt>Название</dt><dd>${esc(plan.title)}</dd>
      <dt>Главы</dt><dd>${chapters.length}</dd><dt>Иллюстрации</dt><dd>${plan.images.size}</dd></dl>
    ${chapters.length?`<ol class="publishing-chapters">${chapters.map(chapter=>`<li>${esc(chapter.title)}</li>`).join('')}</ol>`:''}
    ${plan.warnings.length?`<ul class="publishing-warnings">${plan.warnings.map(message=>`<li>${esc(message)}</li>`).join('')}</ul>`:''}
    <form id="manuscriptImportForm" class="publishing-form">
      ${restore?'<p>Будет создан отдельный черновик с двумя раскладками.</p>':`
        <label>Режим<select name="mode"><option value="document" ${mode==='document'?'selected':''}>Документ</option><option value="book" ${mode==='book'?'selected':''}>Книга</option></select></label>
        <label>Куда добавить<select name="destination"><option value="new">Новый черновик</option>${canAppend?'<option value="append">Добавить листы в текущий проект</option>':''}</select></label>`}
      <p>Иллюстрации будут сохранены в приватном хранилище после подтверждения.</p>
      <div class="modal-actions"><button type="button" data-action="close-modal">Отмена</button><button type="submit" class="primary">${restore?'Восстановить':'Подтвердить импорт'}</button></div>
    </form>`;
}
