import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {createElement,type ReactElement,type ReactNode} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import ts from 'typescript';
import {readDeploymentProfile} from '../src/platform/deployment-profile.ts';
import {themeInitializationScript} from '../src/workbench/theme.ts';

const nativeRequire=createRequire(import.meta.url);
const source=readFileSync(new URL('../app/layout.tsx',import.meta.url),'utf8');
const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022}}).outputText;
const profile={LIFEOS_DEPLOYMENT_PROFILE:'personal-host-v1',LIFEOS_PERSONAL_DATABASE_NAME:'lifeos_platform_test_fixture',LIFEOS_PERSONAL_OWNER_ALIAS:'fixture_alias'};
const filing='京ICP备12345678号-1'; // Explicit synthetic display fixture, never an owner value.
const ThemeRuntime=()=>createElement('span',{'data-theme-runtime-fixture':'true'});
function load(env:Record<string,string|undefined>,connection:()=>Promise<void>=async()=>{}){
 const module={exports:{} as {default:(props:{children:ReactNode})=>Promise<ReactElement<Record<string, any>>>}};
 new Function('require','module','exports','process',code)((name:string)=>{
  if(name==='next/server')return{connection};
  if(name==='../src/platform/deployment-profile')return{readDeploymentProfile};
  if(name==='../src/workbench/theme')return{themeInitializationScript};
  if(name==='../src/workbench/theme-runtime')return{ThemeRuntime};
  if(name.endsWith('.css'))return{};
  assert.equal(name,'react/jsx-runtime');return nativeRequire(name);
 },module,module.exports,{env});
 return module.exports.default;
}
async function render(env:Record<string,string|undefined>){return renderToStaticMarkup(await load(env)({children:'Public <workspace> & content'}));}

test('runtime layout keeps public defaults without a filing when profile or optional filing is absent',async()=>{
 for(const env of [{},profile]){
  const tree=await load(env)({children:'Public <workspace> & content'});
  assert.equal(tree.type,'html');assert.equal(tree.props.lang,'zh-CN');assert.equal(tree.props.suppressHydrationWarning,true);
  const [head,body]=tree.props.children as ReactElement<Record<string, any>>[];
  assert.equal(head.type,'head');assert.equal((head.props.children as ReactElement<Record<string, any>>).props.dangerouslySetInnerHTML.__html,themeInitializationScript);
  assert.equal(body.type,'body');assert.equal(body.props.className,'lifeos-page-body');
  assert.equal((body.props.children as ReactElement<Record<string, any>>[])[0].type,ThemeRuntime);
  const html=renderToStaticMarkup(tree);
  assert.match(html,/Public &lt;workspace&gt; &amp; content/);assert.match(html,/data-theme-runtime-fixture="true"/);
  assert.doesNotMatch(html,/lifeos-filing-footer|ICP备|beian[.]miit[.]gov[.]cn/);
 }
});

test('valid synthetic filing renders exactly one document-flow footer with only public display data',async()=>{
 const html=await render({...profile,LIFEOS_PERSONAL_FILING_NUMBER:filing});
 assert.equal((html.match(/<footer /g)??[]).length,1);
 assert.ok(html.includes('<footer class="lifeos-filing-footer"><a href="https://beian.miit.gov.cn/" target="_blank" rel="noopener noreferrer">'+filing+'</a></footer>'));
 assert.ok(html.includes('</footer></body>'));
 assert.doesNotMatch(html,/fixture_alias|lifeos_platform_test_fixture|LIFEOS_/);
 assert.match(html,/Public &lt;workspace&gt; &amp; content/);
});

test('malformed profile or filing rejects instead of rendering unvalidated or silently absent data',async()=>{
 for(const env of [{...profile,LIFEOS_DEPLOYMENT_PROFILE:'unknown'},{...profile,LIFEOS_PERSONAL_OWNER_ALIAS:'OWNER'},...['','<script>alert(1)</script>',filing+'\n'].map(value=>({...profile,LIFEOS_PERSONAL_FILING_NUMBER:value})),{LIFEOS_PERSONAL_FILING_NUMBER:filing}]){
  await assert.rejects(render(env),/Deployment profile configuration unavailable/);
 }
});

test('connection is awaited unconditionally before accessing any deployment profile data',async()=>{
 for(const values of [{},profile,{...profile,LIFEOS_PERSONAL_FILING_NUMBER:filing}]){
  let connected=false,calls=0,reads=0,release!:()=>void;
  const pending=new Promise<void>(resolve=>{release=()=>{connected=true;resolve();};});
  const env=new Proxy(values,{get(target,key){assert.equal(connected,true,'profile read preceded request connection');reads++;return Reflect.get(target,key);}});
  const result=load(env,()=>{calls++;return pending;})({children:'fixture'});
  assert.equal(calls,1);assert.equal(reads,0);release();await result;assert.ok(reads>0);
 }
});

test('Next connection bailout propagates unchanged and cannot be swallowed by optional-profile handling',async()=>{
 const bailout=Object.assign(new Error('synthetic Next static-generation bailout'),{digest:'DYNAMIC_SERVER_USAGE'});
 let reads=0;
 const env=new Proxy({},{get(){reads++;throw Error('profile must not be accessed');}});
 await assert.rejects(load(env,async()=>{throw bailout;})({children:'fixture'}),error=>error===bailout);
 assert.equal(reads,0);
});
