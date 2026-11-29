import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {zipSync,unzipSync,strToU8,strFromU8} from 'fflate';
import {createBrowserHarness} from './browser-harness.js';

let harness;
before(async()=>{harness=await createBrowserHarness();});
after(async()=>harness?.close());
const action=(page,name)=>page.locator(`[data-action="${name}"]`);
const file=await fs.readFile('public/icons/icon-192.png');
const title='Берег тишины';
const word=body=>strToU8(`<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><w:body>${body}</w:body></w:document>`);
const paragraph=text=>`<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
function complexDocx(){
  return zipSync({
    'word/document.xml':word(`<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Глава Маяк</w:t></w:r></w:p>
      <w:p><w:r><w:rPr><w:rFonts w:ascii="Georgia"/><w:sz w:val="32"/><w:color w:val="8B2841"/><w:b/><w:i/><w:u w:val="single"/></w:rPr><w:t>Кириллица у моря</w:t><w:footnoteReference w:id="2"/></w:r>
      <w:hyperlink r:id="web"><w:r><w:t>Ссылка</w:t></w:r></w:hyperlink><w:r><w:drawing><a:blip r:embed="image"/></w:drawing></w:r></w:p>
      <w:tbl><w:tr><w:tc>${paragraph('Время')}</w:tc><w:tc>${paragraph('Событие')}</w:tc></w:tr><w:tr><w:tc>${paragraph('Утро')}</w:tc><w:tc>${paragraph('Письмо найдено')}</w:tc></w:tr></w:tbl>
      <w:p><w:r><w:br w:type="page"/></w:r></w:p>${paragraph('Дальше начинается второй лист.')}
      <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Глава Пристань</w:t></w:r></w:p>
      ${paragraph('На пристани ждут рыбаки.')}
      <w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:left="1440" w:right="1440" w:top="1080" w:bottom="1080"/></w:sectPr>`),
    'word/_rels/document.xml.rels':strToU8('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="image" Target="media/chart.png"/><Relationship Id="web" Target="https://example.org/" TargetMode="External"/></Relationships>'),
    'word/footnotes.xml':strToU8('<w:footnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:footnote w:id="2"><w:p><w:r><w:t>Примечание автора</w:t></w:r></w:p></w:footnote></w:footnotes>'),
    'docProps/core.xml':strToU8(`<coreProperties xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${title}</dc:title></coreProperties>`),
    'word/media/chart.png':file
  });
}
const namedFile=(name,buffer)=>({name,mimeType:'application/octet-stream',buffer:Buffer.from(buffer)});

async function studio(page){
  await page.locator('.menu-toggle').click();
  await page.locator('[data-action="navigate"][data-page="create"]').first().click();
  await action(page,'studio-import').waitFor();
}

async function preview(page,upload){
  await action(page,'studio-import').click();
  await page.locator('#manuscriptFileForm input').setInputFiles(upload);
  await page.locator('#manuscriptFileForm button[type=submit]').click();
  await page.locator('#manuscriptImportForm').waitFor();
}
async function confirm(page){
  await page.locator('#manuscriptImportForm button[type=submit]').click();
  await page.locator('#manuscriptImportForm').waitFor({state:'hidden'});
  await page.locator('#freePageCanvas .ProseMirror').first().waitFor();
}

async function download(page,format){
  await action(page,'studio-export').click();
  await page.locator('#manuscriptExportForm select').selectOption(format);
  const event=page.waitForEvent('download');
  await page.locator('#manuscriptExportForm button[type=submit]').click();
  const completed=await event;
  return fs.readFile(await completed.path());
}
const example=async(ext,data)=>{
  if(process.env.FRAKTUM_EXAMPLES!=='1')return;
  await fs.mkdir('docs/examples',{recursive:true});
  await fs.writeFile(`docs/examples/fraktum-publishing.${ext}`,data);
};
const screenshot=async(page,name)=>{
  if(process.env.FRAKTUM_EXAMPLES!=='1'&&process.env.FRAKTUM_SCREENSHOTS!=='1')return;
  await fs.mkdir('docs/screenshots',{recursive:true});
  await page.screenshot({path:`docs/screenshots/${name}.png`,animations:'disabled'});
};

test('DOCX imports real Word structures and exports editable DOCX, PDF and valid EPUB resources',async t=>{
  const {page,fixture,errors}=await harness.scenario(t);
  await studio(page);
  await preview(page,namedFile('sea.docx',complexDocx()));
  assert.match(await page.locator('.publishing-summary').innerText(),/sea\.docx/);
  assert.match(await page.locator('.publishing-chapters').innerText(),/Глава Пристань/);
  assert.equal(fixture.objects.size,0);
  await confirm(page);
  await page.locator('#freePageCanvas .ProseMirror table').waitFor();
  assert.equal(fixture.objects.size,1);
  assert.equal(await page.locator('#freePageCanvas h1').textContent(),'Глава Маяк');
  assert.equal(await page.locator('#freePageCanvas td').count(),4);
  assert.match(await page.locator('#freePageCanvas .ProseMirror').innerHTML(),/data-studio-note="Примечание автора"/);
  assert.match(await page.locator('#freePageCanvas .ProseMirror').innerHTML(),/<strong>|<u>/);
  assert.equal(await page.locator('#freePageCanvas img.studio-inline-image').evaluate(async image=>{await image.decode();return image.naturalWidth;}),192);
  assert.ok(await page.locator('.page-list-item').count()>=3);

  const wordFile=await download(page,'docx');
  const zip=unzipSync(wordFile);
  const text=path=>strFromU8(zip[path]);
  assert.match(text('word/document.xml'),/<w:tbl>/);
  assert.match(text('word/document.xml'),/Кириллица у моря/);
  assert.match(text('word/document.xml'),/<w:footnoteReference/);
  assert.match(text('word/document.xml'),/<w:pgSz/);
  assert.match(text('word/footnotes.xml'),/Примечание автора/);
  assert.match(text('word/_rels/document.xml.rels'),/example\.org/);
  assert.ok(Object.keys(zip).some(name=>name.startsWith('word/media/')&&zip[name].length));
  await example('docx',wordFile);

  const epub=await download(page,'epub');
  const book=unzipSync(epub);
  assert.equal(strFromU8(book.mimetype),'application/epub+zip');
  assert.equal(new DataView(epub.buffer,epub.byteOffset).getUint16(8,true),0);
  assert.match(strFromU8(book['EPUB/package.opf']),/version="3.0"/);
  assert.match(strFromU8(book['EPUB/package.opf']),/properties="cover-image"/);
  assert.match(strFromU8(book['EPUB/nav.xhtml']),/Глава Маяк/);
  const xml=Object.fromEntries(Object.entries(book).filter(([path])=>/\.(opf|xhtml|xml)$/.test(path)).map(([path,body])=>[path,strFromU8(body)]));
  const errorsXML=await page.evaluate(entries=>Object.entries(entries).flatMap(([path,body])=>
    new globalThis.DOMParser().parseFromString(body,'application/xml').querySelector('parsererror')?[path]:[]),xml);
  assert.deepEqual(errorsXML,[]);
  assert.ok(Object.keys(book).some(name=>name.startsWith('EPUB/media/')));
  await example('epub',epub);

  await page.evaluate(()=>window.print=()=>document.body.dataset.printInvoked='true');
  await action(page,'studio-export').click();
  await page.locator('#manuscriptExportForm select').selectOption('pdf');
  await page.locator('#manuscriptExportForm button[type=submit]').click();
  await page.waitForFunction(()=>document.body.dataset.printInvoked==='true');
  const pdf=await page.pdf({preferCSSPageSize:true,printBackground:true});
  const extracted=spawnSync('pdftotext',['-','-'],{input:pdf});
  assert.equal(extracted.status,0,extracted.stderr?.toString()||String(extracted.error||''));
  assert.match(extracted.stdout.toString(),/Кириллица у моря/);
  assert.match(extracted.stdout.toString(),/Письмо найдено/);
  assert.ok(extracted.stdout.toString().split('\f').length>=4);
  const fonts=spawnSync('pdffonts',['-'],{input:pdf});
  assert.equal(fonts.status,0);
  assert.match(fonts.stdout.toString(),/TrueType.*yes\s+yes\s+yes/);
  await example('pdf',pdf);
  await page.evaluate(()=>document.querySelector('#studio-print-area')?.dispatchEvent(new globalThis.Event('dispose')));
  await screenshot(page,'publishing-desktop');
  await page.keyboard.press('Escape');
  await page.locator('.modal-backdrop').waitFor({state:'hidden'});
  await screenshot(page,'publishing-editor-desktop');
  await preview(page,namedFile('roundtrip.epub',epub));
  assert.match(await page.locator('.publishing-chapters').innerText(),/Глава Пристань/);
  await confirm(page);
  assert.match(await page.locator('#freePageCanvas .ProseMirror').first().textContent(),/Кириллица у моря/);
  assert.equal(await page.locator('#freePageCanvas img.studio-inline-image').evaluate(async image=>{await image.decode();return image.naturalWidth;}),192);
  assert.deepEqual(errors,[]);
});

test('a 12,000-word import exports every chapter in order as editable text',async t=>{
  const {page}=await harness.scenario(t);
  const chapters=Array.from({length:24},(_,index)=>`# Глава ${index+1}\n\n${'вдох '.repeat(500).trim()}\n\nКонец главы ${index+1}.`);
  await studio(page);
  await preview(page,namedFile('novel.md',chapters.join('\n\n')));
  assert.equal(await page.locator('.publishing-chapters li').count(),24);
  await confirm(page);
  const plain=(await download(page,'txt')).toString('utf8');
  assert.equal((plain.match(/вдох/gu)||[]).length,12_000);
  assert.deepEqual([...plain.matchAll(/Конец главы (\d+)\./gu)].map(match=>Number(match[1])),Array.from({length:24},(_,index)=>index+1));
  assert.match(plain,/Глава 1\nвдох/);
  const book=unzipSync(await download(page,'docx'));
  assert.equal((strFromU8(book['word/document.xml']).match(/вдох/gu)||[]).length,12_000);
});

