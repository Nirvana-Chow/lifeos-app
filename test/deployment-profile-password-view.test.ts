import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {renderAuthComponent} from './helpers/auth-component-render.ts';

const passwordPath='src/personal-candidate/password-page.tsx';
function namedInput(html:string,name:string){const input=html.match(/<input[^>]*>/g)?.find(input=>input.includes('name="'+name+'"'));assert.ok(input);return input;}
function username(html:string){return namedInput(html,'username');}
function load(path:string,mock:(name:string)=>unknown):any{
 const module={exports:{} as any};
 const jsx={jsx:(type:unknown,props:unknown)=>({type,props}),jsxs:(type:unknown,props:unknown)=>({type,props}),Fragment:'fragment'};
 const code=ts.transpileModule(readFileSync(path,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}}).outputText;
 new Function('require','module','exports',code)((name:string)=>name==='react/jsx-runtime'?jsx:mock(name),module,module.exports);
 return module.exports;
}

test('change-only password username defaults to owner, stays readonly and hydration-disabled',()=>{
 const html=renderAuthComponent(passwordPath,'PasswordPage',{enabled:true,changeOnly:true});
 const input=username(html);assert.match(input,/value="owner"/);assert.match(input,/readOnly=""/i);
 assert.match(input,/type="text"/);assert.match(input,/autoComplete="username"/i);assert.match(html,/<fieldset disabled=""/);
 assert.match(namedInput(html,'currentPassword'),/autoComplete="current-password"/i);
 assert.match(namedInput(html,'newPassword'),/minLength="12"[^>]*maxLength="128"/i);
});

test('synthetic display alias changes only the readonly change-only username',()=>{
 const html=renderAuthComponent(passwordPath,'PasswordPage',{enabled:true,changeOnly:true,ownerAlias:'fixture_alias'});
 assert.match(username(html),/value="fixture_alias"/);assert.match(username(html),/readOnly=""/i);
 assert.match(html,/<fieldset disabled=""/);assert.ok(html.includes('action="/account/password"'));
 assert.match(namedInput(html,'confirmation'),/autoComplete="new-password"/i);
});

test('invalid or coercible view aliases safely fall back to the original username',()=>{
 for(const ownerAlias of ['', 'OWNER', '<b>fixture</b>', 'fixture@example.invalid', 'fixture\n', ' fixture', true, ['fixture'], {toString:()=> 'fixture'}]){
  const html=renderAuthComponent(passwordPath,'PasswordPage',{enabled:true,changeOnly:true,ownerAlias});
  assert.match(username(html),/value="owner"/);assert.match(username(html),/readOnly=""/i);
 }
});

test('disabled legacy fallback receives alias without becoming editable or changing redirect destination',()=>{
 const html=renderAuthComponent('src/personal-candidate/legacy-password-entry.tsx','LegacyPasswordEntry',{enabled:true,ownerAlias:'fixture_alias'});
 assert.match(html,/<fieldset[^>]*disabled=""[^>]*data-legacy-password-entry/);
 assert.match(username(html),/value="fixture_alias"/);assert.match(username(html),/readOnly=""/i);
 const source=readFileSync('src/personal-candidate/legacy-password-entry.tsx','utf8');
 assert.ok(source.includes("window.location.replace('/personal?modal=settings&panel=security')"));
});

