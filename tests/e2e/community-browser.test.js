import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {createBrowserHarness,createBackendFixture,PROFILE} from './browser-harness.js';
import {communityDatabase,people} from '../helpers/community-database.js';

const rpcFields={
  notices:['p_club','p_channel','p_mode'],
  spaces:['p_tab','p_query','p_category','p_sort','p_offset','p_format','p_ownership'],
  flood_pass:['p_action','p_club','p_data'],voice:['p_club','p_action','p_data'],wiki:['p_club','p_action','p_data'],bot_portal:['p_action','p_data'],bot_interaction:['p_channel','p_command','p_args','p_id'],
  list:['p_tab','p_query','p_category','p_sort','p_offset'],get:['p_address'],save:['p_id','p_data'],
  member_change:['p_id','p_action','p_target','p_data'],roster:['p_id','p_view','p_query','p_role','p_offset'],
  section:['p_club','p_section','p_data'],activity:['p_club','p_section','p_action','p_data'],reserve_asset:['p_path']
};
const file='public/icons/icon-192.png';
const form=(page,mode)=>page.locator(`[data-club-form="${mode}"]`);
const action=(page,name)=>page.locator(`[data-club-action="${name}"]`);
const clubSlug='lit-morning';
const clubPath='/community/'+clubSlug;
const hdr={'access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-allow-methods':'GET,POST,OPTIONS'};

function communityFixture(person,db,objects){
  const fixture=createBackendFixture({posts:false,profile:PROFILE});
  fixture.session={...fixture.session,user:{id:person.id}};
  fixture.tables.lit_profiles=people.map(profile=>({...PROFILE,...profile,account_role:profile.role,author_verified:profile.role==='author'}));
  const original=fixture.handle;
  fixture.handle=async route=>{
    const request=route.request(),url=new URL(request.url());
    const rpc=url.pathname.match(/^\/rest\/v1\/rpc\/lit_community_(.+)$/);
    const storage=url.pathname.match(/^\/storage\/v1\/object\/(sign\/)?lit-community-media\/(.+)$/);
    if(request.method()==='OPTIONS')return original(route);
    try{
      if(rpc&&Object.hasOwn(rpcFields,rpc[1])){
        const fields=request.postDataJSON()||{};
        const response=await db.rpc(person.id,rpc[1],rpcFields[rpc[1]].map(key=>fields[key]??null));
        return route.fulfill({status:200,json:response,headers:hdr});
      }
      if(storage){
        const key=decodeURIComponent(storage[2]);
        if(!storage[1]&&request.method()==='POST'){
          await db.acting(person.id,sql=>sql.query("insert into storage.objects(bucket_id,name) values('lit-community-media',$1)",[key]));
          objects.set(key,{body:request.postDataBuffer(),type:request.headers()['content-type']});
          return route.fulfill({status:200,json:{Key:'lit-community-media/'+key},headers:hdr});
        }
        if(storage[1]&&request.method()==='POST'){
          const found=await db.acting(person.id,sql=>sql.query("select name from storage.objects where bucket_id='lit-community-media' and name=$1",[key]));
          if(found.rows.length!==1)throw Object.assign(new Error('Private object'),{code:'42501'});
          return route.fulfill({status:200,json:{signedURL:'/object/sign/lit-community-media/'+key+'?token=fixture-community'},headers:hdr});
        }
        if(storage[1]&&request.method()==='GET'&&objects.has(key)&&url.searchParams.get('token')==='fixture-community'){
          const file=objects.get(key);
          return route.fulfill({status:200,body:file.body,contentType:file.type,headers:hdr});
        }
      }
      if(url.pathname==='/rest/v1/lit_notifications'&&request.method()==='GET'){
        const rows=await db.admin(sql=>sql.query('select * from public.lit_notifications where user_id=$1 order by created_at desc',[person.id]));
        return route.fulfill({status:200,json:rows.rows,headers:hdr});
      }
    }catch(error){
      return route.fulfill({status:error.code==='42501'?403:error.code==='23505'?409:400,json:{code:error.code,message:error.message},headers:hdr});
    }
    return original(route);
  };
  return fixture;
}

async function section(page,label){
  await page.getByRole('navigation',{name:'Разделы сообщества'}).getByRole('link',{name:label,exact:true}).click();
}
const submit=(page,mode)=>form(page,mode).locator('button[type=submit]').click();
const filled=async(page,mode,field,value)=>form(page,mode).locator(`[name="${field}"]`).fill(value);
const currentClub=async(db,actor)=>db.get(actor,clubSlug);