test('portable backups restore independent layouts and copy media through private storage',async t=>{
  const {page,fixture}=await harness.scenario(t,{viewport:{width:430,height:932},isMobile:true,hasTouch:true});
  await studio(page);
  await preview(page,namedFile('first.md','# Вступление\n\nТекст документа.'));
  await confirm(page);
  await page.locator('[data-studio-mode]').selectOption('book');
  const article=page.locator('.page-list-item').last();
  await article.click();
  await page.locator('#freePageCanvas .ProseMirror').first().fill('Отдельное содержание книги');
  await page.locator('#mediaUpload').setInputFiles('public/icons/icon-192.png');
  await page.locator('#freePageCanvas .canvas-image-object').waitFor();
  const portable=await download(page,'fraktum');
  const archive=unzipSync(portable);
  const manifest=JSON.parse(strFromU8(archive['manifest.json']));
  assert.ok(manifest.draft.bookPages.length);
  assert.ok(manifest.draft.documentPages.length);
  assert.equal(Object.keys(manifest.assets).length,2); // cover and illustration
  assert.doesNotMatch(strFromU8(archive['manifest.json']),/fixture-signature|access_token|refresh_token/);
  const original=fixture.objects.size;
  await preview(page,namedFile('copy.fraktum',portable));
  await screenshot(page,'publishing-phone');
  await confirm(page);
  await page.locator('.page-list-item').last().click();
  assert.match(await page.locator('#freePageCanvas .ProseMirror').first().textContent(),/Отдельное содержание книги/);
  await page.locator('[data-studio-mode]').selectOption('document');
  assert.match(await page.locator('#freePageCanvas .ProseMirror').first().textContent(),/Текст документа/);
  assert.ok(fixture.objects.size>original);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>window.innerWidth),false);
});

