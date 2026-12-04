import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {gunzipSync,gzipSync} from 'node:zlib';
import {buildSkillArtifact} from '../src/agent-api/skill-artifact.ts';
import {buildSkillRelease,verifySkillRelease} from '../src/agent-api/skill-update-channel.ts';

const sha=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
const options=(pin:string,apiVersion=2)=>({trustedManifestSha256:pin,apiVersion});

test('release pins the actual public artifact and returns only verified-not-installed metadata',()=>{
  const release=buildSkillRelease();
  assert.deepEqual(release.archive,buildSkillArtifact());
  assert.equal(release.archive[9],255,'gzip must not identify the publishing OS');
  assert.deepEqual(release.manifestBytes,buildSkillRelease().manifestBytes);
  assert.equal(release.manifestSha256,sha(release.manifestBytes));
  const manifest=JSON.parse(Buffer.from(release.manifestBytes).toString());
  assert.equal(manifest.archive.sha256,sha(release.archive));
  assert.equal(manifest.archive.bytes,release.archive.length);
  assert.deepEqual(manifest.files.map((file:{path:string})=>file.path),['LICENSE','SKILL.md','references/credential-runtime.md','references/operations.md']);
  for(const apiVersion of [1,2]) {
    const result=verifySkillRelease(release.manifestBytes,release.archive,options(release.manifestSha256,apiVersion));
    assert.equal(result.status,'verified-not-installed');
    assert.equal(result.releaseId,'sha256:'+sha(release.archive));
    assert.equal(result.archiveURL,'https://lifeos.nirvanachow.com/api/platform/agent-skill/releases/'+sha(release.archive)+'.tar.gz');
  }
});

test('changed archive, manifest or incompatible catalog cannot become a candidate',()=>{
  const release=buildSkillRelease();
  const tampered=Buffer.from(release.archive);tampered[20]^=1;
  assert.throws(()=>verifySkillRelease(release.manifestBytes,tampered,options(release.manifestSha256)),/archive/);
  assert.throws(()=>verifySkillRelease(Buffer.concat([release.manifestBytes,Buffer.from(' ')]),release.archive,options(release.manifestSha256)),/trust/);
  assert.throws(()=>verifySkillRelease(release.manifestBytes,release.archive,options('0'.repeat(64))),/trust/);
  assert.throws(()=>verifySkillRelease(release.manifestBytes,release.archive,options(release.manifestSha256,3)),/API/);
});

test('even independently pinned metadata cannot widen allowed origin, files, schema or bounds',()=>{
  const release=buildSkillRelease();
  const cases:[string,(m:any)=>void][]=[
    ['origin',m=>{m.origin='https://evil.example';}],
    ['url',m=>{m.archive.path='//evil.example/package';}],
    ['private file',m=>{m.files[0].path='runtime.json';}],
    ['executable',m=>{m.files[0].path='scripts/install.sh';}],
    ['traversal',m=>{m.files[0].path='../SKILL.md';}],
    ['duplicate',m=>{m.files[1].path='LICENSE';}],
    ['missing file',m=>{m.files.pop();}],
    ['extra field',m=>{m.installCommand='arbitrary';}],
    ['extra nested field',m=>{m.archive.command='arbitrary';}],
    ['bad hash',m=>{m.files[0].sha256='invalid';}],
    ['negative size',m=>{m.files[0].bytes=-1;}],
    ['fractional size',m=>{m.files[0].bytes=1.5;}],
    ['oversized archive',m=>{m.archive.bytes=2**30;}],
    ['oversized file',m=>{m.files[0].bytes=2**30;}],
    ['unknown schema',m=>{m.schemaVersion=2;}],
    ['zero sequence',m=>{m.releaseSequence=0;}],
    ['fractional sequence',m=>{m.releaseSequence=1.5;}],
    ['fake release identity',m=>{m.releaseId='sha256:'+'0'.repeat(64);}],
    ['unknown catalog',m=>{m.apiVersions=[2,3];}],
  ];
  for(const [label,change] of cases) {
    const manifest=JSON.parse(Buffer.from(release.manifestBytes).toString());change(manifest);
    const bytes=Buffer.from(JSON.stringify(manifest));
    assert.throws(()=>verifySkillRelease(bytes,release.archive,options(sha(bytes))),Error,label);
  }
  const huge=Buffer.alloc(16385,32);
  assert.throws(()=>verifySkillRelease(huge,release.archive,options(sha(huge))),/manifest/);
});