test('two browser accounts manage a real SQL-backed club, private attachments, roles, conversations and events',async t=>{
  const db=await communityDatabase();
  const harness=await createBrowserHarness();
  const objects=new Map();
  t.after(async()=>{await harness.close();await db.close();});
  const owner=await harness.scenario(t,{path:'/#/communities',fixture:communityFixture(people[0],db,objects)});
  const student=await harness.scenario(t,{path:'/#/communities',viewport:{width:430,height:932},isMobile:true,hasTouch:true,fixture:communityFixture(people[1],db,objects)});
  const {page}=owner;
  const guest=student.page;
  page.on('dialog',dialog=>dialog.accept(dialog.type()==='prompt'?'Проверка правил':undefined));
  await action(page,'new-club').click();
  await filled(page,'settings','name','Литературный клуб «Маяк»');
  await filled(page,'settings','slug',clubSlug);
  await filled(page,'settings','description','Читаем современную прозу у моря и обсуждаем героев.');
  await filled(page,'settings','rules','Уважайте собеседников и отмечайте спойлеры.');
  await filled(page,'settings','genres','Фэнтези, Проза');
  await form(page,'settings').locator('[name=access]').selectOption('request');
  await form(page,'settings').locator('[name=avatar]').setInputFiles(file);
  await action(page,'preview-settings').click();
  await form(page,'settings').locator('.club-preview img').waitFor();
  await submit(page,'settings');
  await page.waitForURL('**'+clubPath);
  await page.getByRole('heading',{name:'Литературный клуб «Маяк»',exact:true}).waitFor();
  const club=await currentClub(db,people[0].id);
  assert.equal(club.members,1);
  const avatar=page.locator('.club-hero .club-avatar img');
  await avatar.evaluate(async image=>image.decode());
  assert.ok((await avatar.getAttribute('src')).includes('/sign/lit-community-media/'));

  await action(guest,'catalog-tab').filter({hasText:'Все сообщества'}).click();
  await form(guest,'catalog').locator('[name=query]').fill('фэнтези');
  await submit(guest,'catalog');
  await guest.getByRole('link',{name:'Литературный клуб «Маяк»'}).click();
  await action(guest,'membership').filter({hasText:'Подать заявку'}).click();
  await action(guest,'membership').filter({hasText:'Отозвать заявку'}).waitFor();
  assert.equal(await guest.getByRole('link',{name:'Чат',exact:true}).count(),0);
  await section(page,'Управление');
  await action(page,'manage-tab').filter({hasText:'Заявки'}).click();
  await page.getByText('Иван Серов',{exact:true}).waitFor();
  await action(page,'member-action').filter({hasText:'Одобрить'}).click();
  await page.getByText('Пока нет записей.').waitFor();
  await guest.reload();
  await guest.getByRole('link',{name:'Чат',exact:true}).waitFor();
  assert.equal((await currentClub(db,people[1].id)).my_role,'member');

  await section(page,'Лента');
  await action(page,'new-entry').click();
  await filled(page,'entry','body','Текст закрытого клуба <без HTML>');
  await form(page,'entry').locator('[name=attachments]').setInputFiles(file);
  await submit(page,'entry');
  const card=page.locator('.club-entry').filter({hasText:'Текст закрытого клуба <без HTML>'});
  await card.waitFor();
  const postId=await card.getAttribute('data-club-entry');
  await section(guest,'Лента');
  const signed=guest.locator('.club-attachments img');
  await signed.waitFor();
  await signed.evaluate(async image=>image.decode());
  assert.ok((await signed.getAttribute('src')).includes('/sign/lit-community-media/'));
  await action(guest,'open-replies').click();
  await filled(guest,'reply','body','Спасибо за публикацию!');
  await submit(guest,'reply');
  await guest.getByText('Спасибо за публикацию!',{exact:true}).waitFor();
  await guest.locator('.club-replies').getByRole('link',{name:'Ссылка',exact:true}).click();
  await guest.waitForURL(url=>url.pathname.endsWith('/feed/'+postId)&&url.searchParams.has('reply'));
  await guest.reload();
  await guest.getByText('Спасибо за публикацию!',{exact:true}).waitFor();

  await action(page,'new-entry').click();
  await form(page,'entry').locator('[name=type]').selectOption('poll');
  await filled(page,'entry','title','Следующее чтение');
  await filled(page,'entry','options','Роман\nСборник');
  await submit(page,'entry');
  await page.getByText('Следующее чтение',{exact:true}).waitFor();
  await guest.goto(owner.baseURL+clubPath+'/feed');
  await form(guest,'vote').locator('[value="2"]').check();
  await submit(guest,'vote');
  await form(guest,'vote').getByRole('status').last().filter({hasText:'1'}).waitFor();
  assert.equal(await form(guest,'vote').getByText('Участники голосования').count(),0);

  await section(page,'Чат');await section(guest,'Чат');
  await filled(guest,'message','body','Начинаем совместное чтение?');
  await submit(guest,'message');
  await page.getByText('Начинаем совместное чтение?',{exact:true}).waitFor();
  await page.locator('[data-club-message]').getByRole('link',{name:'Ссылка'}).click();
  await page.reload();
  await page.getByText('Начинаем совместное чтение?',{exact:true}).waitFor();
  await action(page,'new-channel').click();
  await filled(page,'channel','title','Редакция журнала');
  await form(page,'channel').locator('[name=read_roles][value=member]').uncheck();
  await submit(page,'channel');
  await action(page,'channel').filter({hasText:'Редакция журнала'}).waitFor();
  assert.equal(await action(guest,'channel').filter({hasText:'Редакция журнала'}).count(),0);

  await section(page,'События');
  await action(page,'new-event').click();
  await filled(page,'event','title','Вечер чтения');
  await form(page,'event').locator('[name=type]').selectOption('reading');
  await filled(page,'event','starts_at','2030-01-18T18:00');
  await submit(page,'event');
  await page.getByRole('heading',{name:'Вечер чтения'}).waitFor();
  await section(guest,'События');
  await action(guest,'event-state').filter({hasText:'Записаться'}).click();
  await action(guest,'event-state').filter({hasText:'Отменить запись'}).waitFor();
  assert.equal((await db.read(people[0].id,club.id,'events'))[0].participants,1);

  if(process.env.FRAKTUM_COMMUNITY_SCREENSHOTS==='1'){
    await fs.mkdir('docs/screenshots',{recursive:true});
    await page.goto(owner.baseURL+clubPath);
    await page.getByRole('heading',{name:'Литературный клуб «Маяк»'}).waitFor();
    await page.screenshot({path:'docs/screenshots/communities-desktop.png',animations:'disabled'});
    await guest.evaluate(()=>window.scrollTo(0,0));
    await guest.screenshot({path:'docs/screenshots/communities-phone.png',animations:'disabled'});
  }
  assert.equal(await guest.evaluate(()=>document.documentElement.scrollWidth>window.innerWidth),false);
  await section(page,'Управление');
  const memberRow=page.locator('.club-member').filter({hasText:people[1].nickname});
  await action(memberRow,'member-action').filter({hasText:'Заблокировать'}).click();
  await memberRow.waitFor({state:'hidden'});
  await action(page,'manage-tab').filter({hasText:'Блокировки'}).click();
  await memberRow.getByRole('button',{name:'Разблокировать'}).waitFor();
  await guest.goto(owner.baseURL+clubPath+'/chat');
  await guest.getByText('Раздел недоступен для текущей роли.').waitFor();
  assert.equal(await guest.getByText('Начинаем совместное чтение?',{exact:true}).count(),0);
  await assert.rejects(db.member(people[1].id,club.id,'join'),error=>error.code==='42501');
  assert.ok(!owner.errors.some(error=>/is not defined|Cannot read|Uncaught/.test(error)),owner.errors.join('\n'));
});