function serverPage(path:string,principal:unknown,calls:string[],alias:string|null='fixture_alias'){
 return load(path,name=>{
  if(name==='next/headers')return {headers:async()=>new Headers()};
  if(name==='next/navigation')return {redirect:(url:string)=>{throw Error('redirect '+url);}};
  if(name.endsWith('/platform/runtime'))return {
   readPlatformPagePrincipal:async()=>{calls.push('principal');if(principal instanceof Error)throw principal;return principal;},
   readPlatformPasswordCapability:async()=>{calls.push('password');return true;},
   readPlatformLoginCapability:async()=>{calls.push('login');return alias===null?{}:{ownerAlias:alias};},
  };
  if(name.endsWith('/session-duration/guard'))return {OwnerPageReadUnavailable:'unavailable'};
  if(name.endsWith('/session-duration/client'))return {personalLoginHref:()=>'/login'};
  if(name.endsWith('/key-management-config'))return {keyManagementFlag:'SYNTHETIC_UNUSED_FLAG'};
  if(name.endsWith('/private-navigation'))return {readWorkspaceLocation:()=>({page:'tasks'})};
  if(name.endsWith('/live-workspace'))return {LivePersonalWorkspace:'workspace'};
  if(name.endsWith('/focused-workspace'))return {FocusedPersonalWorkspace:'focused'};
  if(name.endsWith('/legacy-password-entry'))return {LegacyPasswordEntry:'legacy'};
  if(name.endsWith('/platform/domain'))return {validateId:(id:string)=>id};
  throw Error('Unexpected synthetic page dependency '+name);
 }).default;
}
for(const path of ['app/personal/page.tsx','app/personal/edit/page.tsx','app/account/password/page.tsx']){
 test(path+' reads alias only after the unchanged principal gate and passes it to the owned view',async()=>{
  for(const principal of [null,new Error('synthetic-unavailable'),{userId:'fixture-owner'}]){
   const calls:string[]=[];const page=serverPage(path,principal,calls);const invoke=()=>page({searchParams:Promise.resolve({})});
   if(principal instanceof Error&&path!=='app/account/password/page.tsx')assert.equal((await invoke()).type,'unavailable');
   else if(!principal||principal instanceof Error)await assert.rejects(invoke(),{message:'redirect /login'});
   else{const result=await invoke();assert.equal(result.props.ownerAlias,'fixture_alias');assert.equal(result.props.passwordEnabled??result.props.enabled,true);}
   assert.deepEqual(calls,principal&&!(principal instanceof Error)?['principal','password','login']:['principal']);
  }
  const calls:string[]=[];const page=serverPage(path,{userId:'fixture-owner'},calls,null);
  assert.equal((await page({searchParams:Promise.resolve({})})).props.ownerAlias,undefined);
 });
}

test('non-task focused editor does not initialize unrelated password or alias capabilities',async()=>{
 const calls:string[]=[];const page=serverPage('app/personal/edit/page.tsx',{userId:'fixture-owner'},calls);
 assert.equal((await page({searchParams:Promise.resolve({type:'project',id:'fixture-project'})})).type,'focused');
 assert.deepEqual(calls,['principal']);
});

test('workspace context task frame and security panel retain alias, embedded mode and close guard',()=>{
 const route={publishTaskFrame:()=>{}};
 const module=load('src/personal-candidate/live-workspace.tsx',name=>{
  if(name==='react')return {useContext:()=>route,useRef:()=>({current:null}),useLayoutEffect:()=>{}};
  if(name==='./workspace-route-context')return {WorkspaceRouteContext:{}};
  if(name==='./task-status-batch-context')return {TaskStatusBatchContext:{Provider:'batch-provider'}};
  if(name==='../ui-review/workspace')return {LifeOSWorkspace:'shell'};
  if(name==='./connected-workspace')return {ConnectedPersonalWorkspace:'connected'};
  if(name==='./password-page')return {PasswordPage:'password'};
  if(name==='../session-duration/settings')return {DeviceSessionsSettings:'sessions'};
  if(name==='./account-api-keys')return {AccountApiKeys:'keys'};
  if(name==='./classification-review')return {ClassificationReview:'classification'};
  if(name==='./task-classification-preview')return {TaskClassificationPreviewDialog:'preview'};
  throw Error('Unexpected synthetic workspace dependency '+name);
 });
 const live=module.LivePersonalWorkspace({ownerAlias:'fixture_alias',passwordEnabled:true});
 const published=live.props.children({page:'tasks'}).props.frame;
 assert.equal(published.ownerAlias,'fixture_alias');assert.equal(published.passwordEnabled,true);
 const shell=module.PersonalWorkspaceView(published).props.children;
 const panel=shell.props.renderSettingsPanel('security');const password=panel.props.children.find((child:any)=>child.type==='password');
 assert.equal(password.props.ownerAlias,'fixture_alias');assert.equal(password.props.enabled,true);
 assert.equal(password.props.changeOnly,true);assert.equal(password.props.embedded,true);assert.ok(password.props.closeGuard);
 assert.equal(shell.props.ownerAlias,undefined,'alias must not leak as a generic workspace prop');
});
