import test,{after,before} from 'node:test';
import assert from 'node:assert/strict';
import {createBrowserHarness,PROFILE} from './browser-harness.js';

let harness;
before(async()=>{harness=await createBrowserHarness();});
after(async()=>harness?.close());

async function openStudio(page){
  await page.locator('.menu-toggle').click();
  await page.locator('[data-action="navigate"][data-page="create"]').first().click();
}
async function newDocument(page){
  await openStudio(page);
  await page.locator('.studio-projects [data-action="new-work"]').click();
  await page.locator('[data-action="set-create-type"][data-type="work"]').click();
  await page.locator('[data-action="start-create-project"][data-mode="document"]').click();
  await page.locator('#freePageCanvas .ProseMirror').waitFor();
}
const edit=page=>page.locator('#freePageCanvas .ProseMirror').first();
const ribbon=(page,tab)=>page.getByRole('tab',{name:tab,exact:true});
const action=(page,name)=>page.locator(`[data-action="${name}"]`);
const command=(page,name)=>page.locator(`[data-cmd="${name}"]`);

async function stateOf(page){
  return page.evaluate(async()=>{
    const {state}=await import('/src/state.js');
    const work=state.studioWorks.find(item=>item.id===document.querySelector('#workEditor')?.dataset.id);
    return {work,index:state.ui.bookPageIndex};
  });
}

async function paste(page,html){
  await edit(page).focus();
  await edit(page).evaluate((element,copy)=>{
    const clipboard=new globalThis.DataTransfer();
    clipboard.setData('text/html',copy);
    element.dispatchEvent(new globalThis.ClipboardEvent('paste',{clipboardData:clipboard,bubbles:true,cancelable:true}));
  },html);
}

async function waitForSave(page){
  await page.waitForFunction(()=>document.querySelector('[data-studio-save-status]')?.textContent==='Черновик сохранён в облаке');
}

test('structured typing, formatting, table changes and clipboard survive reload',async t=>{
  const {page,fixture,errors}=await harness.scenario(t);
  await newDocument(page);
  await edit(page).fill('Первая глава');
  await edit(page).press('Control+a');
  await command(page,'bold').click();
  await page.locator('[data-editor-tool="fontSize"]').filter({visible:true}).selectOption('24');
  await page.locator('[data-editor-tool="block"]').selectOption('H2');
  await ribbon(page,'Макет').click();
  await command(page,'justifyCenter').click();
  await page.locator('[data-editor-tool="lineHeight"]').selectOption('1.8');
  await edit(page).locator('h2 strong').waitFor();
  assert.match(await edit(page).locator('h2').getAttribute('style'),/text-align: center/);
  assert.equal(await edit(page).locator('[data-studio-size]').getAttribute('data-studio-size'),'24px');
  await edit(page).press('End');
  await edit(page).press('Enter');
  await paste(page,'<p><em>Курсив из буфера</em><a href="https://example.org"> ссылка</a></p>');
  await edit(page).locator('em').waitFor();
  await ribbon(page,'Вставка').click();
  await command(page,'insertTable').click();
  await edit(page).locator('table').waitFor();
  await edit(page).locator('th').first().click();
  await page.keyboard.insertText('Колонка');
  await command(page,'addRow').click();
  await command(page,'addColumn').click();
  assert.equal(await edit(page).locator('table tr').count(),4);
  assert.equal(await edit(page).locator('table tr').first().locator(':is(td,th)').count(),4);
  await command(page,'undo').click();
  assert.equal(await edit(page).locator('table tr').first().locator(':is(td,th)').count(),3);
  await command(page,'redo').click();
  assert.equal(await edit(page).locator('table tr').first().locator(':is(td,th)').count(),4);
  await waitForSave(page);
  const text=fixture.tables.lit_studio_drafts[0].snapshot.documentPages[0].canvas.objects[0];
  assert.equal(text.textDocument.version,1);
  assert.match(text.html,/<table/);
  await page.reload();
  await openStudio(page);
  assert.equal(await edit(page).locator('h2 strong').textContent(),'Первая глава');
  assert.equal(await edit(page).locator('em').textContent(),'Курсив из буфера');
  assert.match(await edit(page).locator('table').textContent(),/Колонка/);
  assert.deepEqual(errors,[]);
});

