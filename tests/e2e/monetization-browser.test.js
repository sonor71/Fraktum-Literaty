import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {BACKEND_ORIGIN,createBackendFixture,createBrowserHarness,USER_ID} from './browser-harness.js';

let harness;
test.before(async()=>{harness=await createBrowserHarness({environment:{VITE_COMMUNICATION_URL:BACKEND_ORIGIN,VITE_ENABLE_PREMIUM:'true',VITE_ENABLE_ADS:'true'}});});
test.after(async()=>harness?.close());

test('ads stay outside Studio; verified test payments never grant paid access',async t=>{
  const fixture=createBackendFixture();
  const imagePath=USER_ID+'/2b119e19-fe69-460b-b8a4-c86c965d6b73.png';
  fixture.premium={active:false,checkout_mode:'test',provider:'prodamus',payments:[],
    terms:{version:'sandbox-1',body:'Условия тестового магазина'}};
  fixture.ads=['left','home-recommendations','home-progress'].map((placement,index)=>({
    id:'c'+index,title:'Литературный фестиваль',advertiser:'Организатор',destination:'https://example.test/books',
    image_path:imagePath,placement
  }));
  fixture.objects.set('lit-ad-banners/'+imagePath,await readFile('public/icons/icon-192.png'));
  const {page,context,errors}=await harness.scenario(t,{viewport:{width:2560,height:1000},fixture});
  let checkout;
  await context.route(BACKEND_ORIGIN+'/v1/billing/checkout',async route=>{
    const headers={'access-control-allow-origin':'*','access-control-allow-methods':'POST,OPTIONS','access-control-allow-headers':'*'};
    if(route.request().method()==='OPTIONS')return route.fulfill({status:204,headers});
    checkout=route.request().postDataJSON();
    fixture.premium.payments.push({id:checkout.order,plan:checkout.plan,mode:'test',amount:139900,status:'paid'});
    return route.fulfill({json:{status:'succeeded'},headers});
  });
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
  await page.getByRole('heading',{name:'На два года'}).waitFor();
  assert.equal(await page.locator('.premium-plan').count(),4);
  await page.getByText('Экономия 48%',{exact:true}).waitFor();
  for(const viewport of [{width:768,height:900},{width:390,height:844}]){
    await page.setViewportSize(viewport);
    assert.ok(await page.locator('.premium-plan').last().evaluate(el=>el.getBoundingClientRect().right<=window.innerWidth));
  }
  await page.locator('[data-plan=annual]').click();
  await page.locator('.premium-confirm').getByText(/Без автопродления/).waitFor();
  assert.equal(await page.locator('.premium-confirm [name=recurring]').count(),0);
  await page.locator('.premium-confirm [name=terms]').check();
  await page.getByRole('button',{name:'Перейти к оплате'}).click();
  await page.getByText(/Оплачен.*тестовый/).waitFor();
  await page.getByText('Premium неактивен',{exact:true}).waitFor();
  assert.deepEqual(checkout,{order:checkout.order,plan:'annual',version:1,terms:'sandbox-1',accepted:true});
  assert.equal(Object.hasOwn(checkout,'amount'),false);
  assert.deepEqual(errors,[]);
  assert.deepEqual(fixture.failures,[]);
});

test('unavailable checkout keeps four disabled purchase buttons on desktop and phone',async t=>{
  const fixture=createBackendFixture();
  const {page}=await harness.scenario(t,{fixture,path:'/#/premium'});
  const buttons=page.getByRole('button',{name:'Подключить Premium'});
  for(const viewport of [{width:1280,height:900},{width:375,height:812}]){
    await page.setViewportSize(viewport);
    await page.getByText('Оплата временно недоступна.',{exact:true}).waitFor();
    assert.equal(await buttons.count(),4);
    for(const button of await buttons.all())assert.ok(await button.isDisabled());
    assert.match(await page.locator('.premium-plans').innerText(),/199\s*₽[\s\S]*799\s*₽[\s\S]*1\s*399\s*₽[\s\S]*2\s*499\s*₽/);
    assert.ok(await page.locator('.premium-plan').last().evaluate(el=>el.getBoundingClientRect().right<=window.innerWidth));
  }
});

test('an unsuccessful checkout preserves the active expiry and offers the pending payment',async t=>{
  const fixture=createBackendFixture();
  const expires=new Date(Date.now()+86400000).toISOString();
  fixture.premium={active:true,expires_at:expires,checkout_mode:'test',provider:'prodamus',payments:[],
    terms:{version:'sandbox-1',body:'Условия тестового магазина'}};
  const {page,context}=await harness.scenario(t,{fixture,path:'/#/premium',viewport:{width:390,height:844}});
  await context.route(BACKEND_ORIGIN+'/v1/billing/checkout',async route=>{
    const headers={'access-control-allow-origin':'*','access-control-allow-methods':'POST,OPTIONS','access-control-allow-headers':'*'};
    if(route.request().method()==='OPTIONS')return route.fulfill({status:204,headers});
    const {order}=route.request().postDataJSON();
    fixture.premium.pending_order={id:order,resumable:true};
    fixture.premium.payments.push({id:order,plan:'monthly',mode:'test',amount:19900,status:'pending'});
    return route.fulfill({status:502,json:{error:'billing'},headers});
  });
  const button=page.getByRole('button',{name:'Продлить Premium'}).first();
  await button.click();
  const form=page.locator('.premium-confirm');
  await form.locator('[name=terms]').check();
  await form.getByRole('button',{name:'Перейти к оплате'}).click();
  await page.getByText('Не удалось открыть страницу оплаты. Проверьте историю платежей.').waitFor();
  await page.getByText(new Date(expires).toLocaleString('ru-RU'),{exact:true}).waitFor();
  assert.ok(await button.isDisabled());
  assert.ok(await page.getByRole('button',{name:'Открыть незавершённый платёж'}).isEnabled());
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


test('authorized staff publish a versioned tariff price',async t=>{
  const fixture=createBackendFixture();
  fixture.monetizationAdmin=true;
  const {page,errors}=await harness.scenario(t,{fixture,path:'/#/admin'});
  await page.getByRole('button',{name:'Оплата и тарифы'}).click();
  const form=page.locator('[data-billing=price]');
  await form.locator('[name=amount]').fill('21900');
  await form.getByRole('button',{name:'Сохранить тариф'}).click();
  await page.getByText('Изменения сохранены.').waitFor();
  assert.equal(fixture.billingPlans[0].version,2);
  assert.equal(fixture.billingPlans[0].amount,21900);
  assert.deepEqual(errors,[]);
  assert.deepEqual(fixture.failures,[]);
});
