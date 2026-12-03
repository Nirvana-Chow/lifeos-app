import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {renderToStaticMarkup} from 'react-dom/server';
import type {ReactElement} from 'react';
import ts from 'typescript';
import {readDeploymentProfile} from '../src/platform/deployment-profile.ts';
import {themeInitializationScript} from '../src/workbench/theme.ts';

test('public layout renders caller content without the original owner filing identity',async()=>{
 const module={exports:{} as {default:(props:{children:string})=>Promise<ReactElement>}},native=createRequire(import.meta.url);
 const code=ts.transpileModule(readFileSync('app/layout.tsx','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}}).outputText;
 new Function('require','module','exports','process',code)((name:string)=>{
  if(name==='next/server')return{connection:async()=>{}};
  if(name==='../src/platform/deployment-profile')return{readDeploymentProfile};
  if(name==='../src/workbench/theme')return{themeInitializationScript};
  if(name==='../src/workbench/theme-runtime')return{ThemeRuntime:()=>null};
  if(name.endsWith('.css'))return{};
  return native(name);
 },module,module.exports,{env:{}});
 const html=renderToStaticMarkup(await module.exports.default({children:'Public workspace content'}));
 assert.match(html,/Public workspace content/);
 assert.equal(/ICP备|网站备案|beian\.miit\.gov\.cn/.test(html),false,"public layout contains an owner-specific filing identity");
});