test('flow pagination preserves long paragraphs, focus and a single undo/redo across sheets',async t=>{
  const {page,errors}=await harness.scenario(t);
  await newDocument(page);
  await edit(page).fill('Начало.');
  await edit(page).press('End');
  await edit(page).press('Enter');
  const paragraph=Array.from({length:1150},(_,index)=>`слово${index+1}`).join(' ');
  await paste(page,`<p><strong>${paragraph}</strong></p>`);
  await page.waitForFunction(()=>document.querySelectorAll('.page-list-item').length>=3);
  const {work,index}=await stateOf(page);
  assert.ok(index>0,'caret follows the inserted text');
  assert.equal(await edit(page).evaluate(node=>node.contains(document.activeElement)),true);
  const stored=work.documentPages.map(page=>page.canvas.objects[0].plainText).join(' ').replace(/\s+/g,' ').trim();
  assert.equal(stored,`Начало. ${paragraph}`);
  assert.ok(work.documentPages.every(page=>page.canvas.objects[0].html.includes('<strong>')));
  assert.equal(await page.locator('#freePageCanvas').count(),1);
  await edit(page).press('Control+z');
  assert.equal((await stateOf(page)).work.documentPages.length,1);
  assert.equal((await edit(page).innerText()).trim(),'Начало.');
  await edit(page).press('Control+Shift+z');
  assert.equal((await stateOf(page)).work.documentPages.length,work.documentPages.length);
  await ribbon(page,'Вставка').click();
  await edit(page).press('Control+End');
  await command(page,'pageBreak').click();
  assert.equal((await stateOf(page)).work.documentPages.length,work.documentPages.length+1);
  await waitForSave(page);
  assert.deepEqual(errors,[]);
});

test('multiple free images keep their positions and private references across sheets and modes',async t=>{
  const {page,fixture,errors}=await harness.scenario(t);
  await newDocument(page);
  await edit(page).fill('Текст режима «Документ».');
  await page.locator('#mediaUpload').setInputFiles(['public/icons/icon-192.png','public/icons/icon-512.png']);
  const images=page.locator('#freePageCanvas > .canvas-image-object');
  await images.nth(1).waitFor();
  const original=(await stateOf(page)).work.documentPages[0].canvas.objects.filter(object=>object.type==='image');
  assert.equal(original.length,2);
  await action(page,'add-document-page').click();
  await page.locator('.page-list-item[data-index="0"]').click();
  await page.locator('#canvasObjectList').selectOption(original[0].id);
  await action(page,'canvas-crop').click();
  await page.locator('#studioCropForm input[name="left"]').fill('25');
  await page.locator('#studioCropForm button').click();
  await page.waitForFunction(()=>!document.querySelector('#studioCropForm'));
  await ribbon(page,'Изображения').click();
  await page.getByRole('button',{name:'За текстом',exact:true}).click();
  await action(page,'canvas-move-page').click();
  await page.locator('#studioMoveObjectForm button').click();
  await images.waitFor();
  let saved=await stateOf(page);
  assert.equal(saved.index,1);
  const moved=saved.work.documentPages[1].canvas.objects.find(item=>item.type==='image');
  assert.equal(moved.id,original[0].id);
  assert.equal(moved.pageId,saved.work.documentPages[1].id);
  assert.equal(moved.x,original[0].x);
  assert.equal(moved.y,original[0].y);
  assert.equal(moved.crop.x,0.25);
  assert.equal(moved.stack,'behind');
  await command(page,'undo').click();
  await images.nth(1).waitFor();
  await command(page,'redo').click();
  await images.waitFor();
  await page.locator('[data-studio-mode]').selectOption('book');
  await page.locator('.page-list-item[data-index="2"]').click();
  await edit(page).fill('Независимый книжный текст.');
  await page.locator('#mediaUpload').setInputFiles(['public/icons/icon-192.png','public/icons/icon-512.png']);
  await images.nth(1).waitFor();
  await waitForSave(page);
  await page.reload();
  await openStudio(page);
  await page.locator('.page-list-item[data-index="2"]').click();
  assert.equal((await edit(page).innerText()).trim(),'Независимый книжный текст.');
  assert.equal(await images.count(),2);
  await page.locator('[data-studio-mode]').selectOption('document');
  assert.equal((await edit(page).innerText()).trim(),'Текст режима «Документ».');
  await page.locator('.page-list-item[data-index="1"]').click();
  await images.waitFor();
  saved=await stateOf(page);
  assert.equal(saved.work.documentPages[1].canvas.objects.find(item=>item.type==='image').assetPath,moved.assetPath);
  assert.equal(fixture.objects.size,4);
  assert.deepEqual(errors,[]);
});

