import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {createServer} from 'node:http';
import {createBrowserHarness,createBackendFixture,PROFILE} from './browser-harness.js';
import {attachCollaborationSocket} from '../../server/collaboration/socket.js';
import {createCollaborationStore} from '../../server/collaboration/store.js';
import {CollaborationError} from '../../server/collaboration/store.js';
import {collaborationDatabase,author,collaborator,outsider,collaborationProject,paths,sample,asset} from '../helpers/collaboration-database.js';

const controls=(page,action)=>page.locator(`[data-collab-action="${action}"]`);
const text=page=>page.locator('[data-collab-editor] .ProseMirror');
const state=page=>page.locator('[data-collab-status]');
const projectPath=`/#/create/collaboration/${collaborationProject}`;
const accounts=Object.values(paths);
const manuscript=structuredClone(sample);
manuscript.documentPages[0].canvas.objects.push({id:'draft-illustration',type:'image',assetPath:asset,storagePath:asset,
  url:'/__lit_work_asset__/'+asset,alt:'Иллюстрация маяка',x:120,y:130,w:120,h:180,rotation:0,z:2});
const illustration=await fs.readFile('public/icons/icon-192.png');
const credentials=new Map(accounts.map(account=>[`fixture-${account.username}`,account.id]));
const auth=async token=>{
  const id=credentials.get(token);
  if(!id)throw new CollaborationError('session');
  return {id,expiresAt:Date.now()+300_000};
};

function fixture(account,db){
  const base=createBackendFixture({posts:false,profile:PROFILE});
  base.tables.lit_profiles=accounts.map(record=>({...PROFILE,id:record.id,username:record.username,nickname:record.name,
    account_role:record.role,author_verified:record.role==='author'}));
  base.session={...base.session,access_token:`fixture-${account.username}`,user:{id:account.id}};
  if(account.id===author)base.tables.lit_studio_drafts.push({id:collaborationProject,author_id:author,revision:1,snapshot:manuscript});
  base.objects.set('lit-work-assets/'+asset,illustration);
  const handle=base.handle;
  const args={
    lit_start_collaboration:['p_draft','p_revision'],lit_list_collaboration:[],
    lit_collaboration_members:['p_project'],lit_change_collaborator:['p_project','p_user','p_action','p_role'],
    lit_save_studio_draft:['p_id','p_revision','p_mutation','p_snapshot','p_action','p_public']
  };
  base.handle=async route=>{
    const request=route.request();
    const routeName=new URL(request.url()).pathname.split('/').at(-1);
    if(request.method()!=='POST'||!Object.hasOwn(args,routeName))return handle(route);
    const payload=request.postDataJSON();
    const headers={'access-control-allow-origin':'*','access-control-allow-headers':'*'};
    try{
      const result=await db.call(account.id,routeName,args[routeName].map(key=>payload[key]));
      return route.fulfill({status:200,json:result,headers});
    }catch(error){return route.fulfill({status:error.code==='PT409'?409:403,json:{code:error.code,message:error.message},headers});}
  };
  return base;
}

async function listen(server,port=0){
  await new Promise(resolve=>server.listen(port,'127.0.0.1',resolve));
  return server.address().port;
}
const stop=(server,sync)=>{
  sync.close();
  return new Promise(resolve=>server.close(resolve));
};
const waitText=(page,needle)=>page.waitForFunction(value=>document.querySelector('[data-collab-editor] .ProseMirror')?.textContent.includes(value),needle);
const saved=page=>page.waitForFunction(()=>document.querySelector('[data-collab-status]')?.dataset.collabStatus==='saved');
const choosePage=async (page,index,needle)=>{
  await page.locator('[data-collab-page]').selectOption(String(index));
  await waitText(page,needle);
};

