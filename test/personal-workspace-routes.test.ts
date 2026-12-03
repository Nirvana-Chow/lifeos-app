import {keyManagementFlag} from '../src/agent-api/key-management-config.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import ts from 'typescript';
import {personalLoginHref} from '../src/session-duration/client.ts';
import{readWorkspacePage,readWorkspaceLocation}from'../src/workbench/private-navigation.ts';
import {validateId} from '../src/platform/domain.ts';
function page(path:string,authenticated=true,backendAvailable=true){
 const module={exports:{} as {default:(props?:unknown)=>Promise<React.ReactNode>}};
 const source=ts.transpileModule(readFileSync(path,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText;
 new Function('require','module','exports',source)((name:string)=>{
  if(name==='react/jsx-runtime')return {jsx:React.createElement,jsxs:React.createElement};
  if(name.endsWith('/key-management-config'))return {keyManagementFlag};
  if(name.endsWith('/private-navigation'))return {readWorkspacePage,readWorkspaceLocation};
  if(name.endsWith('/session-duration/client'))return {personalLoginHref};
  if(name.endsWith('/session-duration/guard'))return {OwnerPageReadUnavailable:()=>React.createElement('div',{'data-owner-unavailable':'true'})};
  if(name==='next/headers')return {headers:async()=>new Headers()};
  if(name==='next/navigation')return {redirect:(url:string)=>{throw Error('REDIRECT '+url);}};
  if(name.endsWith('/runtime'))return {readPlatformPasswordCapability:async()=>false,readPlatformLoginCapability:async()=>({}),readPlatformPagePrincipal:async()=>{if(!backendAvailable)throw Error('synthetic owner read failure');return authenticated?{ownerId:'synthetic-owner'}:null;}};
  if(name.endsWith('/live-workspace'))return {LivePersonalWorkspace:(props:Record<string,unknown>)=>React.createElement('div',{'data-page':props.initialPage,'data-modal':props.initialModal,'data-panel':props.initialSettingsPanel,'data-id':props.initialTaskId,'data-create':String(props.initialCreateTask??false)})};
  if(name.endsWith('/focused-workspace'))return {FocusedPersonalWorkspace:(props:{initialType:string;initialId?:string})=>React.createElement('div',{'data-focused':props.initialType,'data-id':props.initialId})};
  if(name.endsWith('/workspace'))return {PersonalWorkspace:()=>React.createElement('div',{'data-legacy':'true'})};
  if(name.endsWith('/domain'))return {validateId};
  if(name.endsWith('/workbench/navigation'))return {findModule:()=>({id:'todos'})};
  if(name.endsWith('/workbench/settings'))return {};
  if(name.endsWith('/connected-modules'))return {ConnectedModule:()=>null};
  throw Error('Unexpected route dependency '+name);
 },module,module.exports);return module.exports.default;
}
test('personal root defaults to overview while task and explicit create use the same shell',async()=>{
 const route=page('app/personal/page.tsx');
 assert.match(renderToStaticMarkup(await route({searchParams:Promise.resolve({})})),/data-page="overview"/);
 const tasks=renderToStaticMarkup(await route({searchParams:Promise.resolve({page:'tasks',create:'todo'})}));assert.match(tasks,/data-page="tasks"/);assert.match(tasks,/data-create="true"/);
});
test('todo deep link retains malformed or empty IDs and only absent ID creates',async()=>{
 const route=page('app/personal/edit/page.tsx');
 for(const id of ['','invalid-id','11111111-1111-4111-8111-111111111111']){
  const html=renderToStaticMarkup(await route({searchParams:Promise.resolve({type:'todo',id})}));assert.match(html,/data-page="tasks"/);assert.match(html,/data-create="false"/);assert.ok(html.includes('data-id="'+id+'"'));
 }
 assert.match(renderToStaticMarkup(await route({searchParams:Promise.resolve({type:'todo'})})),/data-create="true"/);
});
test('older journal and project editor URLs keep their focused workspace and validated ID',async()=>{
 const route=page('app/personal/edit/page.tsx');
 const id='11111111-1111-4111-8111-111111111111';
 for(const type of ['journal','project']){
  const valid=renderToStaticMarkup(await route({searchParams:Promise.resolve({type,id})}));
  assert.ok(valid.includes('data-focused="'+type+'"'));
  assert.ok(valid.includes('data-id="'+id+'"'));
  const malformed=renderToStaticMarkup(await route({searchParams:Promise.resolve({type,id:'bad/id'})}));
  assert.ok(malformed.includes('data-focused="'+type+'"'));
  assert.doesNotMatch(malformed,/data-id=/);
 }
});
test('both personal entries deny anonymous before constructing any workspace',async()=>{
 for(const path of ['app/personal/page.tsx','app/personal/edit/page.tsx'])await assert.rejects(page(path,false)({searchParams:Promise.resolve({type:'todo'})}),/REDIRECT \/login/);
});

test('owner read failure renders the retry surface and anonymous tasks retain their safe return path',async()=>{
 const unavailable=renderToStaticMarkup(await page('app/personal/page.tsx',true,false)({searchParams:Promise.resolve({page:'tasks'})}));
 assert.match(unavailable,/data-owner-unavailable="true"/);
 assert.doesNotMatch(unavailable,/data-page=/);
 await assert.rejects(page('app/personal/page.tsx',false)({searchParams:Promise.resolve({page:'tasks'})}),
  /REDIRECT \/login\?return_to=%2Fpersonal%3Fpage%3Dtasks/);
});
test('legacy todo navigation redirects to the single shell while synthetic review remains separate',async()=>{
 const section=page('app/review/admin/[...section]/page.tsx');
 await assert.rejects(section({params:Promise.resolve({section:['todos']}),searchParams:Promise.resolve({})}),/REDIRECT \/personal\?page=tasks/);
 await assert.doesNotReject(section({params:Promise.resolve({section:['todos']}),searchParams:Promise.resolve({mode:'synthetic-review'})}));
 const legacy=page('app/review/admin/personal/page.tsx');
 await assert.rejects(legacy({searchParams:Promise.resolve({type:'todo',id:'bad/id'})}),/REDIRECT \/personal\/edit\?type=todo&id=bad%2Fid/);
});

test('canonical finite page queries reach the existing controller without arbitrary routes',async()=>{const route=page('app/personal/page.tsx');for(const name of ['inbox','areas','projects'])assert.match(renderToStaticMarkup(await route({searchParams:Promise.resolve({page:name})})),new RegExp('data-page="'+name+'"'));for(const name of ['constructor','unknown','settings/data'])assert.match(renderToStaticMarkup(await route({searchParams:Promise.resolve({page:name})})),/data-page="overview"/);});

test('requirements has a canonical owner-gated destination and does not enable create from another query',async()=>{
 const route=page('app/personal/page.tsx');
 assert.match(renderToStaticMarkup(await route({searchParams:Promise.resolve({page:'requirements'})})),/data-page="requirements"/);
 assert.match(renderToStaticMarkup(await route({searchParams:Promise.resolve({page:'requirements',create:'todo'})})),/data-create="false"/);
 for(const name of ['requirements/extra','requirements&create=todo','Requirements'])assert.equal(readWorkspacePage(name),'overview');
 await assert.rejects(page('app/personal/page.tsx',false)({searchParams:Promise.resolve({page:'requirements'})}),/REDIRECT \/login/);
});

test('legacy and explicit settings queries resolve to the standalone finite settings page',async()=>{
 const route=page('app/personal/page.tsx');
 for(const query of [{page:'settings'},{page:'overview',modal:'settings',panel:'arbitrary'}]){
  const html=renderToStaticMarkup(await route({searchParams:Promise.resolve(query)}));assert.match(html,/data-page="settings"/);assert.doesNotMatch(html,/data-modal="settings"/);assert.match(html,/data-panel="index"/);
 }
 const html=renderToStaticMarkup(await route({searchParams:Promise.resolve({page:'projects',modal:'settings',panel:'api-keys'})}));assert.match(html,/data-page="settings"/);assert.match(html,/data-panel="api-keys"/);
});
