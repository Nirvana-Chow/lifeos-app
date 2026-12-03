import test from 'node:test';
import assert from 'node:assert/strict';
import {readPlatformConfig} from '../src/platform/config.ts';
import {readPersonalConfig} from '../src/personal-candidate/config.ts';
import {validateReviewConfig,applyReviewEnvironment} from '../src/platform/private-config.ts';
import {deploymentProfileKeys} from '../src/platform/deployment-profile.ts';

function fixture(database='lifeos_platform_test_local'):Record<string,string>{return {
 LIFEOS_PLATFORM_CANDIDATE:'1',LIFEOS_PLATFORM_TARGET:'isolated-test',
 LIFEOS_PLATFORM_TRANSPORT:'https-origin',LIFEOS_PLATFORM_HTTPS_HOST:'review.synthetic.invalid',
 LIFEOS_PLATFORM_BASE_URL:'https://review.synthetic.invalid',LIFEOS_PLATFORM_OWNER_ID:'synthetic-ops-owner',
 LIFEOS_PLATFORM_OWNER_EMAIL:'synthetic-ops@example.test',LIFEOS_PLATFORM_SECRET:'synthetic-secret-only-'.repeat(3),
 LIFEOS_PLATFORM_TEST_DATABASE_URL:'postgresql://lifeos_platform_candidate_runtime:synthetic-only@127.0.0.1:55432/'+database,
 LIFEOS_PERSONAL_ENABLED:'1',LIFEOS_PERSONAL_APPROVED:'personal-manual-v1',
 LIFEOS_PERSONAL_OWNER_ID:'synthetic-ops-owner',LIFEOS_PERSONAL_OWNER_EMAIL:'synthetic-ops@example.test',
 LIFEOS_PERSONAL_SPACE_ID:'synthetic-ops-space',LIFEOS_PERSONAL_DATABASE_NAME:database,LIFEOS_PERSONAL_ALLOWED_TYPES:'todo,journal',
};}
function configured():Record<string,string>{return {...fixture('lifeos_platform_test_synthetic_ops'),LIFEOS_DEPLOYMENT_PROFILE:'personal-host-v1',
 LIFEOS_PERSONAL_OWNER_ALIAS:'fixture_alias',LIFEOS_PERSONAL_FILING_NUMBER:'测ICP备000000号-1'};}
function personal(env:Record<string,string>){const platform=readPlatformConfig(env);assert.ok(platform);return readPersonalConfig(env,platform);}

test('legacy personal target stays exact and has no configured alias or extra write authority',()=>{
 const env=fixture(),value=personal(env);assert.ok(value);assert.equal(value.databaseName,'lifeos_platform_test_local');
 assert.equal(value.ownerAlias,undefined);assert.equal(value.businessWriteMode,undefined);assert.equal(value.readonlyLoginApproved,undefined);
 assert.deepEqual(validateReviewConfig(env),env);assert.equal(Object.isFrozen(validateReviewConfig(env)),true);
 assert.throws(()=>personal(fixture('lifeos_platform_test_synthetic_ops')));
 assert.throws(()=>validateReviewConfig(fixture('lifeos_platform_test_synthetic_ops')));
});
test('explicit protected profile binds the existing named database without enabling account or business grants',()=>{
 const env=configured(),value=personal(env);assert.ok(value);assert.equal(value.databaseName,env.LIFEOS_PERSONAL_DATABASE_NAME);
 assert.equal(value.ownerAlias,'fixture_alias');assert.equal(Object.isFrozen(value),true);
 assert.equal(value.businessWriteMode,undefined);assert.equal(value.readonlyLoginApproved,undefined);
 assert.equal(env.LIFEOS_PERSONAL_ACCOUNT_ACCESS,undefined);assert.deepEqual(validateReviewConfig(env),env);
});
test('profile never bypasses owner, space, manual approval, restricted role, endpoint or database binding',()=>{
 for(const change of [
  {LIFEOS_PERSONAL_OWNER_ID:'different-synthetic-owner'}, {LIFEOS_PERSONAL_OWNER_EMAIL:'different@example.test'},
  {LIFEOS_PERSONAL_SPACE_ID:'bad'}, {LIFEOS_PERSONAL_APPROVED:'other'},
  {LIFEOS_PERSONAL_ENABLED:'0'}, {LIFEOS_PERSONAL_ALLOWED_TYPES:'todo,journal,unknown'},
  {LIFEOS_PLATFORM_TEST_DATABASE_URL:'postgresql://postgres:synthetic-only@127.0.0.1:55432/lifeos_platform_test_synthetic_ops'},
  {LIFEOS_PLATFORM_TEST_DATABASE_URL:'postgresql://lifeos_platform_candidate_runtime:synthetic-only@remote.invalid:55432/lifeos_platform_test_synthetic_ops'},
  {LIFEOS_PLATFORM_TEST_DATABASE_URL:'postgresql://lifeos_platform_candidate_runtime:synthetic-only@127.0.0.1:5432/lifeos_platform_test_synthetic_ops'},
  {LIFEOS_PLATFORM_TEST_DATABASE_URL:'postgresql://lifeos_platform_candidate_runtime:synthetic-only@127.0.0.1:55432/lifeos_platform_test_other'},
  {LIFEOS_PLATFORM_TEST_DATABASE_URL:'postgresql://lifeos_platform_candidate_runtime:synthetic-only@127.0.0.1:55432/lifeos_platform_test_synthetic_ops?options=unsafe'},
  {LIFEOS_PLATFORM_BASE_URL:'http://public.synthetic.invalid'},
 ])assert.throws(()=>validateReviewConfig({...configured(),...change}));
});
test('new parameters require a valid explicit profile and do not activate non-personal mode',()=>{
 for(const change of [{LIFEOS_DEPLOYMENT_PROFILE:'unknown'}, {LIFEOS_DEPLOYMENT_PROFILE:''},
  {LIFEOS_PERSONAL_OWNER_ALIAS:'<unsafe>'}, {LIFEOS_PERSONAL_FILING_NUMBER:'https://unsafe.invalid'}])
  assert.throws(()=>validateReviewConfig({...configured(),...change}));
 const absent:Record<string,string>=configured();delete absent.LIFEOS_DEPLOYMENT_PROFILE;assert.throws(()=>validateReviewConfig(absent));
 const noPersonal:Record<string,string>=configured();delete noPersonal.LIFEOS_PERSONAL_ENABLED;assert.throws(()=>validateReviewConfig(noPersonal));
 assert.throws(()=>validateReviewConfig({...configured(),UNREVIEWED_KEY:'synthetic'}));
});
test('applying legacy config clears all stale deployment knobs before restoring legacy values',()=>{
 const env:Record<string,string|undefined>={...configured(),UNRELATED_SYNTHETIC:'kept'};
 applyReviewEnvironment(fixture(),env);
 for(const key of deploymentProfileKeys)assert.equal(env[key],undefined);
 assert.equal(env.LIFEOS_PERSONAL_DATABASE_NAME,'lifeos_platform_test_local');assert.equal(env.UNRELATED_SYNTHETIC,'kept');
});
test('invalid replacement config leaves the existing environment untouched',()=>{
 const env:Record<string,string|undefined>={...fixture()},before={...env};
 assert.throws(()=>applyReviewEnvironment({...configured(),LIFEOS_PERSONAL_APPROVED:'invalid'},env));
 assert.deepEqual(env,before);
});
