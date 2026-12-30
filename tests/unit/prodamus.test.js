import test from 'node:test';
import {URLSearchParams} from 'node:url';
import assert from 'node:assert/strict';
import {prodamusClient,prodamusSignature} from '../../server/monetization/Prodamus.js';

const secret='reference-secret';
const order='44b0c554-3656-4bdb-b3ab-587d438fa4ae';
const formUrl='https://demo.payform.ru/';
const returnUrl='https://library.example/#/premium';

test('Prodamus signature matches the official helper for nested form data and URLs',()=>{
  const vector={order_id:'sample',urlSuccess:returnUrl,products:[{price:'199.00',name:'Фрактум Premium',quantity:'1'}]};
  assert.equal(prodamusSignature(vector,secret),'569eee75174f51bfdaa51b56cc793dfb03a323f55da8dd7fc45c396c56cca2b6');
});

test('one-time checkout sends a signed server-calculated RUB price and restricts redirect hosts',async()=>{
  let location='https://payform.ru/abc/';
  const client=prodamusClient({mode:'test',secret,formUrl,returnUrl,fetcher:async(url,options)=>{
    assert.equal(url,formUrl);
    const body=options.body;
    assert.equal(body.get('products[0][price]'),'799.00');
    assert.equal(body.get('products[0][quantity]'),'1');
    assert.equal(body.get('subscription'),null);
    assert.equal(body.get('demo_mode'),'1');
    assert.equal(body.get('payments_limit'),'1');
    assert.equal(body.get('order_id'),order);
    return new Response(location);
  }});
  assert.equal(await client.link(order,79900,6),location);
  location='https://payform.ru.attacker.example/abc';
  await assert.rejects(client.link(order,79900,6),{status:502});
});

test('form notifications reject duplicate keys, foreign forms and demo payments in live mode',async()=>{
  const client=prodamusClient({mode:'live',secret,formUrl,returnUrl});
  const data={order_id:'12',order_num:order,domain:'demo.payform.ru',currency:'rub',sum:'199.00',
    payment_status:'success',payment_init:'manual'};
  const webhook=(fields,extra='')=>client.notification({headers:{'content-type':'application/x-www-form-urlencoded',
    sign:prodamusSignature(fields,secret)}},Buffer.from(new URLSearchParams(fields).toString()+extra));
  assert.deepEqual(await webhook(data),[order,'live','12',19900,'success']);
  await assert.rejects(webhook(data,'&sum=1'),{status:400});
  await assert.rejects(webhook({...data,domain:'other.payform.ru'}),{status:400});
  await assert.rejects(webhook({...data,demo_mode:'1'}),{status:400});
  await assert.rejects(webhook({...data,payment_init:'auto'}),{status:400});
  await assert.rejects(webhook({...data,currency:'usd'}),{status:400});
  await assert.rejects(webhook({...data,sum:'199.001'}),{status:400});
  const nested={...data,products:[{name:'Фрактум Premium',price:'199.00',quantity:'1'}]};
  const form=new FormData();
  for(const [key,value] of Object.entries(data))form.append(key,value);
  for(const [key,value] of Object.entries(nested.products[0]))form.append('products[0]['+key+']',value);
  const encoded=new globalThis.Request(returnUrl,{method:'POST',body:form});
  assert.deepEqual(await client.notification({headers:{'content-type':encoded.headers.get('content-type'),
    sign:prodamusSignature(nested,secret)}},Buffer.from(await encoded.arrayBuffer())),[order,'live','12',19900,'success']);
});