test('chapter operations, search and replacement traverse the active mode',async t=>{
  const {page,errors}=await harness.scenario(t);
  await newDocument(page);
  await edit(page).fill('Первое совпадение');
  await action(page,'studio-chapter-options').click();
  page.once('dialog',dialog=>dialog.accept('Первая глава'));
  await page.getByRole('button',{name:'Новая глава',exact:true}).click();
  await page.locator('.outline-chapter').waitFor();
  await action(page,'studio-chapter-options').click();
  page.once('dialog',dialog=>dialog.accept('Подглава'));
  await page.getByRole('button',{name:'Новая подглава',exact:true}).click();
  await edit(page).fill('Второе совпадение');
  await ribbon(page,'Рецензирование').click();
  await action(page,'studio-search').click();
  await page.locator('#studioSearchForm [name="query"]').fill('совпадение');
  await page.locator('#studioSearchForm [name="replacement"]').fill('изменение');
  await action(page,'studio-search-replace').click();
  assert.match(await edit(page).innerText(),/Второе изменение/);
  const {work}=await stateOf(page);
  assert.match(work.documentPages[0].html,/Первое изменение/);
  await action(page,'studio-chapter-options').click();
  page.once('dialog',dialog=>dialog.dismiss());
  await page.getByRole('button',{name:'Удалить',exact:true}).click();
  assert.equal((await stateOf(page)).work.documentPages.length,2);
  page.once('dialog',dialog=>dialog.accept());
  await page.getByRole('button',{name:'Удалить',exact:true}).click();
  assert.equal((await stateOf(page)).work.documentPages.length,1);
  await command(page,'undo').click();
  assert.equal((await stateOf(page)).work.documentPages.length,2);
  await waitForSave(page);
  assert.deepEqual(errors,[]);
});

test('inline and free images use the same private assets in the editor and published reader',async t=>{
  const {page,fixture,errors}=await harness.scenario(t);
  await newDocument(page);
  await page.locator('.project-meta summary').click();
  await page.locator('#workEditor [name="title"]').fill('Роман с иллюстрациями');
  await page.locator('#workEditor [name="summary"]').fill('Достаточно длинная аннотация для проверки опубликованного произведения.');
  await page.locator('#workEditor label[data-taxonomy-label="фэнтези"]').click();
  await edit(page).fill('Осеннее небо отражалось в тёмной воде. '.repeat(8));
  await page.locator('#mediaUpload').setInputFiles('public/icons/icon-192.png');
  const free=page.locator('#freePageCanvas .canvas-image-object');
  await free.waitFor();
  const assetPath=(await stateOf(page)).work.mediaLibrary[0].storagePath;
  const library=page.locator('.canvas-media-card').filter({has:page.locator(`img[data-work-asset="${assetPath}"]`)});
  await edit(page).press('End');
  await library.locator('[data-action="insert-inline-media"]').click();
  const inline=edit(page).locator('.studio-inline-image');
  await inline.waitFor();
  assert.equal(await inline.getAttribute('data-work-asset'),assetPath);
  assert.equal(await inline.evaluate(async image=>{await image.decode();return image.naturalWidth;}),192);
  const geometry=await free.getAttribute('data-x');
  await action(page,'open-publish-checklist').click();
  await action(page,'confirm-publish-work').click();
  await page.waitForFunction(()=>document.querySelector('.studio-editor-head small')?.textContent.includes('опубликовано'));
  assert.equal(fixture.tables.lit_work_versions[0].content.documentPages[0].canvas.objects.filter(item=>item.type==='image').length,1);
  await action(page,'add-document-page').click();
  await library.locator('[data-action="insert-canvas-media"]').click();
  await free.waitFor();
  await page.locator('[data-action="book-page-select"][data-index="0"]').click();
  await free.click();
  await page.locator('#canvasDeleteButton').click();
  await free.waitFor({state:'detached'});
  await waitForSave(page);
  const draft=(await stateOf(page)).work;
  assert.equal(draft.documentPages[0].canvas.objects.some(item=>item.type==='image'),false);
  assert.equal(draft.documentPages[1].canvas.objects.find(item=>item.type==='image')?.assetPath,assetPath);
  const readerId='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  fixture.tables.lit_profiles.push({...PROFILE,id:readerId,username:'studio-reader',nickname:'Studio Reader',account_role:'reader',author_verified:false});
  fixture.session={...fixture.session,user:{id:readerId}};
  const reader=await harness.scenario(t,{fixture,path:'/#/read'});
  await reader.page.locator('[data-action="start-reading"]').first().click();
  const content=reader.page.locator('#readerText .page-composition');
  await content.waitFor();
  const readerInline=content.locator('.studio-inline-image');
  assert.equal(await readerInline.getAttribute('data-work-asset'),assetPath);
  assert.equal(await readerInline.evaluate(async image=>{await image.decode();return image.naturalWidth;}),192);
  assert.equal(await content.locator('.canvas-image-object').getAttribute('data-x'),geometry);
  assert.equal(await content.locator('.studio-page-number').textContent(),'1');
  assert.deepEqual(reader.errors,[]);
  assert.deepEqual(errors,[]);
});

