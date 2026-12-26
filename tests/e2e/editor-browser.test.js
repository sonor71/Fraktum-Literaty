import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createBrowserHarness,USER_ID} from './browser-harness.js';

let harness;
before(async()=>{harness=await createBrowserHarness();});
after(async()=>{await harness?.close();});

async function newProject(page,type='work',mode='document'){
  await page.locator('.menu-toggle').click();
  await page.locator('[data-action="navigate"][data-page="create"]').first().click();
  await page.locator('.studio-projects [data-action="new-work"]').click();
  await page.locator(`[data-action="set-create-type"][data-type="${type}"]`).click();
  await page.locator(`[data-action="start-create-project"][data-mode="${mode}"]`).click();
  await page.waitForSelector('#freePageCanvas');
  if(mode==='book')await page.locator('[data-action="book-page-select"][data-index="2"]').click();
}

async function imageModel(page){
  return page.evaluate(async()=>{
    const {state}=await import('/src/state.js');
    const work=state.studioWorks.find(work=>work.id===document.querySelector('#workEditor').dataset.id);
    const pages=work.editorMode==='book'?work.bookPages:work.documentPages;
    return pages[state.ui.bookPageIndex||0].canvas.objects.find(object=>object.type==='image');
  });
}

for(const {type,mode,width} of [{type:'work',mode:'document',width:1366},{type:'draft',mode:'document',width:360},{type:'fragment',mode:'document',width:390},{type:'work',mode:'book',width:430}]){
  test(`browser: ${type}/${mode} uploads, wraps, moves, resizes and restores durable media`,async t=>{
    const {page,fixture,errors}=await harness.scenario(t,{viewport:{width,height:900}});
    await newProject(page,type,mode);
    await page.locator('.canvas-text-content').first().fill('Текст страницы. '.repeat(40));
    await page.locator('#mediaUpload').setInputFiles('public/icons/icon-192.png');
    const image=page.locator('#freePageCanvas > .canvas-image-object').first();
    await image.waitFor();
    const initial=await imageModel(page);
    assert.ok(initial.assetPath.startsWith('11111111-1111-4111-8111-111111111111/'));
    assert.match(initial.url,/^\/__lit_work_asset__\//);
    await page.waitForFunction(()=>document.querySelector('#freePageCanvas .canvas-image-object img')?.naturalWidth>0);
    assert.ok(initial.pageId);assert.equal(initial.width,280);
    assert.equal(fixture.objects.size,1);
    await image.click();
    await page.locator('#canvasImageLayout').selectOption('flow');
    await page.locator('#canvasImageWrap').selectOption('left');
    assert.equal((await imageModel(page)).x,72);
    assert.ok(await page.locator('.canvas-wrap-proxy').count()>0);
    await page.locator('#canvasImageWrap').selectOption('right');
    assert.equal((await imageModel(page)).x,408);
    await page.locator('#canvasImageLayout').selectOption('free');
    await image.scrollIntoViewIfNeeded();
    let rect=await image.boundingBox();
    await page.mouse.move(rect.x+rect.width/2,rect.y+rect.height/2);await page.mouse.down();
    await page.mouse.move(rect.x+rect.width/2-60,rect.y+rect.height/2+70,{steps:6});await page.mouse.up();
    const moved=await imageModel(page);assert.equal(moved.layoutMode,'free');assert.notEqual(moved.y,initial.y);
    await page.locator('#canvasObjectKind').click();
    await page.keyboard.press('Control+z');assert.equal((await imageModel(page)).y,initial.y);
    await page.keyboard.press('Control+Shift+z');assert.equal((await imageModel(page)).y,moved.y);
    await image.scrollIntoViewIfNeeded();
    const handle=image.locator('.handle-se');rect=await handle.boundingBox();
    await page.mouse.move(rect.x+rect.width/2,rect.y+rect.height/2);await page.mouse.down();
    await page.mouse.move(rect.x+rect.width/2+35,rect.y+rect.height/2+35,{steps:5});await page.mouse.up();
    const resized=await imageModel(page);assert.notEqual(resized.width,initial.width);
    assert.ok(resized.x>=0&&resized.y>=0&&resized.x+resized.width<=760&&resized.y+resized.height<=1080);
    await page.locator('#canvasImageCaption').fill('Сохранённая подпись');await page.locator('#canvasImageCaption').press('Tab');
    await page.waitForFunction(()=>document.querySelector('[data-studio-save-status]')?.textContent==='Черновик сохранён в облаке');
    const saved=await imageModel(page);
    const record=fixture.tables.lit_studio_drafts[0];
    assert.ok(record);assert.equal(JSON.stringify(record.snapshot).includes('data:image'),false);
    const contentPages=mode==='book'?record.snapshot.bookPages:record.snapshot.documentPages;
    assert.equal(contentPages.flatMap(page=>page.canvas.objects).find(object=>object.type==='image').assetPath,saved.assetPath);
    assert.equal(fixture.tables.lit_studio_drafts.length,1);
    assert.equal(fixture.tables.lit_works.length+fixture.tables.lit_fragments.length,0);
    await page.reload();
    await page.locator('.menu-toggle').click();
    await page.locator('[data-action="navigate"][data-page="create"]').first().click();
    if(mode==='book')await page.locator('[data-action="book-page-select"][data-index="2"]').click();
    await page.waitForSelector('#freePageCanvas > .canvas-image-object');
    const restored=await imageModel(page);
    assert.equal(restored.assetPath,saved.assetPath);assert.equal(restored.width,saved.width);assert.equal(restored.y,saved.y);assert.equal(restored.caption,'Сохранённая подпись');
    await page.locator('#freePageCanvas > .canvas-image-object').click();
    await page.locator('[data-action="canvas-duplicate"]').click();
    assert.equal(await page.locator('#freePageCanvas > .canvas-image-object').count(),2);
    await page.locator('[data-action="canvas-delete"]').click();
    assert.equal(await page.locator('#freePageCanvas > .canvas-image-object').count(),1);
    const other=await harness.scenario(t,{fixture});
    await other.page.locator('.menu-toggle').click();
    await other.page.locator('[data-action="navigate"][data-page="create"]').click();
    if(mode==='book')await other.page.locator('[data-action="book-page-select"][data-index="2"]').click();
    await other.page.waitForSelector('#freePageCanvas > .canvas-image-object');
    assert.equal((await imageModel(other.page)).assetPath,saved.assetPath);
    assert.deepEqual(other.errors,[]);
    assert.deepEqual(errors,[]);assert.deepEqual(fixture.failures,[]);
  });
}

test('browser: failed editor image renders an actionable error instead of filename rectangle',async t=>{
  const {page,errors,fixture}=await harness.scenario(t);
  await newProject(page);
  await page.route('**/storage/v1/object/sign/lit-work-assets/**',route=>route.fulfill({status:404,body:''}));
  await page.locator('#mediaUpload').setInputFiles('public/icons/icon-192.png');
  await page.waitForSelector('.canvas-image-object > .media-load-error');
  assert.match(await page.locator('.canvas-image-object > .media-load-error').textContent(),/Загрузите его повторно/);
  assert.deepEqual(fixture.failures,[]);
  // The intentionally rejected image request is the only expected console error.
  assert.equal(errors.filter(message=>!message.includes('404')).length,0);
});

test('browser: legacy HTML figure keeps its original snapshot until image recovery succeeds',async t=>{
  const {page,fixture,errors}=await harness.scenario(t);
  const source=`data:image/png;base64,${fs.readFileSync('public/icons/icon-192.png').toString('base64')}`;
  const snapshot=JSON.stringify({works:[{id:'legacy-work',authorId:USER_ID,title:'Старый черновик',editorMode:'document',creationType:'draft',status:'draft',publicationStatus:'draft',content:'Старый текст',documentPages:[{id:'legacy-page',html:`<h2><strong>Старый текст</strong></h2><p style="text-align:right"><em>Старая строка</em></p><figure class="embedded-media wrap-left" style="width:40%"><img src="${source}" alt="Старое фото"><figcaption>Старая подпись</figcaption></figure>`}],mediaLibrary:[]}],ui:{page:'create',selectedStudioWorkId:'legacy-work'}});
  await page.evaluate(snapshot=>localStorage.setItem('d20-platform-v4',snapshot),snapshot);
  await page.reload();
  await page.locator('.menu-toggle').click();
  await page.locator('[data-action="navigate"][data-page="create"]').click();
  await page.waitForSelector('.legacy-media-warning');
  assert.equal(await page.evaluate(()=>localStorage.getItem('d20-platform-v4')),snapshot);
  const image=await imageModel(page);assert.equal(image.caption,'Старая подпись');assert.equal(image.layoutMode,'flow');assert.equal(image.wrapMode,'left');
  const legacyText=page.locator('#freePageCanvas .canvas-text-content');
  await legacyText.locator('h2 strong').waitFor();
  await legacyText.press('Control+End');
  await legacyText.press('Enter');
  await page.keyboard.insertText('Правки до восстановления');
  await page.waitForFunction(()=>document.querySelector('[data-studio-save-status]')?.textContent.includes('на этом устройстве'));
  assert.equal(await page.evaluate(()=>localStorage.getItem('d20-platform-v4')),snapshot);
  await page.locator('[data-action="restore-legacy-media"]').click();
  await page.waitForSelector('.legacy-media-warning',{state:'detached'});
  await page.waitForFunction(()=>document.querySelector('[data-studio-save-status]')?.textContent==='Черновик сохранён в облаке');
  const restored=await imageModel(page);
  assert.ok(restored.assetPath);assert.equal(restored.caption,'Старая подпись');assert.equal(restored.legacyMediaKey,undefined);
  assert.equal((await page.evaluate(()=>localStorage.getItem('d20-platform-v4'))).includes('data:image'),false);
  const migrated=fixture.tables.lit_studio_drafts[0].snapshot.documentPages[0].canvas.objects.find(object=>object.type==='text');
  assert.equal(migrated.textDocument.version,1);
  assert.match(migrated.html,/<h2><strong>Старый текст<\/strong><\/h2>/);
  assert.match(migrated.html,/text-align: right/);
  assert.match(migrated.html,/Правки до восстановления/);
  assert.equal(fixture.objects.size,1);assert.deepEqual(errors,[]);assert.deepEqual(fixture.failures,[]);
});

test('browser: clipboard file uploads to Storage; pasted HTML cannot persist inline images',async t=>{
  const {page,fixture,errors}=await harness.scenario(t);
  await newProject(page);
  const bytes=[...fs.readFileSync('public/icons/icon-192.png')];
  await page.locator('.canvas-text-content').focus();
  await page.evaluate(bytes=>{
    const data=new globalThis.DataTransfer();data.items.add(new File([new Uint8Array(bytes)],'clipboard.png',{type:'image/png'}));
    document.querySelector('.canvas-text-content').dispatchEvent(new globalThis.ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));
  },bytes);
  await page.waitForSelector('#freePageCanvas > .canvas-image-object');
  assert.equal(fixture.objects.size,1);assert.ok((await imageModel(page)).assetPath);
  await page.locator('.canvas-text-content').focus();
  await page.evaluate(()=>{
    const content=document.querySelector('.canvas-text-content'),range=document.createRange();range.selectNodeContents(content);range.collapse(false);window.getSelection().removeAllRanges();window.getSelection().addRange(range);
    const data=new globalThis.DataTransfer();data.setData('text/html','<p>Текст из буфера</p><img src="data:image/png;base64,AAAA">');
    content.dispatchEvent(new globalThis.ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));
  });
  assert.equal(await page.locator('.canvas-text-content img').count(),0);
  assert.match(await page.locator('#operationFeedback').textContent(),/Изображения вставляйте файлом/);
  await page.waitForFunction(()=>document.querySelector('[data-studio-save-status]')?.textContent==='Черновик сохранён в облаке');
  assert.equal(JSON.stringify(fixture.tables.lit_studio_drafts[0].snapshot).includes('data:image'),false);
  assert.deepEqual(errors,[]);assert.deepEqual(fixture.failures,[]);
});

