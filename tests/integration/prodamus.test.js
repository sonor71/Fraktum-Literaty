import test from 'node:test';
import {URLSearchParams} from 'node:url';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {administrationDatabase,reader,outsider,owner} from '../helpers/administration-database.js';
import {migration} from '../helpers/studio-database.js';
import {prodamusClient,prodamusHandler,prodamusSignature} from '../../server/monetization/Prodamus.js';

test('Prodamus HTTP notifications settle server orders once, isolate demo and extend paid access',async t=>{
  const db=await administrationDatabase();
  t.after(()=>db.close());
  await db.admin(async sql=>{
    for(const name of ['20261226153000_monetization','20261226153200_yookassa',
      '20261226153300_billing_legal_publication','20261230120000_prodamus_one_time'])await sql.exec(await migration(name));
  });
  await db.boot(owner);
  const pool={query:(sql,params)=>db.admin(async connection=>{
    await connection.exec('set role lit_billing_service');
    try{return await connection.query(sql,params);}
    finally{await connection.exec('reset role');}
  })};
  const user=actor=>db.acting(actor,async sql=>(await sql.query('select lit_subscription() data')).rows[0].data);
  const origin='https://library.example',secret='local-fixture';
  const attempts=new Map();
  let providerUnavailable=false;

  async function service(mode){
    const domain=mode+'.payform.ru';
    const client=prodamusClient({mode,secret,formUrl:'https://'+domain+'/',returnUrl:origin+'/#/premium',
      fetcher:async (_url,{body})=>{
        const id=body.get('order_id');
        assert.equal(attempts.has(id),false,'a link may be issued at most once per order');
        attempts.set(id,body.get('products[0][price]'));
        return new Response(providerUnavailable?'unavailable':'https://payform.ru/'+id,{status:providerUnavailable?503:200});
      }});
    const authenticate=async token=>({id:token==='reader'?reader:outsider});
    const server=createServer(prodamusHandler({pool,mode,client,authenticate,origin,legalVersion:'fixture-1'}));
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    t.after(()=>new Promise(resolve=>server.close(resolve)));
    const url='http://127.0.0.1:'+server.address().port+'/v1/billing/';
    const checkout=(data,token='reader')=>fetch(url+'checkout',{method:'POST',
      headers:{origin,authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(data)});
    const notify=(data,overrides={},signed=true)=>{
      const fields={order_num:data.order,order_id:String(data.reference),domain,currency:'rub',
        sum:attempts.get(data.order),payment_init:'manual',payment_status:'success',...overrides};
      return fetch(url+'webhook',{method:'POST',headers:{sign:signed?prodamusSignature(fields,secret):'bad'},
        body:new URLSearchParams(fields)});
    };
    return {checkout,notify};
  }

  const banner=owner+'/c34fcbbb-f54f-45bf-94fb-14745cda024f.png';
  await db.admin(sql=>sql.query("insert into storage.objects(bucket_id,name) values('lit-ad-banners',$1)",[banner]));
  await db.acting(owner,sql=>sql.query("select public.lit_monetization_admin('save-campaign',$1,$2)",[{
    title:'Фестиваль',advertiser:'Редакция',image_path:banner,destination:'https://library.example',
    placements:['left'],sections:['home'],starts_at:'2000-01-01T00:00:00Z',ends_at:'2099-01-01T00:00:00Z',enabled:true
  },crypto.randomUUID()]));
  const ads=section=>db.acting(reader,async sql=>(await sql.query('select lit_ad_slots($1) slots',[section])).rows[0].slots);
  assert.equal((await ads('home')).length,1);
  assert.deepEqual(await ads('create'),[]);

  const order=(plan,terms,reference)=>({plan,version:1,terms,accepted:true,order:crypto.randomUUID(),reference,amount:1});
  const setMode=(mode)=>db.admin(sql=>sql.query('update lit_private.billing_settings set checkout_mode=$1',[mode]));
  const ready=(mode,version)=>pool.query('select lit_private.prodamus_runtime($1,$2) ok',[mode,version]);
  assert.equal((await user(reader)).checkout_mode,'off');
  const plans=(await user(reader)).plans;
  assert.deepEqual(plans.map(p=>[p.id,p.months,p.amount]),
    [['monthly',1,19900],['semiannual',6,79900],['annual',12,139900],['biennial',24,249900]]);
  const demo=await service('test');
  assert.equal((await demo.checkout(order('annual','sandbox-1',4))).status,403);
  await setMode('test');
  await ready('test',null);
  for(const [i,p] of plans.entries()){
    const data=order(p.id,'sandbox-1',100+i);
    const response=await demo.checkout(data);
    assert.equal(response.status,200,await response.clone().text());
    assert.match((await response.json()).url,/^https:\/\/payform.ru/);
    assert.equal(Number(attempts.get(data.order))*100,p.amount);
    assert.equal((await demo.notify(data)).status,200);
  }
  assert.equal((await user(reader)).active,false);
  assert.equal((await user(outsider)).payments.length,0);

  await db.admin(async sql=>{
    await sql.exec("insert into lit_private.billing_terms(version,body) values ('fixture-1','Approved for test')");
    await sql.exec("update lit_private.billing_settings set checkout_mode='live',terms_version='fixture-1'");
  });
  assert.equal((await ready('live','outdated')).rows[0].ok,false);
  assert.equal((await ready('live','fixture-1')).rows[0].ok,true);
  const live=await service('live');
  const first=order('monthly','fixture-1',200);
  assert.equal((await live.checkout(first)).status,200);
  assert.equal((await live.checkout({order:first.order,resume:true},'outsider')).status,403);
  assert.equal((await live.notify(first,{sum:'1.00'})).status,400);
  assert.equal((await live.notify(first,{},false)).status,401);
  assert.equal((await user(reader)).active,false);
  assert.equal((await live.notify(first)).status,200);
  const paid=await user(reader);
  assert.equal(paid.active,true);
  assert.deepEqual(await ads('home'),[]);
  assert.equal((await live.notify(first,{attempt:'2'})).status,200);
  assert.equal((await user(reader)).expires_at,paid.expires_at);

  const second=order('annual','fixture-1',201);
  assert.equal((await live.checkout(second)).status,200);
  assert.equal((await live.notify(second)).status,200);
  const extended=await user(reader);
  const expected=await db.admin(async sql=>(await sql.query('select lit_private.billing_period_end($1,12) value',[paid.expires_at])).rows[0].value);
  assert.equal(+new Date(extended.expires_at),+new Date(expected));
  const failed=order('semiannual','fixture-1',202);
  assert.equal((await live.checkout(failed)).status,200);
  assert.equal((await live.notify(failed,{payment_status:'order_canceled'})).status,200);
  assert.equal((await user(reader)).payments.find(p=>p.id===failed.order).status,'cancelled');
  assert.equal((await user(reader)).expires_at,extended.expires_at);
  await db.acting(reader,sql=>assert.rejects(sql.query(
    "select lit_private.prodamus_settle($1,'live','200',19900,'success')",[first.order]),{code:'42501'}));

  providerUnavailable=true;
  const lost=order('monthly','fixture-1',203);
  assert.equal((await live.checkout(lost,'outsider')).status,502);
  const restarted=await service('live');
  assert.equal((await restarted.checkout(lost,'outsider')).status,200);
  assert.equal((await restarted.checkout(order('monthly','fixture-1',204),'outsider')).status,409);
  assert.equal((await user(outsider)).pending_order.resumable,false);
  await db.admin(sql=>sql.exec("update lit_private.premium_paid set paid_until=now()-interval '1 second'"));
  assert.equal((await user(reader)).active,false);
  assert.equal((await ads('home')).length,1);
});
