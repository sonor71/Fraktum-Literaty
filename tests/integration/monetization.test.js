import test from 'node:test';
import assert from 'node:assert/strict';
import {administrationDatabase,author,reader,owner,outsider} from '../helpers/administration-database.js';
import {migration} from '../helpers/studio-database.js';

const banner=owner+'/c34fcbbb-f54f-45bf-94fb-14745cda024f.png';
const denied={code:'42501'};
const campaign={title:'Книжная ярмарка',advertiser:'Организатор',disclosure:'Маркировка',
  image_path:banner,destination:'https://example.test/reading',placements:['left','home-progress'],sections:['home'],
  starts_at:'2000-01-01T00:00:00Z',ends_at:'2099-01-01T00:00:00Z',enabled:true};

test('campaign ACL, billing and expiry run through PostgreSQL RLS and the real RPCs',async t=>{
  const db=await administrationDatabase();
  t.after(()=>db.close());
  await db.admin(async sql=>sql.exec(await migration('20261226153000_monetization')));
  await db.admin(async sql=>sql.exec(await migration('20261226153100_studio_asset_history')));
  await db.boot(owner);
  const call=(actor,sql,params=[])=>db.acting(actor,async connection=>(await connection.query(sql,params)).rows[0]?.result);
  const admin=(actor,action,data={},operation=crypto.randomUUID())=>call(actor,'select public.lit_monetization_admin($1,$2,$3) result',[action,data,operation]);
  const premium=(actor,action,id=null)=>call(actor,'select public.lit_premium($1,$2) result',[action,id]);
  const ads=(actor,section)=>call(actor,'select public.lit_ad_slots($1) result',[section]);
  const media=(actor,path)=>call(actor,"select lit_private.ad_banner_view($1) result",[path]);

  await assert.rejects(admin(reader,'save-campaign',campaign),denied);
  await assert.rejects(call(reader,'select count(*) result from lit_private.premium_paid'),denied);
  await assert.rejects(call(reader,'select lit_private.billing_paid($1,$2,19900,$3) result',[crypto.randomUUID(),'x','RUB']),denied);
  await assert.rejects(premium(reader,'start-test'),denied);
  await db.admin(sql=>sql.query("insert into storage.objects(bucket_id,name) values('lit-ad-banners',$1)",[banner]));
  const operation=crypto.randomUUID();
  const {id}=await admin(owner,'save-campaign',campaign,operation);
  assert.deepEqual(await admin(owner,'save-campaign',campaign,operation),{replayed:true});
  await assert.rejects(admin(owner,'save-campaign',{...campaign,destination:'https://site.test@evil.test'}),{code:'23514'});
  assert.equal((await ads(reader,'home')).length,2);
  assert.deepEqual(await ads(reader,'create'),[]);
  assert.equal(await media(reader,banner),true);
  for(let i=0;i<2;i++)await call(reader,"select public.lit_ad_event($1,'home','left','impression') result",[id]);
  await call(reader,"select public.lit_ad_event($1,'home','left','click') result",[id]);
  const dashboard=await admin(owner,'read');
  assert.equal(Number(dashboard.campaigns[0].impressions),1);
  assert.equal(Number(dashboard.campaigns[0].clicks),1);
  assert.equal(dashboard.audit[0].actor_id,owner);

  await db.admin(sql=>sql.exec("update lit_private.billing_settings set checkout_mode='test'"));
  const cancelled=(await premium(reader,'start-test')).pending;
  await assert.rejects(premium(outsider,'confirm-test',cancelled),denied);
  assert.equal((await premium(reader,'cancel-test',cancelled)).payments[0].status,'cancelled');
  await assert.rejects(premium(reader,'confirm-test',cancelled),{code:'PT409'});
  const order=(await premium(reader,'start-test')).pending;
  const paid=await premium(reader,'confirm-test',order);
  assert.equal(paid.active,true);
  assert.equal((await premium(reader,'confirm-test',order)).expires_at,paid.expires_at);
  assert.deepEqual(await ads(reader,'home'),[]);
  assert.equal(await media(reader,banner),false);
  assert.equal((await premium(outsider,'status')).payments.length,0);
  await db.admin(sql=>sql.query("update lit_private.premium_paid set paid_until=now()-interval '1 minute' where user_id=$1",[reader]));
  assert.equal((await ads(reader,'home')).length,2);
  const grant=(await admin(owner,'grant',{user_id:reader,expires_at:'2099-01-01T00:00:00Z'})).id;
  assert.deepEqual(await ads(reader,'home'),[]);
  await admin(owner,'revoke',{id:grant});
  assert.equal((await ads(reader,'home')).length,2);
  await admin(owner,'save-campaign',{...campaign,id,enabled:false});
  assert.deepEqual(await ads(author,'home'),[]);

  const live=crypto.randomUUID();
  await db.admin(async sql=>{
    await sql.exec("update lit_private.billing_settings set checkout_mode='live'");
    await sql.exec('set role lit_billing_service');
    try{
      await sql.query('select lit_private.billing_start($1,$2)',[reader,live]);
      await assert.rejects(sql.query("select lit_private.billing_paid($1,'provider-1',19901,'RUB')",[live]),{code:'22023'});
      const call=()=>sql.query("select lit_private.billing_paid($1,'provider-1',19900,'RUB') expiry",[live]);
      assert.deepEqual((await call()).rows,(await call()).rows);
    }finally{await sql.exec('reset role');}
  });
  assert.equal(Number((await admin(owner,'read')).revenue),19900);

  const draft=crypto.randomUUID();
  await db.admin(async sql=>{
    await sql.query('insert into public.lit_studio_drafts(id,author_id,revision,mutation_id,snapshot) values($1,$2,1,gen_random_uuid(),$3)',
      [draft,owner,{}]);
    await sql.query('insert into public.lit_studio_checkpoints(id,draft_id,author_id,revision,name,snapshot) values(gen_random_uuid(),$1,$2,1,$3,$4)',
      [draft,owner,'Сохранённый макет',{bookPages:[{canvas:{objects:[{assetPath:banner}]}}]}]);
  });
  const historical=actor=>call(actor,'select public.lit_studio_asset_in_history($1,$2) result',[draft,banner]);
  assert.equal(await historical(owner),true);
  assert.equal(await historical(reader),false);
});
