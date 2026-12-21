import test from 'node:test';
import assert from 'node:assert/strict';
import {canUseStudio} from '../../src/editor/StudioAccess.js';

test('Studio permits verified authors and staff independently of verification',()=>{
  assert.equal(canUseStudio(null),false);
  assert.equal(canUseStudio({role:'reader',verified:false,isAdmin:false}),false);
  assert.equal(canUseStudio({role:'author',verified:false,isAdmin:false}),false);
  assert.equal(canUseStudio({role:'author',verified:true,isAdmin:false}),true);
  assert.equal(canUseStudio({role:'reader',verified:false,isAdmin:true}),true);
});

test('sidebar and direct Studio page use the same permission predicate',async()=>{
  globalThis.localStorage={getItem:()=>null,setItem(){}};
  globalThis.__FRAKTUM_CONFIG__={VITE_SUPABASE_URL:'https://studio.test.supabase.co',VITE_SUPABASE_PUBLISHABLE_KEY:'test'};
  const {state}=await import('../../src/state.js');
  const {createPage}=await import('../../src/pages.js');
  for(const [role,verified,isAdmin,allowed] of [
    ['reader',false,false,false],['author',false,false,false],['author',true,false,true],['reader',false,true,true]
  ]){
    state.user={id:'fixture',nickname:'Fixture',role,verified,isAdmin,xp:0};
    const html=createPage();
    assert.equal(html.includes('data-page="create"'),allowed);
    assert.equal(html.includes('data-action="new-work"'),allowed);
    assert.equal(html.includes('id="privateNotes"'),!allowed);
  }
});