test('cancelled, malformed and hostile imports leave the active manuscript alone',async t=>{
  const {page,fixture}=await harness.scenario(t);
  await studio(page);
  await preview(page,namedFile('safe.txt','Исходный текст'));
  await confirm(page);
  await preview(page,namedFile('bad.html','<h1>Новые страницы</h1><script>alert(1)</script><a href="javascript:alert(2)">Ссылка</a><img src="https://example.org/pixel">'));
  assert.match(await page.locator('.publishing-warnings').innerText(),/Активные элементы/);
  await page.locator('#manuscriptImportForm button[type=button]').click();
  assert.match(await page.locator('#freePageCanvas .ProseMirror').first().textContent(),/Исходный текст/);
  assert.equal(fixture.objects.size,0);
  await action(page,'studio-import').click();
  await page.locator('#manuscriptFileForm input').setInputFiles(namedFile('broken.docx','not a ZIP'));
  await page.locator('#manuscriptFileForm button[type=submit]').click();
  await page.locator('#operationFeedback').waitFor();
  assert.match(await page.locator('#operationFeedback').innerText(),/архива|ZIP/);
});

test('planning stays private and restoring a checkpoint creates an independent draft',async t=>{
  const {page,fixture,errors}=await harness.scenario(t,{viewport:{width:820,height:980},isMobile:true,hasTouch:true});
  await studio(page);
  await preview(page,namedFile('plan.md','# Глава\n\nИсходный текст рукописи. '.repeat(7)));
  await confirm(page);
  await action(page,'studio-planning').click();
  let card=page.locator('#studioPlanningCardForm');
  await card.locator('[name="name"]').fill('Анна');
  await card.locator('[name="traits"]').fill('Личный материал автора');
  await card.locator('[type="submit"]').click();
  await page.getByRole('button',{name:'Анна · Персонаж'}).waitFor();
  await action(page,'studio-planning-new').click();
  card=page.locator('#studioPlanningCardForm');
  await card.locator('[name="type"]').selectOption('event');
  await card.locator('[name="name"]').fill('Прибытие');
  await card.locator('[name="date"]').fill('2026-05-04');
  await card.locator('[type="submit"]').click();
  const link=page.locator('#studioPlanningLinkForm');
  await link.locator('[name="from"]').selectOption({label:'Анна'});
  await link.locator('[name="to"]').selectOption({label:'Прибытие'});
  await link.locator('[name="label"]').fill('Участница');
  await link.locator('[type="submit"]').click();
  await page.locator('.planning-graph').waitFor();
  assert.match(await page.locator('.planning-graph').innerText(),/Анна.*Участница/s);
  await screenshot(page,'publishing-planning-tablet');
  await page.keyboard.press('Escape');
  await action(page,'studio-history').click();
  const history=page.locator('#studioCheckpointForm');
  await history.locator('[name="name"]').fill('До редактирования');
  await history.locator('[name="comment"]').fill('Авторская заметка');
  await history.locator('[type="submit"]').click();
  await action(page,'studio-version-select').waitFor();
  assert.equal(fixture.tables.lit_studio_checkpoints.length,1);
  await page.keyboard.press('Escape');
  await page.locator('#freePageCanvas .ProseMirror').first().fill('Новый изменённый лист.');
  await action(page,'studio-history').click();
  await action(page,'studio-version-select').click();
  await action(page,'studio-version-compare').click();
  assert.match(await page.locator('[data-change="added"]').innerText(),/Новый изменённый лист/);
  await action(page,'studio-version-copy').click();
  await page.waitForFunction(()=>document.querySelector('.studio-editor-head h1')?.textContent.includes('копия версии'));
  assert.match(await page.locator('#freePageCanvas .ProseMirror').first().innerText(),/Исходный текст/);
  assert.equal(fixture.tables.lit_studio_checkpoints.length,1);
  await action(page,'open-publish-checklist').click();
  const publication=page.locator('#studioPublicationForm');
  await publication.locator('[name="summary"]').fill('Достаточно длинная аннотация для публикации рукописи.');
  await publication.locator('[name="genres"][value="Фэнтези"]').check();
  await publication.locator('[name="edition"]').fill('Первое издание');
  await publication.locator('[name="reviews"]').selectOption('closed');
  await action(page,'studio-publication-preview').click();
  await page.getByRole('heading',{name:'Вид читателя'}).waitFor();
  await action(page,'studio-edition-return').click();
  assert.equal(await publication.locator('[name="edition"]').inputValue(),'Первое издание');
  await action(page,'confirm-publish-work').click();
  await page.waitForFunction(()=>document.querySelector('.studio-editor-head small')?.textContent.includes('опубликовано'));
  assert.equal(fixture.tables.lit_work_versions[0].content.publication.reviews,'closed');
  assert.doesNotMatch(JSON.stringify(fixture.tables.lit_work_versions),/Личный материал автора/);
  assert.deepEqual(errors,[]);
});

