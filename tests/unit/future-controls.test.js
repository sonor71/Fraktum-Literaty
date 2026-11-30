import test from 'node:test';
import assert from 'node:assert/strict';
globalThis.localStorage = {getItem: () => null};
const {state} = await import('../../src/state.js');
const pages = await import('../../src/pages.js');
const {catalogue,clubHeader}=await import('../../src/communities/CommunityView.js');
const {routeFromLocation,routeUrl}=await import('../../src/navigation/Navigation.js');
state.user = {id:'reader',role:'reader',xp:0};

test('community pages mount the server-backed view and stable routes preserve selected replies', () => {
  state.communities = [{id:'old-local',name:'Local record',description:'Old data',type:'Читатели',privacy:'public',members:1}];
  state.ui.selectedCommunityId = 'lit-club';
  const list=pages.communitiesPage(),detail=pages.communityDetail();
  assert.match(list,/id="communityHost"/);
  assert.match(list,/data-page="communities"/);
  assert.doesNotMatch(list,/Local record|Создать · Скоро/);
  assert.match(detail,/data-address="lit-club"/);
  const address='/community/lit-club/discussions/a1100000-0000-4000-8000-000000000111?reply=aa000000-0000-4000-8000-000000000001';
  assert.equal(routeUrl(routeFromLocation(new URL(address,'https://literary.test'))),address);
  assert.equal(state.communities[0].members,1);
});

test('club catalogue renders server metrics and the header hides restricted actions',()=>{
  const row={id:'id',slug:'lit-club',name:'Клуб <Утро>',description:'Описание',members:19,access:'request',category:'club',sections:['feed','chat']};
  const list=catalogue({tab:'all',query:'',category:'',sort:'popular',offset:0},[row]);
  assert.match(list,/19 участников/);
  assert.match(list,/Клуб &lt;Утро&gt;/);
  assert.match(list,/Подать заявку/);
  const head=clubHeader(row,'overview');
  assert.doesNotMatch(head,/href="[^"]*\/chat"|>Управление</);
  const staff=clubHeader({...row,my_role:'owner'},'overview');
  assert.match(staff,/href="[^"]*\/chat"/);
  assert.match(staff,/>Управление</);
});
