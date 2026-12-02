import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {qualifyCookingPlanCalendar} from './helpers/cooking-plan-calendar-pg.ts';

test('OPT-IN disposable PostgreSQL 17.11 qualifies the paired cooking-plan Calendar fence',{
  skip:process.env.RUN_COOKING_PLAN_CALENDAR_POSTGRES_TESTS!=='1'&&'Requires a separate newly initialized loopback fixture',
  timeout:60_000,
},async()=>{
  const fixtureId=process.env.LIFEOS_COOKING_PLAN_PG_FIXTURE_ID??'';
  const data=process.env.LIFEOS_COOKING_PLAN_PG_DATA_DIRECTORY??'';
  const port=Number(process.env.LIFEOS_COOKING_PLAN_PG_PORT);
  assert.equal(process.env.LIFEOS_COOKING_PLAN_PG_APPROVAL,'approved-isolated-cooking-plan-calendar-17.11');
  assert.match(fixtureId,/^lifeos-cooking-plan-pg-[a-f0-9]{32}$/);
  assert.match(data,/^\/private\/tmp\/lifeos-cooking-plan-pg17\.[A-Za-z0-9]{8}\/data$/);
  assert.ok(Number.isInteger(port)&&port>1024&&port<=65535);
  assert.ok(process.execArgv.includes('--test-isolation=none'));

  const {Pool}=await import('pg');
  const database='lifeos_platform_test_local';
  const runtimeRole='lifeos_platform_candidate_runtime',verifierRole='lifeos_agent_verifier';
  const roles=[runtimeRole,'lifeos_platform_candidate_bootstrap','lifeos_agent_issuer',verifierRole,'lifeos_agent_key_manager'];
  const connection={host:'127.0.0.1',port,database,max:4,connectionTimeoutMillis:2000,statement_timeout:7000,lock_timeout:4500};
  const admin=new Pool({...connection,user:'postgres',password:'synthetic-cooking-plan-pg-admin-never-live'});
  const runtime=new Pool({...connection,user:runtimeRole,password:'synthetic-cooking-plan-pg-role-never-live'});
  const verifier=new Pool({...connection,user:verifierRole,password:'synthetic-cooking-plan-pg-role-never-live'});
  const ownerId='synthetic-plan-pg-owner',spaceId='synthetic-plan-pg-space',ownerEmail='plan-pg@example.invalid';
  const apply=(name:string)=>readFile(new URL('../db/'+name,import.meta.url),'utf8');

  try{
    const facts=await admin.query(`SELECT current_database() AS database,current_user AS role,
      current_setting('server_version_num')::int AS version,current_setting('data_directory') AS data,
      current_setting('cluster_name') AS fixture,host(inet_server_addr()) AS host,inet_server_port() AS port,
      ARRAY(SELECT rolname::text FROM pg_roles WHERE rolname NOT LIKE 'pg_%' AND rolname<>'postgres') AS roles,
      ARRAY(SELECT nspname::text FROM pg_namespace WHERE nspname NOT LIKE 'pg_%' AND nspname NOT IN ('public','information_schema')) AS schemas`);
    assert.deepEqual(facts.rows,[{database,role:'postgres',version:170011,data,fixture:fixtureId,host:'127.0.0.1',port,roles:[],schemas:[]}]);
    const setup=await admin.connect();
    try{
      for(const role of roles)await setup.query(`CREATE ROLE ${role} LOGIN PASSWORD 'synthetic-cooking-plan-pg-role-never-live'
        NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS NOREPLICATION`);
      await setup.query('REVOKE CREATE ON SCHEMA public FROM PUBLIC; REVOKE CREATE ON DATABASE lifeos_platform_test_local FROM PUBLIC');
      for(const file of ['0001_platform_candidate.sql','0002_platform_inbox.sql'])await setup.query(await apply(file));
      await setup.query("SET lifeos.owner_mfa_migration_approved='native-totp-v1'; SET lifeos.agent_migration_approved='1'; SET lifeos.agent_expected_database='lifeos_platform_test_local'");
      for(const file of ['0009_owner_mfa.proposed.sql','0006_agent_api.proposed.sql'])await setup.query(await apply(file));
      await setup.query(`SELECT set_config('lifeos.agent_key_manager_owner',$1,false),set_config('lifeos.agent_key_manager_space',$2,false),
        set_config('lifeos.agent_expected_owner',$1,false),set_config('lifeos.agent_expected_space',$2,false)`,[ownerId,spaceId]);
      await setup.query("SET lifeos.agent_key_management_approved='1'; SET lifeos.agent_business_grants_approved='1'; SET lifeos.requirements_grants_approved='1'; SET lifeos.business_policy_approved='1'");
      for(const file of ['0010_agent_key_management.proposed.sql','0011_business_agent_grants.proposed.sql','0014_requirements_agent_grants.proposed.sql',
        '0016_all_personal_business_policy.proposed.sql'])await setup.query(await apply(file));
      await setup.query('INSERT INTO lifeos_platform.platform_user(id,name,email) VALUES($1,$1,$2)',[ownerId,ownerEmail]);
    }finally{setup.release();}
    await qualifyCookingPlanCalendar({admin,runtime,verifier,database,ownerId,spaceId,ownerEmail});
  }finally{await Promise.all([admin.end(),runtime.end(),verifier.end()]);}
});