test('browser: title, summary and taxonomy survive immediate menu rendering and navigation',async t=>{
  const {page,fixture,errors}=await harness.scenario(t,{viewport:{width:390,height:900}});
  await newProject(page,'draft');
  await page.locator('.project-meta > summary').click();
  await page.locator('#workEditor [name="title"]').fill('Название после правки');
  await page.locator('#workEditor [name="summary"]').fill('Описание, которое нельзя потерять при открытии меню.');
  await page.locator('#workEditor .taxonomy-choices label[data-taxonomy-label="фэнтези"]').click();
  await page.locator('.menu-toggle').click();
  await page.locator('[data-action="navigate"][data-page="home"]').click();
  await page.locator('.menu-toggle').click();
  await page.locator('[data-action="navigate"][data-page="create"]').click();
  assert.equal(await page.locator('#workEditor [name="title"]').inputValue(),'Название после правки');
  assert.equal(await page.locator('#workEditor [name="summary"]').inputValue(),'Описание, которое нельзя потерять при открытии меню.');
  assert.equal(await page.locator('#workEditor input[name="genres"][value="Фэнтези"]').isChecked(),true);
  for(let attempt=0;attempt<100&&!fixture.tables.lit_studio_drafts.length;attempt++)await new Promise(resolve=>setTimeout(resolve,50));
  assert.ok(fixture.tables.lit_studio_drafts.length);
  assert.equal(fixture.tables.lit_studio_drafts[0].snapshot.title,'Название после правки');
  assert.equal(fixture.tables.lit_studio_drafts[0].snapshot.summary,'Описание, которое нельзя потерять при открытии меню.');
  assert.deepEqual(fixture.tables.lit_studio_drafts[0].snapshot.genres,['Фэнтези']);
  assert.deepEqual(errors,[]);assert.deepEqual(fixture.failures,[]);
});

