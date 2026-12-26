import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createBackendFixture,createBrowserHarness} from './browser-harness.js';

const documents={offer:'Публичная оферта',privacy:'Политика конфиденциальности',
  terms:'Пользовательское соглашение','subscription-terms':'Условия подписки'};

test('guest opens each legal URL directly and follows footer links without an Auth session',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'literary-legal-browser-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'publication.json');
  await writeFile(file,JSON.stringify({
    merchant:{approved:true,name:'Тестовый Получатель',inn:'000000000000',npdConfirmed:true,email:'pay@example.test',phone:'+70000000000'},
    documents:Object.fromEntries(Object.keys(documents).map(path=>[path,{approved:true,version:'fixture-1',
      text:'Тестовый текст <img src="/should-not-load" onerror="alert(1)">'}]))
  }));
  const harness=await createBrowserHarness({environment:{LIT_PUBLIC_LEGAL_FILE:file}});
  t.after(()=>harness.close());
  const context=await harness.browser.newContext({viewport:{width:360,height:800},isMobile:true,hasTouch:true});
  const page=await context.newPage();
  const requests=[];
  page.on('request',request=>requests.push(request.url()));
  for(const [path,title] of Object.entries({requisites:'Реквизиты',...documents,support:'Поддержка'})){
    const response=await page.goto(harness.baseURL+'/'+path);
    assert.equal(response.status(),200);
    await page.getByRole('heading',{name:title,exact:true}).waitFor();
    assert.equal(await page.locator('a[aria-current=page]').getAttribute('href'),'/'+path);
  }
  await page.getByRole('link',{name:'Реквизиты'}).click();
  await page.getByText('Тестовый Получатель').waitFor();
  assert.equal(await page.getByRole('link',{name:'+70000000000'}).getAttribute('href'),'tel:+70000000000');
  await page.getByRole('link',{name:'Условия подписки',exact:true}).click();
  await page.getByText(/Тестовый текст <img/).waitFor();
  assert.equal(await page.locator('main img').count(),0);
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth));
  assert.equal(requests.some(url=>/\/(auth|rest)\/v1\/|\/src\/app\.js|should-not-load/.test(new URL(url).pathname)),false);
  await context.close();
});

test('default configuration exposes links and unpublished status; signed-in shell keeps them too',async t=>{
  const harness=await createBrowserHarness({environment:{LIT_PUBLIC_LEGAL_FILE:''}});
  t.after(()=>harness.close());
  const guest=await harness.scenario(t,{authenticated:false,fixture:createBackendFixture()});
  await guest.page.getByRole('link',{name:'Реквизиты'}).click();
  await guest.page.getByText('Реквизиты получателя платежей пока не опубликованы.').waitFor();
  const signed=await harness.scenario(t,{fixture:createBackendFixture()});
  await signed.page.getByRole('link',{name:'Публичная оферта'}).click();
  await signed.page.getByText('Утверждённая редакция документа пока не опубликована.').waitFor();
});
