import test from 'node:test';
import assert from 'node:assert/strict';
import {deploymentProfileKeys, isOwnerLoginAlias, readDeploymentProfile} from '../src/platform/deployment-profile.ts';

const valid = Object.freeze({LIFEOS_DEPLOYMENT_PROFILE: 'personal-host-v1', LIFEOS_PERSONAL_DATABASE_NAME: 'lifeos_platform_test_synthetic'});
const rejected = (value: unknown) => assert.throws(
  () => readDeploymentProfile(value as Readonly<Record<string, string | undefined>>),
  error => error instanceof Error && error.message === 'Deployment profile configuration unavailable',
);

test('unset profile preserves closed defaults and the existing database-name input', () => {
  assert.equal(readDeploymentProfile({}), null);
  assert.equal(readDeploymentProfile({LIFEOS_PERSONAL_DATABASE_NAME: 'lifeos_platform_test_local'}), null);
  assert.equal(readDeploymentProfile({LIFEOS_PLATFORM_CANDIDATE: '1', LIFEOS_PLATFORM_TARGET: 'isolated-test'}), null);
});

test('only the three new keys are exported in a frozen readonly allowlist', () => {
  assert.deepEqual(deploymentProfileKeys, ['LIFEOS_DEPLOYMENT_PROFILE', 'LIFEOS_PERSONAL_OWNER_ALIAS', 'LIFEOS_PERSONAL_FILING_NUMBER']);
  assert.equal(Object.isFrozen(deploymentProfileKeys), true);
  assert.ok(!deploymentProfileKeys.some(key => String(key) === 'LIFEOS_PERSONAL_DATABASE_NAME'));
});

test('explicit profile returns frozen non-secret data with the legacy owner alias default', () => {
  const result = readDeploymentProfile(valid);
  assert.deepEqual(result, {databaseName: 'lifeos_platform_test_synthetic', ownerAlias: 'owner'});
  assert.equal(Object.isFrozen(result), true);
  assert.equal(Object.hasOwn(result!, 'filingNumber'), false);
});

test('explicit synthetic alias and filing number are preserved without normalization', () => {
  assert.deepEqual(readDeploymentProfile({...valid, LIFEOS_PERSONAL_OWNER_ALIAS: 'fixture_owner-1', LIFEOS_PERSONAL_FILING_NUMBER: '测ICP备000000号-1'}),
    {databaseName: valid.LIFEOS_PERSONAL_DATABASE_NAME, ownerAlias: 'fixture_owner-1', filingNumber: '测ICP备000000号-1'});
  for (const value of ['测ICP备000000号', '测试省ICP备123456789012号-9999']) {
    assert.equal(readDeploymentProfile({...valid, LIFEOS_PERSONAL_FILING_NUMBER: value})?.filingNumber, value);
  }
});

test('new alias or footer without an explicit profile fails closed, including empty values', () => {
  for (const key of ['LIFEOS_PERSONAL_OWNER_ALIAS', 'LIFEOS_PERSONAL_FILING_NUMBER']) {
    for (const value of ['', 'fixture']) rejected({[key]: value});
  }
});

test('partial activation, unknown profile, whitespace and coercible profile values reject', () => {
  rejected({LIFEOS_DEPLOYMENT_PROFILE: 'personal-host-v1'});
  for (const profile of ['', 'personal-host-v2', ' personal-host-v1', 'personal-host-v1 ', 'personal-host-v1\n', true, 1, null, ['personal-host-v1']]) {
    rejected({...valid, LIFEOS_DEPLOYMENT_PROFILE: profile});
  }
});

test('database must remain in the approved ASCII database family, not a URL/host/role', () => {
  for (const databaseName of ['', 'postgres', 'lifeos_platform_test_', 'LIFEOS_PLATFORM_TEST_fixture', 'lifeos_platform_test_测',
    'lifeos_platform_test_a-b', 'lifeos_platform_test_a.b', 'lifeos_platform_test_a/b', 'lifeos_platform_test_a?x=1',
    'postgresql://fixture.invalid/lifeos_platform_test_fixture', 'lifeos_platform_candidate_runtime',
    ' lifeos_platform_test_fixture', 'lifeos_platform_test_fixture ', 'lifeos_platform_test_fixture\n', 'lifeos_platform_test_fixture\0']) {
    rejected({...valid, LIFEOS_PERSONAL_DATABASE_NAME: databaseName});
  }
});