test('mobile: an unacknowledged edit survives immediate reload and saves on retry',async t=>{
  const {page,context,fixture}=await harness.scenario(t,{viewport:{width:390,height:844}});
  const endpoint='**/rest/v1/rpc/lit_save_studio_draft';
  const offline=route=>route.fulfill({status:503,json:{message:'Unavailable'},headers:{'access-control-allow-origin':'*'}});
  await context.route(endpoint,offline);
  await newProject(page);
  await page.locator('.canvas-text-content').fill('Последняя правка перед закрытием страницы');
  await page.reload();
  await page.locator('.menu-toggle').click();
  await page.locator('[data-action="navigate"][data-page="create"]').click();
  assert.match(await page.locator('.canvas-text-content').textContent(),/Последняя правка перед закрытием/);
  assert.equal(fixture.tables.lit_studio_drafts.length,0);
  await context.unroute(endpoint,offline);
  await page.locator('[data-action="save-work"]').click();
  await page.waitForFunction(()=>document.querySelector('[data-studio-save-status]')?.textContent==='Черновик сохранён в облаке');
  assert.match(fixture.tables.lit_studio_drafts[0].snapshot.content,/Последняя правка перед закрытием/);
  assert.equal(fixture.tables.lit_works.length,0);
});

test('desktop: explicit publication is immutable and a stale tab saves its work as a separate copy',async t=>{
  const {page,fixture}=await harness.scenario(t);
  await newProject(page);
  const editor=page.locator('.canvas-text-content');
  await editor.fill('Текст для публичной версии. '.repeat(6).trim());
  await page.locator('.project-meta > summary').click();
  await page.locator('[name="title"]').fill('Первая публикация');
  await page.locator('[name="summary"]').fill('Описание опубликованной версии');
  await page.locator('[data-taxonomy-label="фэнтези"] span').click();
  await page.locator('[name="contentRating"]').selectOption('mature');
  await page.locator('[data-action="save-work"]').click();
  await page.waitForFunction(()=>document.querySelector('[data-studio-save-status]')?.textContent==='Черновик сохранён в облаке');
  const stale=await harness.scenario(t,{fixture,path:'/#/create'});
  await stale.page.locator('.canvas-text-content').waitFor();

  await page.locator('[data-action="open-publish-checklist"]').click();
  await page.locator('[data-action="confirm-publish-work"]').click();
  await page.getByText('Произведение опубликовано в разделе «Читать»',{exact:true}).waitFor();
  assert.equal(fixture.tables.lit_work_versions.length,1);
  const published=structuredClone(fixture.tables.lit_work_versions[0]);
  assert.match(published.plain_text,/Текст для публичной версии/);
  assert.equal(fixture.tables.lit_works[0].content_rating,'mature');

  await editor.fill('Секретная правка автора');
  await page.locator('[data-action="save-work"]').click();
  await page.waitForFunction(()=>document.querySelector('[data-studio-save-status]')?.textContent==='Черновик сохранён в облаке');
  const staleEditor=stale.page.locator('.canvas-text-content');
  await staleEditor.fill('Правка из устаревшей вкладки');
  await stale.page.locator('[data-action="save-work"]').click();
  await stale.page.locator('[data-action="recover-draft-copy"]').waitFor();
  await stale.page.locator('[data-action="recover-draft-copy"]').click();
  await stale.page.waitForFunction(()=>document.querySelector('[data-studio-save-status]')?.textContent==='Черновик сохранён в облаке');
  assert.deepEqual(fixture.tables.lit_work_versions,[published]);
  assert.equal(fixture.tables.lit_studio_drafts.length,2);
  assert.deepEqual(fixture.tables.lit_studio_drafts.map(item=>item.snapshot.content).sort(),
    ['Правка из устаревшей вкладки','Секретная правка автора']);
});