test('communication tabs create three formats and publish reviewed Wiki content from two accounts',async t=>{
  const db=await communityDatabase({wiki:true,bots:true});
  const harness=await createBrowserHarness();
  const objects=new Map();
  t.after(async()=>{await harness.close();await db.close();});
  const desktop=await harness.scenario(t,{path:'/#/communities',fixture:communityFixture(people[0],db,objects)});
  const phone=await harness.scenario(t,{path:'/#/communities',viewport:{width:430,height:932},isMobile:true,hasTouch:true,fixture:communityFixture(people[1],db,objects)});
  const a=desktop.page,b=phone.page;
  for(const page of [a,b])page.on('dialog',dialog=>dialog.accept());
  async function create(page,format,title,slug,authorBadge=false){
    await action(page,'catalog-format').filter({hasText:format}).click();
    await action(page,'new-club').click();
    await filled(page,'settings','name',title);
    await filled(page,'settings','slug',slug);
    if(authorBadge)await form(page,'settings').locator('[name=author_space]').check();
    await submit(page,'settings');
    await page.getByRole('heading',{name:title,exact:true}).waitFor();
  }
  async function screenshot(page,name){
    if(process.env.FRAKTUM_COMMUNICATION_SCREENSHOTS!=='1')return;
    await fs.mkdir('docs/screenshots',{recursive:true});
    await page.evaluate(()=>window.scrollTo(0,0));
    await page.screenshot({path:'docs/screenshots/communication-'+name+'.png',animations:'disabled'});
  }
  await create(a,'Сообщества','Редакция журнала','paper-editors',true);
  await a.getByText('Авторское объединение',{exact:true}).waitFor();
  await screenshot(a,'community');
  await a.goto(desktop.baseURL+'/#/communities');
  await create(a,'Флуды','Флуд читателей','after-reading');
  await action(a,'flood-pass-list').click();
  await submit(a,'flood-pass');
  const code=await a.getByRole('textbox',{name:'Код приглашения',exact:true}).inputValue();

  await action(b,'catalog-format').filter({hasText:'Флуды'}).click();
  assert.equal(await b.getByRole('link',{name:'Флуд читателей',exact:true}).count(),0);
  await action(b,'redeem-flood').click();
  await filled(b,'redeem-flood','secret',code);
  await submit(b,'redeem-flood');
  await b.getByRole('heading',{name:'Текстовые каналы',exact:true}).waitFor();
  await action(b,'channel-notices').click();
  await form(b,'notices').locator('[name=mode]').selectOption('all');
  await submit(b,'notices');
  await b.getByText('Настройки уведомлений сохранены.',{exact:true}).waitFor();
  await screenshot(b,'flood-mobile');
  assert.equal(await b.evaluate(()=>document.documentElement.scrollWidth>window.innerWidth),false);

  await b.goto(desktop.baseURL+'/#/communities');
  await create(b,'Фандомы','Атлас ночных стран','night-atlas');
  await section(b,'Лента');
  await action(b,'new-entry').click();
  await form(b,'entry').locator('[name=fandom_kind]').selectOption('theory');
  await filled(b,'entry','body','Обсуждаем северное сияние в цикле.');
  await submit(b,'entry');
  await b.getByText('Обсуждаем северное сияние в цикле.',{exact:true}).waitFor();
  await a.goto(desktop.baseURL+'/community/night-atlas');
  await action(a,'membership').filter({hasText:'Вступить'}).click();
  await a.getByRole('link',{name:'Чат',exact:true}).waitFor();
  await section(a,'Энциклопедия');
  await a.getByRole('button',{name:'Предложить статью',exact:true}).click();
  await a.locator('[data-wiki-form="propose"] [name=title]').fill('Северные земли');
  await a.locator('[data-wiki-form="propose"] [name=slug]').fill('north-lands');
  await a.locator('[data-wiki-form="propose"] [name=markdown]').fill('## Местность\n\n| Время | Описание |\n|---|---|\n| Зима | Сияние |\n\n<script>window.poison=true</script>');
  await a.getByRole('button',{name:'Отправить на рассмотрение',exact:true}).click();
  await a.getByText('Предложение отправлено.',{exact:true}).waitFor();
  await section(b,'Энциклопедия');
  assert.equal(await b.getByRole('link',{name:'Северные земли',exact:true}).count(),0);
  await b.getByRole('button',{name:'Очередь Wiki',exact:true}).click();
  await b.getByRole('button',{name:'Открыть предложение',exact:true}).click();
  await b.getByRole('button',{name:'Одобрить',exact:true}).click();
  await a.goto(desktop.baseURL+'/community/night-atlas/wiki/north-lands');
  await a.getByRole('heading',{name:'Северные земли',exact:true}).waitFor();
  await a.getByRole('cell',{name:'Сияние',exact:true}).waitFor();
  assert.equal(await a.evaluate(()=>window.poison),undefined);
  await screenshot(a,'wiki');
  await a.getByRole('button',{name:'История',exact:true}).click();
  await a.getByText('Редакция 1',{exact:true}).waitFor();

  await a.goto(desktop.baseURL+'/#/developers');
  await a.getByRole('button',{name:'Создать приложение',exact:true}).click();
  await a.locator('[data-bot-form="save"] [name=name]').fill('Литературный бот');
  await a.locator('[data-bot-form="save"]').getByRole('button',{name:'Сохранить',exact:true}).click();
  await a.getByRole('button',{name:'Создать бота',exact:true}).click();
  await a.getByRole('button',{name:'Выпустить токен',exact:true}).click();
  const token=await a.getByRole('textbox',{name:'Скопируйте токен сейчас. Он показан один раз.',exact:true}).inputValue();
  assert.match(token,/^frk_bot_[a-f0-9]{64}$/);
  await a.getByRole('button',{name:'Готово',exact:true}).click();
  await screenshot(a,'developer');
  await a.getByRole('button',{name:'Отозвать токен',exact:true}).click();
  await a.getByRole('button',{name:'Выпустить токен',exact:true}).waitFor();
});
