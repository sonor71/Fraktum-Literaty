import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {asKopecks,checkPayment,confirmationUrl,yooKassaHandler} from '../../server/monetization/YooKassa.js';

test('YooKassa verification rejects wrong ownership, quote, currency, mode and checkout origins',()=>{
  const id=crypto.randomUUID();
  const order={id,amount:79900,plan:'semiannual',price_version:2,reference:crypto.randomUUID()};
  const valid={id:order.reference,amount:{value:'799.00',currency:'RUB'},paid:true,status:'succeeded',test:true,
    metadata:{order:id,plan:order.plan,version:'2'}};
  assert.equal(checkPayment(valid,order,'test'),valid);
  for(const changed of [{test:false},{paid:false},{id:crypto.randomUUID()},
    {amount:{value:'799.00',currency:'USD'}},{metadata:{...valid.metadata,version:'1'}},
    {metadata:{...valid.metadata,order:crypto.randomUUID()}}]){
    assert.throws(()=>checkPayment({...valid,...changed},order,'test'),{code:'provider_mismatch'});
  }
  assert.equal(asKopecks({value:'2499.09',currency:'RUB'}),249909);
  for(const value of ['2e2','1.999','-1.00','1','NaN'])assert.throws(()=>asKopecks({value,currency:'RUB'}));
  for(const wrong of ['https://yookassa.ru.evil.test','https://yookassa.ru@evil.test','http://yookassa.ru','https://yookassa.ru:8443']){
    assert.throws(()=>confirmationUrl(wrong),{code:'provider_mismatch'});
  }
  assert.equal(confirmationUrl('https://yoomoney.ru/checkout'),'https://yoomoney.ru/checkout');
});

test('the HTTP handler only dispatches valid events and authenticated checkout requests',async t=>{
  const origin='https://library.test';
  const order=crypto.randomUUID(),id=crypto.randomUUID(),calls=[];
  const billing={
    checkout:async (actor,payload)=>{calls.push([actor,payload.order]);return {status:'pending'};},
    webhook:async (event,reference)=>{calls.push([event,reference]);}
  };
  const authenticate=async token=>({id:token});
  const server=createServer(yooKassaHandler({billing,authenticate,origin}));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const root='http://127.0.0.1:'+server.address().port+'/v1/billing/';
  const post=(route,payload,headers={})=>fetch(root+route,{method:'POST',headers,body:JSON.stringify(payload)});
  const payload={order,plan:'annual',version:1,terms:'sandbox-1',recurring:false};
  assert.equal((await post('checkout',payload,{origin:'https://other.test'})).status,403);
  assert.equal((await post('checkout',payload,{origin})).status,401);
  assert.equal((await post('checkout',{...payload,plan:'unlimited'},{origin,authorization:'Bearer account'})).status,400);
  assert.equal((await post('checkout',payload,{origin,authorization:'Bearer account'})).status,200);
  assert.equal((await post('webhook',{type:'notification',event:'refund.succeeded',object:{id:'invalid'}})).status,400);
  assert.equal((await post('webhook',{type:'notification',event:'payment.succeeded',object:{id,amount:{value:'0.01'}}})).status,200);
  assert.deepEqual(calls,[['account',order],['payment.succeeded',id]]);
});
