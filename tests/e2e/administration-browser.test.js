import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {createBrowserHarness,createBackendFixture,PROFILE} from './browser-harness.js';
import {administrationDatabase,owner,reader} from '../helpers/administration-database.js';

const args={
  admin_access:[],admin_read:['p_section','p_data'],admin_write:['p_action','p_operation','p_data'],
  account_portal:['p_action','p_operation','p_data'],platform_notice:[]
};
const headers={'access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-allow-methods':'GET,POST,OPTIONS'};
function fixture(actor,db){
  const backend=createBackendFixture({profile:PROFILE,posts:false});
  backend.session={...backend.session,user:{id:actor}};
  backend.tables.lit_profiles=[{...PROFILE,id:actor,account_role:'reader',author_verified:false,nickname:actor===owner?'Администратор стенда':'Читатель стенда'}];
  const ordinary=backend.handle;
  backend.handle=async route=>{
    const request=route.request(),name=new URL(request.url()).pathname.match(/\/rpc\/lit_(.+)$/)?.[1];
    if(request.method()==='POST'&&name&&Object.hasOwn(args,name)){
      try{
        const data=request.postDataJSON()||{};
        const value=await db.call(actor,name,args[name].map(key=>data[key]??null));
        return route.fulfill({status:200,json:value,headers});
      }catch(error){
        return route.fulfill({status:error.code==='42501'?403:error.code==='PT401'?401:400,headers,json:{message:error.message}});
      }
    }
    return ordinary(route);
  };
  return backend;
}

test('administrative decisions and private support work across desktop and mobile account sessions',async t=>{
  const db=await administrationDatabase();
  await db.boot(owner);
  const harness=await createBrowserHarness();
  t.after(async()=>{await harness.close();await db.close();});
  const desktop=await harness.scenario(t,{path:'/#/admin',fixture:fixture(owner,db)});
  const user=await harness.scenario(t,{path:'/#/admin',fixture:fixture(reader,db),viewport:{width:430,height:932},isMobile:true,hasTouch:true});
  const a=desktop.page,b=user.page;
  a.on('dialog',dialog=>dialog.accept());
  await a.getByRole('heading',{name:'Динамика регистраций'}).waitFor();
  await b.getByText('Административные полномочия отсутствуют.').waitFor();
  assert.equal(await b.getByRole('navigation',{name:'Разделы управления'}).getByRole('button').count(),0);
  if(process.env.FRAKTUM_ADMIN_SCREENSHOTS==='1'){
    await fs.mkdir('docs/screenshots',{recursive:true});
    await a.screenshot({path:'docs/screenshots/administration-overview.png',animations:'disabled'});
  }
  const tab=(page,label)=>page.getByRole('navigation',{name:'Разделы управления'}).getByRole('button',{name:label,exact:true});
  await tab(a,'Пользователи').click();
  await a.getByRole('searchbox',{name:'Поиск',exact:true}).fill('ivan');
  await a.getByRole('button',{name:'Найти',exact:true}).click();
  const person=a.getByRole('row').filter({hasText:'Иван Серов'});
  await person.getByRole('button',{name:'Открыть',exact:true}).click();
  await a.getByRole('button',{name:'Вынести решение'}).click();
  await a.getByLabel('Основание',{exact:true}).fill('Проверка правил публикации');
  await a.getByRole('button',{name:'Подтвердить',exact:true}).click();
  await a.getByText('Действие сохранено.').waitFor();
  await b.goto(desktop.baseURL+'/#/assistance');
  await b.getByText('Проверка правил публикации',{exact:true}).waitFor();
  await b.getByRole('button',{name:'Новое обращение',exact:true}).click();
  await b.getByLabel('Тема',{exact:true}).fill('Уточнение правил');
  await b.getByLabel('Описать вопрос',{exact:true}).fill('Как исправить опубликованный материал?');
  await b.getByRole('button',{name:'Отправить',exact:true}).click();
  await b.getByText('Отправлено.',{exact:true}).waitFor();
  await tab(a,'Поддержка').click();
  await a.getByRole('row').filter({hasText:'Обращение №'}).getByRole('button',{name:'Открыть',exact:true}).click();
  assert.equal(await a.getByText('Как исправить опубликованный материал?',{exact:true}).count(),0);
  await a.getByRole('button',{name:'Взять обращение',exact:true}).click();
  await a.getByRole('button',{name:'Подтвердить',exact:true}).click();
  await a.getByText('Как исправить опубликованный материал?',{exact:false}).waitFor();
  await a.getByRole('button',{name:'Ответить',exact:true}).click();
  await a.getByRole('textbox',{name:'Ответ',exact:true}).fill('Отправьте исправленную редакцию.');
  await a.getByRole('button',{name:'Подтвердить',exact:true}).click();
  await a.getByText('Отправьте исправленную редакцию.',{exact:false}).waitFor();
  await b.reload();
  await b.getByRole('button',{name:'Открыть обращение',exact:true}).click();
  await b.getByText('Отправьте исправленную редакцию.',{exact:true}).waitFor();
  assert.equal(await b.evaluate(()=>document.documentElement.scrollWidth>window.innerWidth),false);
  const phone=await harness.scenario(t,{path:'/#/admin',fixture:fixture(owner,db),viewport:{width:430,height:932},isMobile:true,hasTouch:true});
  await tab(phone.page,'Журнал действий').click();
  await phone.page.getByRole('heading',{name:'Журнал действий',exact:true}).waitFor();
  await phone.page.getByRole('row').filter({hasText:'Ответ поддержки'}).waitFor();
  const search=await phone.page.getByRole('searchbox',{name:'Поиск',exact:true}).boundingBox();
  const filter=await phone.page.getByLabel('Тип',{exact:true}).boundingBox();
  assert.ok(search.x+search.width<=filter.x||search.y+search.height<=filter.y);
  assert.equal(await phone.page.evaluate(()=>document.documentElement.scrollWidth>window.innerWidth),false);
  if(process.env.FRAKTUM_ADMIN_SCREENSHOTS==='1'){
    await phone.page.screenshot({path:'docs/screenshots/administration-mobile.png',animations:'disabled'});
  }
});
