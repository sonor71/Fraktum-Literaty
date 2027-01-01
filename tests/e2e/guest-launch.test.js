import test from 'node:test';
import assert from 'node:assert/strict';
import {createBrowserHarness,createBackendFixture,POST_ID,USER_ID} from './browser-harness.js';

const work='7b300901-a7cc-452d-aa38-7d6747c3b860';
const version='7b300901-a7cc-452d-aa38-7d6747c3b861';
const privateWork='7b300901-a7cc-452d-aa38-7d6747c3b862';
const club='7b300901-a7cc-452d-aa38-7d6747c3b863';
const message='Зарегистрируйтесь или войдите, чтобы выполнить это действие';
let harness;
test.before(async()=>{harness=await createBrowserHarness();});
test.after(async()=>harness?.close());

function data(){
  const fixture=createBackendFixture();
  fixture.tables.lit_works=[
    {id:work,author_id:USER_ID,title:'Открытая книга',status:'published',kind:'story',genres:['Фэнтези'],summary:'Публичное описание'},
    {id:privateWork,author_id:USER_ID,title:'Секретный черновик',status:'draft',kind:'story',genres:[]}
  ];
  fixture.tables.lit_work_versions=[
    {id:version,work_id:work,title:'Открытая книга',version_no:1,plain_text:'Опубликованный текст книги.',published_at:'2026-10-26T10:00:00Z',content:{}}
  ];
  fixture.tables.lit_comments=[{id:'7b300901-a7cc-452d-aa38-7d6747c3b864',post_id:POST_ID,nickname:'Читатель',body:'Открытый комментарий'}];
  fixture.publicClubs=[{id:club,slug:'public-fandom',name:'Открытый фандом',format:'fandom',access:'public',
    description:'О сообществе',sections:['feed'],age_rating:'general',members:1,can_write:false}];
  fixture.publicArticles=[{slug:'public-article',title:'Публичная статья',markdown:'Текст опубликованной статьи',
    version:1,current_version:1,assets:[],related:[]}];
  return fixture;
}

for(const viewport of [{width:1440,height:950},{width:375,height:812}]){
  test(`guest can browse and dismiss action prompts at ${viewport.width}px`,async t=>{
    const {page,fixture,errors,baseURL}=await harness.scenario(t,{authenticated:false,fixture:data(),viewport});
    await page.getByRole('heading',{name:'Главная',exact:true}).waitFor();
    await page.getByText('Проверка стабильной ссылки на публикацию.').waitFor();
    const like=page.locator('[data-action="like-post"]');
    await like.click();
    await page.getByText(message,{exact:true}).waitFor();
    await page.keyboard.press('Escape');
    await page.getByText(message,{exact:true}).waitFor({state:'hidden'});
    assert.ok(await like.isVisible());
    await page.locator('[data-action="open-post-comments"]').click();
    await page.getByText('Открытый комментарий',{exact:true}).waitFor();
    await page.getByRole('button',{name:'Написать комментарий'}).click();
    await page.getByText(message,{exact:true}).waitFor();
    await page.getByRole('button',{name:'Зарегистрироваться',exact:true}).last().click();
    await page.getByRole('button',{name:/Читатель/}).waitFor();
    await page.getByRole('button',{name:/Продолжить просмотр/}).click();
    await page.getByRole('heading',{name:'Главная',exact:true}).waitFor();
    assert.equal(await page.getByText(message,{exact:true}).count(),0);

    const search=page.getByRole('textbox',{name:'Поиск книг и авторов'});
    await search.fill('Открытая');
    await search.press('Enter');
    await page.getByRole('heading',{name:'Открытая книга',exact:true}).waitFor();
    assert.equal(await page.getByText('Секретный черновик').count(),0);
    await page.goto(baseURL+'/read/'+work);
    await page.getByText('Опубликованный текст книги.',{exact:true}).waitFor();
    await page.reload();
    await page.getByText('Опубликованный текст книги.',{exact:true}).waitFor();
    await page.goto(baseURL+'/work/'+privateWork);
    await page.getByText('Произведение недоступно',{exact:true}).waitFor();
    await page.goto(baseURL+'/author/regression');
    await page.getByRole('heading',{name:'Regression Author',exact:true}).waitFor();
    await page.getByRole('heading',{name:'Открытая книга',exact:true}).waitFor();
    assert.equal(await page.getByText('Секретный черновик').count(),0);
    await page.goto(baseURL+'/community/public-fandom/wiki/public-article');
    await page.getByText('Текст опубликованной статьи',{exact:true}).waitFor();
    await page.getByRole('button',{name:'Вступить'}).click();
    await page.getByText(message,{exact:true}).waitFor();
    await page.keyboard.press('Escape');
    await page.getByText(message,{exact:true}).waitFor({state:'hidden'});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth));
    const forbidden=fixture.requests.filter(r=>r.pathname.startsWith('/rest/v1/')&&!r.pathname.endsWith('/lit_guest_read'));
    assert.deepEqual(forbidden,[]);
    assert.deepEqual(fixture.failures,[]);
    assert.deepEqual(errors,[]);
  });
}