test('desktop: open and close evaluation only exposes the selected excerpt',async t=>{
  const {page,fixture}=await harness.scenario(t);
  await newProject(page);
  await page.locator('.canvas-text-content').fill('Полная неопубликованная рукопись');
  await page.locator('[data-action="publish-evaluation"]').click();
  await page.locator('#evaluationPublishForm [name="excerpt"]').fill('Разрешённый отрывок для читателей');
  await page.locator('#evaluationPublishForm button').click();
  await page.locator('[data-action="close-evaluation"]').waitFor();
  assert.equal(fixture.tables.lit_work_versions.at(-1).plain_text,'Разрешённый отрывок для читателей');
  assert.deepEqual(fixture.tables.lit_work_versions.at(-1).content,{});
  assert.equal(fixture.tables.lit_works[0].status,'draft');
  await page.locator('[data-action="close-evaluation"]').click();
  await page.locator('[data-action="close-evaluation"]').waitFor({state:'detached'});
  assert.equal(fixture.tables.lit_work_versions.some(row=>row.evaluation_open),false);
  assert.match(fixture.tables.lit_studio_drafts[0].snapshot.content,/Полная неопубликованная рукопись/);
});

for(const mode of ['document','book']){
  test(`Studio ${mode} deletes inline, background and free images and retains the private asset`,async t=>{
    const {page,fixture,errors}=await harness.scenario(t);
    await newProject(page,'work',mode);
    const library=page.locator('.canvas-media-card');
    const original=page.locator('#freePageCanvas .canvas-image-object');
    const background=page.locator('#freePageCanvas .page-background-image');
    const editor=page.locator('#freePageCanvas .ProseMirror').first();
    const inline=editor.locator('.studio-inline-image');
    assert.equal(await library.count(),0);
    await editor.fill('Страница с иллюстрациями.');
    await page.locator('#mediaUpload').setInputFiles('public/icons/icon-192.png');
    await original.waitFor();
    await original.click();
    await original.locator('[data-action=canvas-delete-image]').click();
    await original.waitFor({state:'detached'});
    await page.keyboard.press('Control+z');
    await original.waitFor();
    await original.click();
    await page.keyboard.press('Backspace');
    await original.waitFor({state:'detached'});
    await library.locator('[data-action=set-page-background]').click();
    await background.waitFor();
    await editor.press('End');
    await library.locator('[data-action=insert-inline-media]').click();
    await inline.waitFor();
    await inline.click();
    await page.locator('[data-action=remove-inline-media]').click();
    await inline.waitFor({state:'detached'});
    await editor.press('Control+z');
    await inline.waitFor();
    await editor.press('Control+y');
    await inline.waitFor({state:'detached'});
    await library.locator('[data-action=remove-library-media]').click();
    assert.equal(await library.count(),1);
    await page.locator('[data-action=clear-page-background]').click();
    await background.waitFor({state:'detached'});
    await page.keyboard.press('Control+z');
    await background.waitFor();
    await page.keyboard.press('Control+y');
    await background.waitFor({state:'detached'});
    await library.locator('[data-action=remove-library-media]').click();
    await library.waitFor({state:'detached'});
    await page.keyboard.press('Control+z');
    await library.waitFor();
    await page.keyboard.press('Control+y');
    await library.waitFor({state:'detached'});
    await page.waitForFunction(()=>document.querySelector('[data-studio-save-status]')?.textContent==='Черновик сохранён в облаке');
    assert.equal(fixture.objects.size,1);
    const draftId=fixture.tables.lit_studio_drafts[0].id;
    const snapshot=fixture.tables.lit_studio_drafts.find(draft=>draft.id===draftId).snapshot;
    const activePage=(mode==='book'?snapshot.bookPages:snapshot.documentPages).find(item=>item.canvas.objects.some(object=>object.html?.includes('Страница с иллюстрациями')));
    assert.equal(activePage.canvas.background.image,'');
    assert.ok(activePage.canvas.objects.every(object=>object.type!=='image'&&!object.html?.includes('data-work-asset')));
    assert.deepEqual(snapshot.mediaLibrary,[]);
    await page.reload();
    await page.locator('.menu-toggle').click();
    await page.locator('[data-action=navigate][data-page=create]').first().click();
    if(mode==='book')await page.locator('[data-action=book-page-select][data-index="2"]').click();
    await editor.waitFor();
    assert.equal(await original.count()+await inline.count()+await background.count(),0);
    assert.deepEqual(errors,[]);
    assert.deepEqual(fixture.failures,[]);
  });
}