test('mobile touch moves and resizes the image while Studio panels and zoom remain usable',async t=>{
  const {page,context,errors}=await harness.scenario(t,{viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  await newDocument(page);
  await edit(page).tap();
  await page.keyboard.insertText('Текст на телефоне.');
  assert.match(await edit(page).innerText(),/Текст на телефоне/);
  await page.locator('#mediaUpload').setInputFiles('public/icons/icon-192.png');
  const image=page.locator('#freePageCanvas .canvas-image-object');
  await image.waitFor();
  await action(page,'studio-toggle-outline').filter({visible:true}).first().tap();
  assert.equal(await page.locator('.page-list').isVisible(),false);
  const touch=await context.newCDPSession(page);
  const gesture=async (locator,dx,dy)=>{
    await locator.scrollIntoViewIfNeeded();
    const box=await locator.boundingBox();
    const x=box.x+box.width/2,y=box.y+box.height/2;
    await touch.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
    for(let step=1;step<=4;step++)await touch.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:x+dx*step/4,y:y+dy*step/4}]});
    await touch.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  };
  const before=await image.getAttribute('data-x');
  await gesture(image,35,40);
  assert.notEqual(await image.getAttribute('data-x'),before);
  const width=await image.getAttribute('data-w');
  await gesture(image.locator('.handle-se'),23,22);
  assert.notEqual(await image.getAttribute('data-w'),width);
  const viewTab=ribbon(page,'Вид');
  await viewTab.scrollIntoViewIfNeeded();
  await viewTab.tap();
  await page.locator('#studio-tools-view').waitFor({state:'visible'});
  await page.locator('[data-studio-zoom]').selectOption('150');
  assert.equal(await page.locator('[data-studio-status-zoom]').textContent(),'150%');
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>window.innerWidth),false);
  await waitForSave(page);
  assert.deepEqual(errors,[]);
});

test('an offline structured edit uses recovery storage and syncs automatically after reconnect',async t=>{
  const {page,context,fixture}=await harness.scenario(t);
  await newDocument(page);
  await waitForSave(page);
  const confirmed=fixture.tables.lit_studio_drafts[0].revision;
  await context.setOffline(true);
  fixture.offline=true;
  await edit(page).fill('Работа без сети');
  await edit(page).press('Control+a');
  await command(page,'bold').click();
  assert.equal(await page.evaluate(()=>navigator.onLine),false);
  await page.waitForFunction(()=>[...Object.keys(localStorage)].some(key=>
    key.startsWith('fraktum-studio:')&&localStorage.getItem(key).includes('Работа без сети')));
  assert.equal(fixture.tables.lit_studio_drafts[0].revision,confirmed);
  await context.setOffline(false);
  fixture.offline=false;
  await waitForSave(page);
  assert.ok(fixture.tables.lit_studio_drafts[0].revision>confirmed);
  await page.reload();
  await openStudio(page);
  assert.equal(await edit(page).locator('strong').textContent(),'Работа без сети');
});

