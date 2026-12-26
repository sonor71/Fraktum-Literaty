import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {BACKEND_ORIGIN,createBackendFixture,createBrowserHarness,USER_ID} from './browser-harness.js';

let harness;
test.before(async()=>{harness=await createBrowserHarness();});
test.after(async()=>harness?.close());

test('ads stay outside Studio and disappear after a test payment',async t=>{
  const fixture=createBackendFixture();
  const imagePath=USER_ID+'/2b119e19-fe69-460b-b8a4-c86c965d6b73.png';
  fixture.premium={active:false,price:199,checkout_mode:'test',payments:[]};
  fixture.ads=['left','home-recommendations','home-progress'].map((placement,index)=>({
    id:'c'+index,title:'Литературный фестиваль',advertiser:'Организатор',destination:'https://example.test/books',
    image_path:imagePath,placement
  }));
  fixture.objects.set('lit-ad-banners/'+imagePath,await readFile('public/icons/icon-192.png'));
  const {page,errors}=await harness.scenario(t,{viewport:{width:2560,height:1000},fixture});
  await page.locator('.ad-placement-left img').waitFor();
  await page.locator('.ad-placement-home-progress img').waitFor();
  assert.equal(await page.locator('.ad-placement').count(),3);
  assert.match(await page.locator('.ad-placement').first().textContent(),/Реклама/);

  await page.setViewportSize({width:768,height:900});
  await page.locator('.ad-placement').first().waitFor({state:'hidden'});
  await page.setViewportSize({width:390,height:844});
  assert.equal(await page.locator('.ad-placement:visible').count(),0);
  await page.setViewportSize({width:2560,height:1000});
  await page.locator('.menu-toggle').click();
  await page.locator('[data-action=navigate][data-page=create]').first().click();
  assert.equal(await page.locator('.ad-placement').count(),0);

  await page.locator('.menu-toggle').click();
  await page.locator('[data-action=navigate][data-page=premium]').click();
  await page.getByRole('button',{name:'Оформить в тестовом режиме'}).click();
  await page.getByRole('button',{name:'Отменить тестовую оплату'}).click();
  await page.getByRole('button',{name:'Оформить в тестовом режиме'}).click();
  await page.getByRole('button',{name:'Подтвердить тестовую оплату'}).click();
  await page.getByText('Premium активен',{exact:true}).waitFor();
  let requests=0;
  page.on('request',request=>{if(request.url().includes('/lit-ad-banners/'))requests++;});
  const slots=page.waitForResponse(response=>response.url()===BACKEND_ORIGIN+'/rest/v1/rpc/lit_ad_slots');
  await page.locator('.menu-toggle').click();
  await page.locator('[data-action=navigate][data-page=home]').click();
  await slots;
  assert.equal(await page.locator('.ad-placement').count(),0);
  assert.equal(requests,0);
  assert.deepEqual(errors,[]);
  assert.deepEqual(fixture.failures,[]);
});

test('a session that starts with Premium never loads the advertising module or images',async t=>{
  const fixture=createBackendFixture();
  fixture.premium={active:true,price:199,checkout_mode:'test',payments:[]};
  const scenario=await harness.scenario(t,{viewport:{width:2560,height:1000},fixture});
  const {page,errors}=scenario;
  const status=page.waitForResponse(response=>response.url()===BACKEND_ORIGIN+'/rest/v1/rpc/lit_ad_slots');
  await page.reload();
  await status;
  assert.equal(await page.locator('.ad-placement').count(),0);
  assert.equal(await page.evaluate(()=>globalThis.performance.getEntriesByType('resource').some(entry=>
    entry.name.includes('/monetization/AdSlots.js')||entry.name.includes('/lit-ad-banners/'))),false);
  assert.deepEqual(errors,[]);
  assert.deepEqual(fixture.failures,[]);
});

test('authorized staff upload and save an advertising campaign',async t=>{
  const fixture=createBackendFixture();
  fixture.monetizationAdmin=true;
  const {page,errors}=await harness.scenario(t,{fixture,path:'/#/admin'});
  await page.getByRole('button',{name:'Новая кампания'}).click();
  const form=page.locator('[data-money-form=save-campaign]');
  for(const [name,value] of Object.entries({title:'Фестиваль',advertiser:'Редакция',destination:'https://example.test',
    starts_at:'2026-01-01T09:00',ends_at:'2026-12-30T09:00'}))await form.locator('[name='+name+']').fill(value);
  await form.locator('[name=banner]').setInputFiles('public/icons/icon-192.png');
  await form.locator('[name=placements][value=left]').check();
  await form.locator('[name=enabled]').check();
  await form.getByRole('button',{name:'Сохранить кампанию'}).click();
  await page.getByRole('heading',{name:'Фестиваль'}).waitFor();
  assert.ok(fixture.objects.has('lit-ad-banners/'+fixture.campaigns[0].image_path));
  assert.deepEqual(fixture.campaigns[0].placements,['left']);
  assert.deepEqual(errors,[]);
  assert.deepEqual(fixture.failures,[]);
});
