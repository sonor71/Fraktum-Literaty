import test from 'node:test';
import assert from 'node:assert/strict';
import {createBrowserHarness,createBackendFixture,PROFILE} from './browser-harness.js';

function staffFixture(role){
  const fixture=createBackendFixture({profile:{...PROFILE,account_role:'reader',author_verified:false}});
  const ordinary=fixture.handle;
  fixture.handle=async route=>{
    const request=route.request();
    if(request.method()==='POST'&&new URL(request.url()).pathname==='/rest/v1/rpc/lit_admin_access'){
      return route.fulfill({status:200,json:role?{role,permissions:[]}: {},
        headers:{'access-control-allow-origin':'*','access-control-allow-headers':'*'}});
    }
    return ordinary(route);
  };
  return fixture;
}

test('staff open existing Studio and save via the menu on desktop and phone; reader is redirected to notes',async t=>{
  const harness=await createBrowserHarness();
  t.after(()=>harness.close());
  for(const [role,viewport] of [['owner',{width:1366,height:900}],['moderator',{width:430,height:932}]]){
    const fixture=staffFixture(role);
    const {page}=await harness.scenario(t,{viewport,fixture,isMobile:role==='moderator',hasTouch:role==='moderator'});
    await page.locator('.menu-toggle').click();
    await page.locator('.sidebar [data-page="create"]').click();
    await page.locator('.studio-projects [data-action="new-work"]').click();
    await page.locator('[data-action="set-create-type"][data-type="work"]').click();
    await page.locator('[data-action="start-create-project"][data-mode="document"]').click();
    await page.waitForSelector('#workEditor');
    await page.locator('.canvas-text-content').first().fill('Тестовый черновик сотрудника');
    await page.waitForFunction(()=>document.querySelector('[data-studio-save-status]')?.textContent.includes('Черновик сохранён в облаке'));
    assert.equal(fixture.tables.lit_studio_drafts.length,1);
    assert.equal(fixture.tables.lit_profiles[0].author_verified,false);
  }
  const {page}=await harness.scenario(t,{path:'/#/create',fixture:staffFixture(null)});
  await page.locator('.sidebar [data-page="notes"]').waitFor({state:'attached'});
  assert.equal(await page.locator('.sidebar [data-page="create"]').count(),0);
  assert.equal(await page.locator('#workEditor,.studio-projects').count(),0);
});