test('Premium routes and advertising stay dormant for signed-in and anonymous visitors',async t=>{
  const fixture=data();
  fixture.ads=[{placement:'left',title:'Campaign'}];
  for(const authenticated of [false,true]){
    const {page,baseURL}=await harness.scenario(t,{authenticated,fixture,viewport:{width:1600,height:950},path:'/#/premium'});
    await page.getByRole('heading',{name:'Главная',exact:true}).waitFor();
    assert.equal(await page.getByText('FLiterature Premium',{exact:true}).count(),0);
    assert.equal(await page.locator('[data-page=premium],.ad-placement').count(),0);
    await page.goto(baseURL+'/subscription-terms');
    await page.getByText('Подключение подписки временно закрыто.').waitFor();
  }
  assert.equal(fixture.requests.some(r=>/lit_subscription|lit_ad_slots|billing\/checkout/.test(r.pathname)),false);
});

test('a signed-in reader can follow, reload and unfollow a public profile',async t=>{
  const fixture=data();
  const author='7b300901-a7cc-452d-aa38-7d6747c3b865';
  fixture.tables.lit_profiles.push({id:author,username:'public-author',nickname:'Публичный автор',author_verified:true});
  const {page,errors}=await harness.scenario(t,{fixture,path:'/author/public-author'});
  await page.getByRole('heading',{name:'Публичный автор',exact:true}).waitFor();
  await page.getByRole('button',{name:'Подписаться',exact:true}).click();
  await page.getByRole('button',{name:'Отписаться',exact:true}).waitFor();
  assert.ok(fixture.tables.lit_follows.some(row=>row.follower_id===USER_ID&&row.following_id===author));
  await page.reload();
  await page.getByRole('button',{name:'Отписаться',exact:true}).click();
  await page.getByRole('button',{name:'Подписаться',exact:true}).waitFor();
  assert.equal(fixture.tables.lit_follows.length,0);
  assert.deepEqual(fixture.failures,[]);
  assert.deepEqual(errors,[]);
});

test('late public feed responses leave the sign-in form and entered address intact',async t=>{
  const {page,context}=await harness.scenario(t,{authenticated:false,fixture:data()});
  let release,seen;
  const delayed=new Promise(resolve=>{release=resolve;});
  const intercepted=new Promise(resolve=>{seen=resolve;});
  await context.route('**/rest/v1/rpc/lit_guest_read',async route=>{
    if(route.request().method()==='POST'&&route.request().postDataJSON().p_kind==='feed'){
      seen();
      await delayed;
    }
    await route.fallback();
  });
  await page.reload();
  await intercepted;
  await page.getByRole('button',{name:'Войти',exact:true}).click();
  const address=page.locator('#loginOtpRequestForm [name=identifier]');
  await address.fill('retain@example.test');
  const response=page.waitForResponse(r=>r.request().method()==='POST'&&
    r.url().endsWith('/lit_guest_read')&&r.request().postDataJSON().p_kind==='feed');
  release();
  await response;
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  assert.equal(await address.inputValue(),'retain@example.test');
});