test('two browser sessions converge across editing, restart, offline recovery and role revocation',async t=>{
  const db=await collaborationDatabase();
  let server=createServer(),sync,harness;
  t.after(async()=>{
    await harness?.close();
    if(server.listening)await stop(server,sync);
    await db.close();
  });
  await db.save(author,0,manuscript);
  const port=await listen(server);
  harness=await createBrowserHarness({environment:{VITE_COLLABORATION_URL:`ws://127.0.0.1:${port}`}});
  const mount=()=>attachCollaborationSocket(server,{store:createCollaborationStore(db.pool,{compactEvery:3}),authenticate:auth,
    origin:harness.baseURL,heartbeat:400});
  sync=mount();
  const owner=await harness.scenario(t,{fixture:fixture(paths.author,db),path:'/#/create'});
  const guest=await harness.scenario(t,{fixture:fixture(paths.collaborator,db),path:'/#/create/collaboration/inbox',
    viewport:{width:430,height:932},isMobile:true,hasTouch:true});
  owner.page.on('dialog',dialog=>dialog.accept());
  await owner.page.locator('[data-action="collaboration-start"]').click();
  await waitText(owner.page,'Ветер у маяка.');
  await owner.page.locator('[data-collab-manager] summary').click();
  await owner.page.locator('[data-collab-invite] [name="username"]').fill('ivan');
  await owner.page.locator('[data-collab-invite] button[type="submit"]').click();
  await owner.page.getByText('Иван Серов · Приглашён').waitFor();
  await controls(guest.page,'refresh').click();
  await guest.page.getByText('Новое приглашение').waitFor();
  await controls(guest.page,'accept').click();
  await controls(guest.page,'open').click();
  await waitText(guest.page,'Ветер у маяка.');
  await Promise.all([text(guest.page).press('Control+Home'),text(owner.page).press('Control+Home')]);
  await Promise.all([owner.page.keyboard.insertText('Утренний '),guest.page.keyboard.insertText('Морской ')]);
  await Promise.all([waitText(owner.page,'Морской'),waitText(guest.page,'Утренний')]);
  await Promise.all([saved(owner.page),saved(guest.page)]);
  assert.equal(await text(owner.page).textContent(),await text(guest.page).textContent());
  await owner.page.getByRole('button',{name:/Иван Серов/}).waitFor();
  await owner.page.locator('.studio-collab-caret').waitFor();
  if(process.env.FRAKTUM_COLLAB_SCREENSHOTS==='1'){
    await fs.mkdir('docs/screenshots',{recursive:true});
    await owner.page.locator('[data-collab-manager] summary').click();
    await owner.page.evaluate(()=>window.scrollTo(0,0));
    await guest.page.evaluate(()=>window.scrollTo(0,0));
    await owner.page.screenshot({path:'docs/screenshots/collaboration-author.png',animations:'disabled'});
    await guest.page.screenshot({path:'docs/screenshots/collaboration-coauthor.png',animations:'disabled'});
  }
  await text(owner.page).press('Control+z');
  await guest.page.waitForFunction(()=>!document.querySelector('[data-collab-editor] .ProseMirror')?.textContent.includes('Утренний'));
  assert.match(await text(guest.page).textContent(),/Морской/);
  await text(owner.page).press('Control+Shift+z');
  await waitText(guest.page,'Утренний');
  await text(owner.page).press('Control+a');
  await controls(owner.page,'command').filter({hasText:'Жирный'}).click();
  await text(guest.page).locator('strong').waitFor();
  const image=owner.page.getByRole('button',{name:'Иллюстрация маяка'});
  await image.scrollIntoViewIfNeeded();
  const box=await image.boundingBox();
  await owner.page.mouse.move(box.x+box.width/2,box.y+box.height/2);
  await owner.page.mouse.down();
  await owner.page.mouse.move(box.x+box.width/2+45,box.y+box.height/2+20,{steps:5});
  await owner.page.mouse.up();
  await Promise.all([owner.page,guest.page].map(page=>
    page.waitForFunction(()=>parseFloat(document.querySelector('[data-collab-action="image"]')?.style.left)>20)));
  const guestImage=guest.page.getByRole('button',{name:'Иллюстрация маяка'});
  assert.equal(await image.getAttribute('style'),await guestImage.getAttribute('style'));
  await choosePage(guest.page,1,'Глава на другом берегу.');
  await text(guest.page).press('Control+End');
  await guest.page.keyboard.insertText(' Дописано во второй главе.');
  await saved(guest.page);
  await choosePage(owner.page,1,'Дописано во второй главе.');
  await guest.page.locator('[data-collab-discussions] summary').click();
  await owner.page.locator('[data-collab-discussions] summary').click();
  await text(guest.page).press('Control+a');
  const draft=guest.page.locator('[data-collab-discuss]');
  await draft.locator('[name=body]').fill('Приватное предложение: убрать повтор.');
  await draft.locator('[name=suggest]').check();
  await draft.locator('[name=replacement]').fill('Глава на другом берегу без повтора.');
  await draft.locator('button[type=submit]').click();
  await owner.page.getByText('Приватное предложение: убрать повтор.').waitFor({timeout:8000}).catch(async cause=>{
    const error=await guest.page.locator('[data-collab-error]').textContent();
    throw new Error(`Discussion did not reach the owner. Guest status: ${error}. Browser errors: ${guest.errors.join(', ')}`,{cause});
  });
  await controls(owner.page,'thread-accept').click();
  await waitText(guest.page,'Глава на другом берегу без повтора.');
  await owner.page.getByText(/Исправление принято/).waitFor();
  await owner.page.locator('[data-collab-history] summary').click();
  await owner.page.locator('[data-collab-history-list]').getByText(/Мария Волкова.*Текст/).first().waitFor();
  await owner.page.locator('[data-collab-export] select').selectOption('txt');
  const downloading=owner.page.waitForEvent('download');
  await owner.page.locator('[data-collab-export] button').click();
  const download=await downloading;
  const exported=await fs.readFile(await download.path(),'utf8');
  assert.match(exported,/Глава на другом берегу без повтора/);
  assert.doesNotMatch(exported,/Приватное предложение|Приватный сюжет/);
  await owner.page.locator('[data-collab-mode]').selectOption('bookPages');
  await waitText(owner.page,'Свободные страницы книги.');
  await owner.page.locator('[data-collab-mode]').selectOption('documentPages');
  await waitText(owner.page,'Морской');
  await choosePage(guest.page,0,'Утренний');
  await text(owner.page).press('Control+z');
  await text(guest.page).locator('strong').waitFor({state:'hidden'});
  await text(owner.page).press('Control+Shift+z');
  await text(guest.page).locator('strong').waitFor();

  await stop(server,sync);
  await Promise.all([state(owner.page).filter({hasText:'Работа без интернета'}).waitFor(),state(guest.page).filter({hasText:'Работа без интернета'}).waitFor()]);
  await text(owner.page).press('Control+End');
  await owner.page.keyboard.insertText(' Запись в офлайне.');
  await text(guest.page).press('Control+End');
  await guest.page.keyboard.insertText(' Не потерять после перезагрузки.');
  assert.equal(await guest.page.evaluate(()=>Object.keys(localStorage).some(key=>key.includes(':pending:'))),true);
  await guest.page.reload();
  server=createServer();sync=mount();await listen(server,port);
  await Promise.all([waitText(guest.page,'Запись в офлайне.'),waitText(owner.page,'Не потерять после перезагрузки.')]);
  await Promise.all([saved(owner.page),saved(guest.page)]);
  assert.equal(await text(owner.page).textContent(),await text(guest.page).textContent());
  assert.equal(await guest.page.evaluate(()=>Object.keys(localStorage).some(key=>key.includes(':pending:'))),false);
  assert.equal(await guest.page.evaluate(()=>document.documentElement.scrollWidth>window.innerWidth),false);

  const observer=await harness.scenario(t,{fixture:fixture(paths.outsider,db),path:projectPath});
  await observer.page.getByText('Доступ отозван',{exact:true}).waitFor();
  assert.equal(await text(observer.page).count(),0);
  await db.change(author,collaborator,'role','observer');
  await guest.page.locator('[data-collab-permission]').filter({hasText:'Наблюдатель'}).waitFor();
  assert.equal(await text(guest.page).getAttribute('contenteditable'),'false');
  await db.change(author,collaborator,'role','coauthor');
  await guest.page.locator('[data-collab-permission]').filter({hasText:'Соавтор'}).waitFor();
  await stop(server,sync);
  await state(guest.page).filter({hasText:'Работа без интернета'}).waitFor();
  await text(guest.page).press('Control+End');
  const privateTyping=' Мой собственный ввод без доступа.';
  await guest.page.keyboard.insertText(privateTyping);
  await db.change(author,collaborator,'remove');
  server=createServer();sync=mount();await listen(server,port);
  await guest.page.getByText('Доступ отозван',{exact:true}).waitFor();
  assert.equal(await text(guest.page).count(),0);
  const recovery=guest.page.locator('[data-collab-recovery] textarea');
  await recovery.waitFor();
  assert.equal(await recovery.inputValue(),privateTyping);
  await saved(owner.page);
  assert.doesNotMatch(await text(owner.page).textContent(),/Мой собственный ввод/);
  assert.ok(owner.errors.every(message=>/WebSocket|ERR_CONNECTION_REFUSED|404 \(Not Found\)/.test(message)),owner.errors.join('\n'));
  assert.ok(guest.errors.every(message=>/WebSocket|ERR_CONNECTION_REFUSED|404 \(Not Found\)/.test(message)),guest.errors.join('\n'));
});