test('deleting text pulls a linked continuation onto the current page and can be undone',async t=>{
  const {page,errors}=await harness.scenario(t);
  await newDocument(page);
  const start='Начало абзаца. '.repeat(150);
  const end='Продолжение — сцена у озера. '.repeat(20);
  await paste(page,`<p>${start}${end}</p>`);
  await page.waitForFunction(()=>document.querySelectorAll('.page-list-item').length>=2);
  const original=(await stateOf(page)).work.documentPages;
  const nextText=original[1].canvas.objects[0].plainText.trim();
  await page.locator('.page-list-item[data-index="0"]').click();
  await edit(page).press('Control+a');
  await edit(page).press('Backspace');
  const changed=await stateOf(page);
  const current=changed.work.documentPages[0].canvas.objects[0].plainText;
  assert.ok(current.includes(nextText.slice(0,80)),current.slice(0,150));
  await edit(page).press('Control+z');
  const undone=(await stateOf(page)).work.documentPages;
  assert.deepEqual(undone.map(page=>[page.id,page.canvas.objects[0].textDocument]),original.map(page=>[page.id,page.canvas.objects[0].textDocument]));
  assert.deepEqual(errors,[]);
});

test('long tables and nested numbered lists paginate without losing content',async t=>{
  const {page,errors}=await harness.scenario(t);
  await newDocument(page);
  const table=`<table><tbody>${Array.from({length:75},(_,i)=>`<tr><td>Ячейка ${i+1}а</td><td><strong>Ячейка ${i+1}б</strong></td></tr>`).join('')}</tbody></table>`;
  const list=`<ol start="9"><li><p>Внешний пункт</p><ol start="12">${Array.from({length:60},(_,i)=>`<li><p>Вложенный пункт ${i+1}</p></li>`).join('')}</ol></li><li><p>Второй внешний пункт</p></li></ol>`;
  await paste(page,table+list);
  await page.waitForFunction(()=>document.querySelectorAll('.page-list-item').length>=4);
  const model=await stateOf(page);
  const text=model.work.documentPages.map(sheet=>sheet.canvas.objects[0].plainText).join('\n');
  assert.equal(text.match(/Ячейка /g).length,150);
  assert.equal(text.match(/Вложенный пункт /g).length,60);
  assert.ok(model.work.documentPages.filter(sheet=>sheet.html.includes('<table')).length>1);
  assert.ok(model.work.documentPages.some(sheet=>/<ol start="[2-9]\d"/.test(sheet.html)));
  assert.match(text,/Второй внешний пункт/);
  await edit(page).press('Control+z');
  assert.equal((await stateOf(page)).work.documentPages.length,1);
  await edit(page).press('Control+Shift+z');
  assert.equal((await stateOf(page)).work.documentPages.length,model.work.documentPages.length);
  assert.deepEqual(errors,[]);
});

test('changing paper measures text and retains free illustration coordinates and undo',async t=>{
  const {page,errors}=await harness.scenario(t);
  await newDocument(page);
  const text='Книжный абзац. '.repeat(55);
  await edit(page).fill(text);
  await page.locator('#mediaUpload').setInputFiles('public/icons/icon-192.png');
  await page.locator('#freePageCanvas .canvas-image-object').waitFor();
  const geometry=await page.locator('#freePageCanvas .canvas-image-object').getAttribute('data-x');
  await ribbon(page,'Макет').click();
  await action(page,'studio-margins').click();
  await page.locator('#studioMarginsForm [name="format"]').selectOption('a5');
  await page.locator('#studioMarginsForm [name="orientation"]').selectOption('landscape');
  await page.locator('#studioMarginsForm [name="fontSize"]').fill('34');
  await page.locator('#studioMarginsForm [name="header"]').fill('Черновой экземпляр');
  await page.locator('#studioMarginsForm button[type=submit],#studioMarginsForm button.primary').first().click();
  await page.waitForSelector('.studio-page-header');
  const result=await stateOf(page);
  assert.equal(result.work.documentPages[0].paper.width,210);
  assert.ok(result.work.documentPages.length>1);
  assert.equal(await page.locator('#freePageCanvas .canvas-image-object').getAttribute('data-x'),geometry);
  assert.equal(result.work.documentPages.map(sheet=>sheet.canvas.objects.find(object=>object.role==='body').plainText).join(' ').replace(/\s+/g,' ').trim(),text.trim());
  await page.locator('[data-cmd="undo"]').click();
  assert.equal((await stateOf(page)).work.documentPages[0].paper,undefined);
  assert.deepEqual(errors,[]);
});
