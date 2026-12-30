import test from 'node:test';
import assert from 'node:assert/strict';
import {administrationDatabase,reader} from '../helpers/administration-database.js';
import {migration} from '../helpers/studio-database.js';

test('managed Studio operator installs Premium in OFF mode without CREATEROLE',async t=>{
  const db=await administrationDatabase();
  t.after(()=>db.close());
  await db.admin(async sql=>{
    await sql.exec(`
      create role studio_operator nologin nosuperuser nocreaterole;
      grant usage on schema public,lit_private,auth,storage to studio_operator;
      grant create on schema public,lit_private to studio_operator;
      grant all privileges on all tables in schema public,lit_private,storage to studio_operator;
      grant execute on all functions in schema public,lit_private,auth to studio_operator;
      grant select (id,deleted_at) on auth.users to studio_operator;
      grant select (id,user_id,not_after,created_at) on auth.sessions to studio_operator;
      alter table lit_private.admin_permissions owner to studio_operator;
      alter table lit_private.admin_role_permissions owner to studio_operator;
      alter table storage.objects owner to studio_operator;
    `);
    await sql.exec('set role studio_operator');
    try{
      const {no_createrole}= (await sql.query(`select not (rolsuper or rolcreaterole) as no_createrole
        from pg_roles where rolname=current_user`)).rows[0];
      assert.equal(no_createrole,true);
      for(const revision of [
        '20261226153000_monetization',
        '20261226153100_studio_asset_history',
        '20261226153200_yookassa',
        '20261226153300_billing_legal_publication',
        '20261230120000_prodamus_one_time'
      ])await sql.exec(await migration(revision));
    }catch(error){
      await sql.exec('rollback');
      throw error;
    }finally{
      await sql.exec('reset role');
    }

    const {role_absent, checkout_mode, recurring_ready, provider_ready, private_bucket, no_worker_access}=
      (await sql.query(`select to_regrole('lit_billing_service') is null as role_absent,
        checkout_mode,recurring_ready,provider_ready,
        (select not public from storage.buckets where id='lit-ad-banners') as private_bucket,
        not has_function_privilege('authenticated',
          'lit_private.yk_release_runtime(text,boolean,boolean,text,text)', 'EXECUTE') as no_worker_access
        from lit_private.billing_settings`)).rows[0];
    assert.deepEqual({role_absent,checkout_mode,recurring_ready,provider_ready,private_bucket,no_worker_access},
      {role_absent:true,checkout_mode:'off',recurring_ready:false,provider_ready:false,private_bucket:true,no_worker_access:true});
  });
  await db.acting(reader,async sql=>{
    const {result}=(await sql.query("select public.lit_subscription('status') as result")).rows[0];
    assert.equal(result.checkout_mode,'off');
    assert.equal(result.plans.length,4);
    assert.equal(result.recurring,undefined);
  });
  await assert.rejects(db.acting(reader,sql=>sql.query(
    "select lit_private.prodamus_runtime('live',null)")),{code:'42501'});
  await assert.rejects(db.acting(reader,sql=>sql.query(
    "select lit_private.yk_release_runtime('live',true,true,null,null)")),{code:'42501'});
});