// Each fixture has freshly pinned metadata and a correct whole-archive digest;
// a verifier checking only outer hashes would incorrectly accept all of them.
test('archive structure and per-file integrity are checked without extraction',()=>{
  const release=buildSkillRelease();
  const rejected=(change:(tar:Buffer)=>Buffer)=>{
    const tar=change(gunzipSync(release.archive));
    const archive=gzipSync(tar);
    const manifest=JSON.parse(Buffer.from(release.manifestBytes).toString());
    const digest=sha(archive);
    manifest.archive.sha256=digest;manifest.archive.bytes=archive.length;
    manifest.releaseId='sha256:'+digest;
    manifest.archive.path='/api/platform/agent-skill/releases/'+digest+'.tar.gz';
    const bytes=Buffer.from(JSON.stringify(manifest));
    assert.throws(()=>verifySkillRelease(bytes,archive,options(sha(bytes))));
  };
  const recheck=(tar:Buffer)=>{
    tar.fill(32,148,156);
    const sum=tar.subarray(0,512).reduce((a,b)=>a+b,0);
    tar.write(sum.toString(8).padStart(6,'0')+'\0 ',148,8,'ascii');return tar;
  };
  rejected(tar=>{tar[512]^=1;return tar;});
  rejected(tar=>{tar[156]=50;return recheck(tar);}); // symlink
  rejected(tar=>{tar[0]|=128;return recheck(tar);}); // no ASCII high-bit alias
  rejected(tar=>{tar.fill(0,0,100);tar.write('lifeos-agent/../runtime.json');return recheck(tar);});
  rejected(tar=>Buffer.concat([tar,Buffer.alloc(512)]));
  rejected(tar=>tar.subarray(0,tar.length-512));
  rejected(()=>Buffer.alloc(512*1024+1));
});

test('release advances beyond the previous published source sequence',()=>{
  const release=buildSkillRelease();
  const manifest=JSON.parse(release.manifestBytes.toString());
  assert.ok(Number.isSafeInteger(manifest.releaseSequence)&&manifest.releaseSequence>2026111404);
});

test('the current Skill declares the discoverable named Todo operations in a new release',()=>{
 const release=buildSkillRelease();
 const manifest=JSON.parse(release.manifestBytes.toString());
 assert.equal(manifest.releaseSequence,2026120302);
 const {documents}=verifySkillRelease(release.manifestBytes,release.archive,options(release.manifestSha256));
 assert.match(documents['SKILL.md'],/current v2 capability discovery.*named Todo/i);
 assert.match(documents['references/operations.md'],/createTodoWithTopicNames.*POST.*\/v1\/todos\/named-topics/);
 assert.match(documents['references/operations.md'],/updateTodoWithTopicNames.*PATCH.*\/v1\/todos\/\{id\}\/named-topics/);
});

test('the current allowlisted Skill documents the qualified direct-only cooking plan and recovery',()=>{
 const release=buildSkillRelease();
 const {documents}=verifySkillRelease(release.manifestBytes,release.archive,options(release.manifestSha256));
 assert.match(documents['SKILL.md'],/Cooking plans through the direct Agent API.*references\/credential-runtime\.md/);
 const contract=documents['references/credential-runtime.md'];
 assert.match(contract,/fresh direct REST `GET \/api\/platform\/agent\/v2\/capabilities`/);
 assert.match(contract,/`getCookingPlan` \| GET \| `\/v1\/cooking-plans\/\{id\}` \| `calendar:read`/);
 assert.match(contract,/`createCookingPlan` \| POST \| `\/v1\/cooking-plans` \| `calendar:read`, `calendar:write`/);
 assert.match(contract,/both original Calendar permissions in the same transaction/);
 assert.match(contract,/exact original key and complete body/);
 assert.match(contract,/`rejected\.state:"not-created"`/);
 assert.doesNotMatch(documents['references/operations.md'],/createCookingPlan|getCookingPlan/);
});

test('the published 2026120201 archive remains downloadable at its exact immutable address',async()=>{
 const {GET}=await import('../app/api/platform/agent-skill/releases/[digest]/route.ts');
 const digest='fee05b2c081dbdbbfd6478b875adbd21e53491d55d1cb800a5415fbcdcba3bdc';
 const filename=digest+'.tar.gz';
 const url='https://lifeos.nirvanachow.com/api/platform/agent-skill/releases/'+filename;
 const response=await GET(new Request(url),{params:Promise.resolve({digest:filename})});
 assert.equal(response.status,200);
 assert.equal(response.headers.get('cache-control'),'public, max-age=31536000, immutable');
 assert.equal(sha(new Uint8Array(await response.arrayBuffer())),digest);
});

test('the prior 2026120301 candidate archive retains its exact bytes after the cooking plan update',async()=>{
 const {GET}=await import('../app/api/platform/agent-skill/releases/[digest]/route.ts');
 const digest='5a167f270fb87f7b0328abe8752df234e1b499e10e56048236234f1731fa58dd';
 const filename=digest+'.tar.gz';
 assert.notEqual(buildSkillRelease().archiveSha256,digest);
 const response=await GET(new Request('https://lifeos.nirvanachow.com/api/platform/agent-skill/releases/'+filename),{params:Promise.resolve({digest:filename})});
 assert.equal(response.status,200);
 assert.equal(response.headers.get('cache-control'),'public, max-age=31536000, immutable');
 assert.equal(sha(new Uint8Array(await response.arrayBuffer())),digest);
});