test('custom text styles update marked paragraphs and grouped art stays aligned',async t=>{
  const {page,errors}=await harness.scenario(t);
  await studio(page);
  await preview(page,namedFile('style.md','Слово автора.'));
  await confirm(page);
  const edit=page.locator('#freePageCanvas .ProseMirror').first();
  await edit.press('Control+a');
  await page.locator('[data-cmd="bold"]').click();
  await action(page,'studio-styles').click();
  await action(page,'studio-style-new').click();
  const form=page.locator('#studioTextStyleForm');
  await form.locator('[name=name]').fill('Литературный абзац');
  await form.locator('[name=font]').selectOption('Verdana');
  await form.locator('[name=size]').fill('30');
  await form.locator('button[type=submit]').click();
  await action(page,'studio-style-apply').click();
  const paragraph=edit.locator('p[data-studio-style]');
  await paragraph.waitFor();
  assert.match(await paragraph.evaluate(node=>getComputedStyle(node).fontFamily),/Verdana/);
  assert.equal(await paragraph.locator('strong').textContent(),'Слово автора.');
  await action(page,'studio-styles').click();
  await page.locator('[data-studio-style-select]').selectOption({label:'Литературный абзац'});
  await form.locator('[name=font]').selectOption('Arial');
  await form.locator('button[type=submit]').click();
  await page.keyboard.press('Escape');
  assert.match(await paragraph.evaluate(node=>getComputedStyle(node).fontFamily),/Arial/);
  await page.locator('#mediaUpload').setInputFiles(['public/icons/icon-192.png','public/icons/icon-512.png']);
  const figures=page.locator('#freePageCanvas .canvas-image-object');
  await figures.nth(1).waitFor();
  await page.locator('.canvas-multi-panel summary').click();
  for(const control of await page.locator('[data-canvas-multi]').all())await control.check();
  await page.locator('#canvasGroupAlignment').selectOption('top');
  await action(page,'canvas-align').click();
  assert.equal(await figures.first().getAttribute('data-y'),await figures.last().getAttribute('data-y'));
  await action(page,'canvas-group').click();
  assert.ok(await figures.first().getAttribute('data-group-id'));
  assert.equal(await figures.first().getAttribute('data-group-id'),await figures.last().getAttribute('data-group-id'));
  const before=await figures.evaluateAll(items=>items.map(item=>Number(item.dataset.y)));
  const rect=await figures.last().boundingBox();
  await page.mouse.move(rect.x+rect.width/2,rect.y+rect.height/2);
  await page.mouse.down();
  await page.mouse.move(rect.x+rect.width/2,rect.y+rect.height/2+47,{steps:4});
  await page.mouse.up();
  const after=await figures.evaluateAll(items=>items.map(item=>Number(item.dataset.y)));
  assert.ok(after[0]>before[0]);
  assert.equal(after[0]-before[0],after[1]-before[1]);
  assert.deepEqual(errors,[]);
});
