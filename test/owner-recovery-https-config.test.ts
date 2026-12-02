import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fixtureCaddyfile,fixtureLoginRedirect} from './helpers/owner-recovery-https-config.ts';
const source=readFileSync('test/fixtures/Caddyfile.synthetic','utf8');
test('synthetic Caddy projection binds exact anonymous source with loopback TLS and closed fallback',()=>{
 const value=fixtureCaddyfile(source,'/fixture/server.crt','/fixture/server.key');
 assert.match(value,/https:\/\/review\.example\.test:14443 \{\n bind 127\.0\.0\.1\n tls \/fixture\/server.crt \/fixture\/server.key/);
 assert.match(value,/header_up -Forwarded/);assert.match(value,/header_up -X-Platform-Client/);assert.match(value,/respond "Not Found" 404/);assert.doesNotMatch(value,/review\/admin|file_server|staticReview/);
});
test('synthetic Caddy rejects changed routes headers upstreams and arbitrary paths',()=>{
 for(const candidate of [source+'\n',source.replace('/login','/review/admin'),source.replace('3002','4000'),source.replace('header_up -Forwarded','header_up Forwarded attacker')])assert.throws(()=>fixtureCaddyfile(candidate,'/fixture/server.crt','/fixture/server.key'),/Reviewed synthetic Caddy configuration changed/);
 for(const path of ['/fixture/server.crt\nrespond x','relative','/fixture/key"'])assert.throws(()=>fixtureCaddyfile(source,path,'/fixture/server.key'),/Invalid fixture TLS paths/);
});

test('private TLS login redirects require exactly the expected local target for HTTP and streamed Next responses',()=>{
 const cold='/login?return_to=%2Fpersonal%2Fedit';
 const streamed=(target:string)=>({status:200,location:'',body:`<meta http-equiv="refresh" id="__next-page-redirect" content="1;url=${target}"/>`});
 const direct=(target:string)=>({status:307,location:target,body:''});
 for(const response of [direct,streamed]){
  assert.equal(fixtureLoginRedirect(response('/login')),true);
  assert.equal(fixtureLoginRedirect(response(cold),cold),true);
  assert.equal(fixtureLoginRedirect(response(cold)),false);
  assert.equal(fixtureLoginRedirect(response('/login'),cold),false);
  for(const wrong of [cold+'-extra',cold+'&other=1','/login?return_to=%2Fpersonal%2Ffinance','https://outside.invalid'+cold]){
   assert.equal(fixtureLoginRedirect(response(wrong),cold),false);
  }
 }
 for(const marker of [streamed(cold).body.replace('__next-page-redirect','untrusted-marker'),streamed(cold).body.replace(' id=',' data-id=')]){
  assert.equal(fixtureLoginRedirect({...streamed(cold),body:marker},cold),false);
 }
});