test('PostgreSQL identifier limit is exact at 63 ASCII bytes without truncation', () => {
  const prefix = 'lifeos_platform_test_';
  const maximum = prefix + 'a'.repeat(63 - prefix.length);
  assert.equal(readDeploymentProfile({...valid, LIFEOS_PERSONAL_DATABASE_NAME: maximum})?.databaseName, maximum);
  rejected({...valid, LIFEOS_PERSONAL_DATABASE_NAME: maximum + 'a'});
});

test('aliases are exact lowercase ASCII usernames, at most 32 characters', () => {
  for (const alias of ['a', 'fixture_alias-1', 'a'.repeat(32)]) {
    assert.equal(readDeploymentProfile({...valid, LIFEOS_PERSONAL_OWNER_ALIAS: alias})?.ownerAlias, alias);
  }
  for (const alias of ['', 'Fixture', '1fixture', '_fixture', '-fixture', 'a'.repeat(33), 'fixture@example.invalid',
    'fixture owner', ' fixture', 'fixture ', 'fixture\n', 'fixture\r', 'fixture\t', 'fixture\0', '测', '<b>fixture</b>']) {
    rejected({...valid, LIFEOS_PERSONAL_OWNER_ALIAS: alias});
  }
});

test('shared alias predicate rejects type coercion, controls, HTML and case changes', () => {
  for (const value of ['owner', 'fixture_alias-1', 'a'.repeat(32)]) assert.equal(isOwnerLoginAlias(value), true);
  for (const value of [undefined, null, true, 1, [], ['owner'], {toString: () => 'owner'}, new String('owner'),
    '', 'OWNER', '1owner', '-owner', 'a'.repeat(33), 'owner@example.invalid', '<b>owner</b>',
    ' owner', 'owner ', 'own er', 'owner\n', 'owner\r', 'owner\t', 'owner\0', '测']) {
    assert.equal(isOwnerLoginAlias(value), false);
  }
});

test('filing numbers reject arbitrary HTML, URLs, empty strings and malformed limits', () => {
  for (const filingNumber of ['', '测ICP备12345号', '测ICP备1234567890123号', '测试省市ICP备000000号',
    'ICP000000', 'aICP备000000号', '测ICP备000000号-0', '测ICP备000000号-01', '测ICP备000000号-10000',
    ' 测ICP备000000号', '测ICP备000000号 ', '测ICP备000000号\n', '测ICP备000000号\0',
    '<script>synthetic</script>', 'https://fixture.invalid', '测ICP备000000号<script>']) {
    rejected({...valid, LIFEOS_PERSONAL_FILING_NUMBER: filingNumber});
  }
});

test('unsupported container and recognized field types are rejected without leaking input', () => {
  for (const env of [null, undefined, true, 1, 'synthetic', [], () => ({})]) rejected(env);
  for (const key of [...deploymentProfileKeys, 'LIFEOS_PERSONAL_DATABASE_NAME']) {
    for (const value of [null, true, 1, ['synthetic'], {toString: () => 'synthetic'}, new String('synthetic')]) rejected({...valid, [key]: value});
  }
});

test('parser does not mutate environment, consume unrelated fields or enable capabilities', () => {
  const env = Object.freeze({...valid, LIFEOS_PERSONAL_OWNER_ALIAS: 'fixture',
    LIFEOS_PLATFORM_SECRET: 'synthetic-not-a-real-secret', LIFEOS_PERSONAL_BUSINESS_WRITES: 'disabled',
    UNRELATED_RUNTIME_KEY: 'unchanged'});
  const before = {...env};
  assert.deepEqual(readDeploymentProfile(env), {databaseName: valid.LIFEOS_PERSONAL_DATABASE_NAME, ownerAlias: 'fixture'});
  assert.deepEqual(env, before);
});
