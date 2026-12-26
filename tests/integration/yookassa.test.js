import test from 'node:test';
import assert from 'node:assert/strict';
import {Pool} from 'pg';
import {administrationDatabase,reader,owner,outsider} from '../helpers/administration-database.js';
import {migration} from '../helpers/studio-database.js';
import {yooKassaBilling,yooKassaClient} from '../../server/monetization/YooKassa.js';

test('YooKassa orders, recurring agreements, refunds and ACL run through the migrated PostgreSQL functions',async t=>{
  const db=await administrationDatabase();
  t.after(()=>db.close());
  await db.admin(async sql=>{
    for(const name of ['20261226153000_monetization','20261226153200_yookassa','20261226153300_billing_legal_publication'])await sql.exec(await migration(name));
  });
  await db.boot(owner);
  const as=(actor,sql,params=[])=>db.acting(actor,async connection=>(await connection.query(sql,params)).rows[0].result);
  const user=(actor,action='status',data={})=>as(actor,'select lit_subscription($1,$2) result',[action,data]);
  const dashboard=(actor,action='read',data={})=>as(actor,'select lit_billing_admin($1,$2,$3) result',[action,data,crypto.randomUUID()]);
  const setMode=mode=>db.admin(sql=>sql.query('update lit_private.billing_settings set checkout_mode=$1',[mode]));
  const native=process.env.LIT_COMMUNITY_TEST_DATABASE_URL;
  const concurrentPool=native?new Pool({connectionString:native,options:'-c role=lit_billing_service'}):null;
  if(concurrentPool)t.after(()=>concurrentPool.end());
  const pool=concurrentPool||{query:(sql,params)=>db.admin(async connection=>{
    await connection.exec('set role lit_billing_service');
    try{return await connection.query(sql,params);}
    finally{await connection.exec('reset role');}
  })};
  const order=(plan='monthly',version=1,recurring=false,terms='sandbox-1')=>({order:crypto.randomUUID(),plan,version,recurring,terms});
  const payments=new Map(),refunds=new Map(),attempts=new Map();
  let activeMode='test',cancelRenewal=false,uncertain=false,beforeMethod=null,methodAvailable=true;
  const client=yooKassaClient({shop:'1000',secret:'fixture',returnUrl:'https://library.example/#/premium',fetcher:async (url,options)=>{
    const path=new URL(url).pathname;
    const id=path.split('/').at(-1);
    assert.ok(url.startsWith('https://api.yookassa.ru/v3/'));
    if(options.method==='POST'){
      const key=options.headers['Idempotence-Key'];
      const data=JSON.parse(options.body);
      if(!attempts.has(key)){
        attempts.set(key,crypto.randomUUID());
        const pid=attempts.get(key);
        payments.set(pid,{id:pid,test:activeMode==='test',metadata:data.metadata,amount:data.amount,
          status:data.payment_method_id?(cancelRenewal?'canceled':'succeeded'):'pending',paid:Boolean(data.payment_method_id)&&!cancelRenewal,
          payment_method:{id:'saved-method',saved:Boolean(data.save_payment_method)},
          confirmation:{confirmation_url:'https://yookassa.ru/checkout/'+pid}});
      }
      if(uncertain){uncertain=false;throw new Error('connection lost after payment create');}
      return Response.json(payments.get(attempts.get(key)));
    }
    if(path.endsWith('/me'))return Response.json({account_id:'1000',test:activeMode==='test',status:'enabled'});
    if(path.includes('/payment_methods/')){
      if(beforeMethod)await beforeMethod();
      return Response.json({id,saved:methodAvailable,status:methodAvailable?'active':'inactive'});
    }
    if(path.includes('/refunds/'))return Response.json(refunds.get(id));
    return Response.json(payments.get(id));
  }});
  const billing=mode=>yooKassaBilling({pool,client,mode,recurring:true,legalVersion:mode==='live'?'live-1':null});
  assert.deepEqual((await user(reader)).plans.map(p=>[p.id,p.months,p.amount]),
    [['monthly',1,19900],['semiannual',6,79900],['annual',12,139900],['biennial',24,249900]]);
  await assert.rejects(dashboard(reader),{code:'42501'});
  await assert.rejects(as(reader,'select lit_private.yk_order($1,$2) result',[crypto.randomUUID(),'live']),{code:'42501'});
  await assert.rejects(as(reader,'select count(*) result from lit_private.billing_recurring'),{code:'42501'});
  await assert.rejects(as(reader,"select lit_premium('confirm-test',$1) result",[crypto.randomUUID()]),{code:'42501'});
  await assert.rejects(billing('test').checkout(reader,order()),{code:'42501'});
  await setMode('test');
  const sandbox=billing('test');
  await sandbox.tick();
  const confirm=async (service,key)=>{
    const reply=payments.get(attempts.get(key));
    reply.status='succeeded';reply.paid=true;
    await service.webhook('payment.succeeded',reply.id);
    return reply;
  };
  for(const plan of (await user(reader)).plans){
    const data=order(plan.id,plan.version,plan.id==='biennial');
    assert.match((await sandbox.checkout(reader,data)).url,/^https:\/\/yookassa/);
    await assert.rejects(sandbox.checkout(outsider,{order:data.order,resume:true}),{status:404});
    const reply=await confirm(sandbox,data.order);
    const first=(await user(reader)).recurring.test_until;
    await sandbox.webhook('payment.succeeded',reply.id);
    assert.equal((await user(reader)).recurring.test_until,first);
    assert.equal((await user(reader)).active,false);
  }
  assert.equal((await user(reader)).recurring.enabled,true);
  assert.equal((await user(reader)).recurring.amount,249900);
  assert.equal((await user(outsider)).payments.length,0);
  assert.equal((await dashboard(owner)).gross,0);
  const due=()=>db.admin(sql=>sql.query("update lit_private.billing_recurring set test_until=now()-interval '1 second' where user_id=$1 and mode='test'",[reader]));
  await due();
  if(concurrentPool)await Promise.all([sandbox.tick(),billing('test').tick()]);
  else await sandbox.tick();
  let ledger=(await user(reader)).payments;
  assert.equal(ledger.length,5);
  assert.equal(ledger[0].status,'paid');
  assert.equal(ledger[0].amount,249900);
  await due();
  cancelRenewal=true;
  await sandbox.tick();
  assert.equal((await user(reader)).payments[0].status,'cancelled');
  await sandbox.tick();
  assert.equal((await user(reader)).payments.length,6);
  assert.equal((await user(reader)).recurring.enabled,false);
  await user(reader,'detach');
  assert.equal((await user(reader)).recurring.saved,false);
  await assert.rejects(user(reader,'change',{plan:'annual',version:1,terms:'sandbox-1',recurring:true}),{code:'PT409'});

  const days=(await db.admin(sql=>sql.query(`select
    (lit_private.billing_period_end('2024-01-31 13:15Z',1) at time zone 'UTC')::text leap,
    (lit_private.billing_period_end('2025-01-31 13:15Z',1) at time zone 'UTC')::text normal,
    (lit_private.billing_period_end('2024-02-29 13:15Z',12) at time zone 'UTC')::text annual`))).rows[0];
  assert.deepEqual(days,{leap:'2024-02-29 13:15:00',normal:'2025-02-28 13:15:00',annual:'2025-02-28 13:15:00'});

  await db.admin(sql=>sql.exec("update lit_private.premium_payments set created_at=now()-interval '2 minutes' where mode='test'"));
  cancelRenewal=false;
  for(const plan of (await user(outsider)).plans){
    const data=order(plan.id,plan.version,true);
    await sandbox.checkout(outsider,data);
    await confirm(sandbox,data.order);
    await db.admin(sql=>sql.query("update lit_private.billing_recurring set test_until=now()-interval '1 second' where user_id=$1 and mode='test'",[outsider]));
    await sandbox.tick();
    const [renewal]=(await user(outsider)).payments;
    assert.equal(renewal.amount,plan.amount);
    assert.equal(renewal.months,plan.months);
    assert.equal(renewal.status,'paid');
  }
  const count=attempts.size;
  await db.admin(sql=>sql.query("update lit_private.billing_recurring set test_until=now()-interval '1 second' where user_id=$1 and mode='test'",[outsider]));
  beforeMethod=()=>user(outsider,'disable');
  await sandbox.tick();
  beforeMethod=null;
  assert.equal(attempts.size,count,'revocation before dispatch prevents a provider POST');
  await db.admin(sql=>sql.exec("update lit_private.premium_payments set created_at=now()-interval '2 minutes' where mode='test'"));
  const stale=order('monthly',1,true);
  await sandbox.checkout(outsider,stale);
  await confirm(sandbox,stale.order);
  await db.admin(sql=>sql.query("update lit_private.billing_recurring set test_until=now()-interval '1 second' where user_id=$1 and mode='test'",[outsider]));
  methodAvailable=false;
  await sandbox.tick();
  assert.equal((await user(outsider)).recurring.enabled,false);
  assert.equal((await user(outsider)).recurring.saved,false);
  methodAvailable=true;
  activeMode='live';
  await setMode('live');
  const live=billing('live');
  await assert.rejects(live.checkout(reader,order('monthly',1,false,'live-1')),{code:'42501'});
  await dashboard(owner,'terms',{version:'live-1',body:'Approved test fixture terms'});
  await yooKassaBilling({pool,client,mode:'live',legalVersion:'different'}).tick();
  assert.equal((await dashboard(owner)).worker_error,'approved_terms');
  assert.equal((await user(reader)).checkout_mode,'off');
  await live.tick();
  await assert.rejects(live.checkout(reader,order('monthly',1,false,'unapproved')),{code:'approved_terms'});
  await assert.rejects(yooKassaBilling({pool,client,mode:'live'}).checkout(reader,order()),{code:'approved_terms'});
  const original=order('monthly',1,true,'live-1');
  uncertain=true;
  await assert.rejects(live.checkout(reader,original),/connection lost/);
  const providerId=attempts.get(original.order);
  const existing=payments.get(providerId);
  await db.admin(sql=>sql.query("update lit_private.premium_payments set last_attempt_at=now()-interval '15 seconds' where id=$1",[original.order]));
  assert.match((await billing('live').checkout(reader,{order:original.order,resume:true})).url,new RegExp(providerId+'$'));
  assert.equal(attempts.get(original.order),providerId);
  const legit={...existing.amount};
  existing.amount={value:'1.00',currency:'RUB'};
  await assert.rejects(confirm(live,original.order),{code:'provider_mismatch'});
  existing.amount=legit;
  existing.metadata.plan='annual';
  await assert.rejects(confirm(live,original.order),{code:'provider_mismatch'});
  existing.metadata.plan='monthly';
  await confirm(live,original.order);
  let snapshot=await user(reader);
  assert.equal(snapshot.active,true);
  assert.equal(snapshot.recurring.enabled,true);
  const firstExpiry=snapshot.expires_at;
  await dashboard(owner,'price',{plan:'monthly',version:1,amount:21900,enabled:true});
  await assert.rejects(live.checkout(reader,order('monthly',1,false,'live-1')),{code:'PT409'});
  snapshot=await user(reader);
  assert.equal(snapshot.recurring.amount,19900);
  assert.equal(snapshot.expires_at,firstExpiry);
  snapshot=await user(reader,'change',{plan:'semiannual',version:1,terms:'live-1',recurring:true});
  assert.equal(snapshot.expires_at,firstExpiry);
  assert.equal(snapshot.recurring.plan,'semiannual');
  assert.equal(snapshot.recurring.amount,79900);
  assert.equal((await dashboard(owner)).mrr,13317);
  const extra=order('semiannual',1,false,'live-1');
  await live.checkout(reader,extra);
  await confirm(live,extra.order);
  assert.ok(new Date((await user(reader)).expires_at)>new Date(firstExpiry));
  const refund={id:crypto.randomUUID(),payment_id:existing.id,status:'succeeded',amount:{currency:'RUB',value:'10.00'}};
  refunds.set(refund.id,refund);
  await live.webhook('refund.succeeded',refund.id);
  await live.webhook('refund.succeeded',refund.id);
  const full={...refund,id:crypto.randomUUID(),amount:{currency:'RUB',value:'189.00'}};
  refunds.set(full.id,full);
  await live.webhook('refund.succeeded',full.id);
  snapshot=await user(reader);
  assert.equal(snapshot.active,true);
  assert.equal(snapshot.recurring.enabled,false);
  assert.equal(snapshot.payments.find(p=>p.id===original.order).refunded,19900);
  const stats=await dashboard(owner);
  assert.equal(stats.gross,99800);
  assert.equal(stats.refunds,2);
  assert.equal(stats.net,79900);
  assert.equal(stats.mrr,0);
  assert.equal((await db.admin(sql=>sql.query("select count(*)::int n from public.lit_notifications where entity_type='premium' and user_id=$1",[reader]))).rows[0].n>0,true);
});
