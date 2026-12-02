import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
import {createRequire} from 'node:module';
import {dirname,resolve,extname} from 'node:path';
import * as React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import ts from 'typescript';
import type {PersonalSearchDateRange} from '../src/personal-candidate/search-dates.ts';
function load(file:string):any{const native=createRequire(import.meta.url),cache=new Map<string,any>();function read(path:string):any{if(cache.has(path))return cache.get(path);const m={exports:{}};cache.set(path,m.exports);const code=ts.transpileModule(readFileSync(path,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}}).outputText;new Function('require','module','exports',code)((name:string)=>{if(name.endsWith('.css'))return{__esModule:true,default:{}};if(!name.startsWith('.'))return native(name);const base=resolve(dirname(path),name),target=extname(base)?base:[base+'.tsx',base+'.ts',base].find(existsSync);assert.ok(target);return read(target);},m,m.exports);return m.exports;}return read(resolve(file));}
const row={type:'todo',id:'11111111-1111-4111-8111-111111111111',sourceId:'22222222-2222-4222-8222-222222222222',revision:2,title:'Synthetic task',text:'Original long body',excerpt:'Matched body',date:null,dateLabel:'截止日期',sourceLabel:'本人手工记录'};
function render(state:any,selection:any=null,range?:PersonalSearchDateRange,returnPage?:number){const file='src/personal-search/view.tsx';assert.ok(existsSync(file),'search page view is missing');const{PersonalSearchView}=load(file);return renderToStaticMarkup(React.createElement(PersonalSearchView,{query:'a & b',range,selection,state,returnPage,onRetry:()=>{}}));}
test('date filters start collapsed unless the query already has a date filter',()=>{
 const html=render({phase:'idle'});
 assert.match(html,/<details(?=[\s>])(?![^>]*\bopen=)[^>]*>\s*<summary[^>]*>筛选<\/summary>/);
 assert.match(html,/<button[^>]*type="submit"[^>]*>搜索<\/button>[\s\S]*<details/);
 for(const range of [{from:'2025-12-31'},{to:'2025-12-31'},{monthDay:'02-29'}]){
  assert.match(render({phase:'idle'},null,range),/<details[^>]*\bopen=""[^>]*>\s*<summary[^>]*>筛选<\/summary>/);
 }
});
test('search results expose query, record type, unknown date, prose and stable original destination',()=>{const html=render({phase:'ready',data:{query:'a & b',rows:[row],coverage:{types:['todo'],scanned:1,matched:1},detail:null,detailUnavailable:false}});for(const text of ['Synthetic task','待办','日期未知','Matched body','已搜索 1 条','a &amp; b','来源 ID','22222222-2222-4222-8222-222222222222'])assert.ok(html.includes(text),text);assert.match(html,/href="\/personal\/search\?q=a\+%26\+b&amp;type=todo&amp;id=11111111/);assert.match(html,/<label[^>]*for="personal-search-query"/);assert.ok(html.includes('id="personal-search-result-'+row.id+'"'));});
test('empty data, no match, errors and expired session have different truthful states',()=>{const ready=(scanned:number)=>({phase:'ready',data:{query:'none',rows:[],coverage:{types:['todo'],scanned,matched:0},detail:null,detailUnavailable:false}});assert.match(render(ready(0)),/当前授权范围内还没有记录/);assert.match(render(ready(3)),/没有匹配/);assert.match(render({phase:'error',message:'读取失败'}),/读取失败/);const auth=render({phase:'auth',message:'会话已失效'});assert.match(auth,/会话已失效/);assert.match(auth,/href="\/login"/);assert.ok(!auth.includes('Synthetic task'));});
test('original detail retains query return URL and shows full prose rather than a mutation form',()=>{const html=render({phase:'ready',data:{query:'a & b',rows:[row],coverage:{types:['todo'],scanned:1,matched:1},detail:row,detailUnavailable:false}},{type:'todo',id:row.id});assert.match(html,/Original long body/);assert.match(html,/返回搜索结果/);assert.ok(html.includes('href="/personal/search?q=a+%26+b#personal-search-result-'+row.id+'">返回搜索结果'));assert.match(html,/<h2 tabindex="-1">Synthetic task<\/h2>/);assert.ok(!html.includes('保存'));assert.match(html,/只读/);});
test('a failed original detail can return to the same search page while authorization errors stay closed',()=>{
 const selection={type:'todo',id:row.id},range={monthDay:'02-29'};
 const failure={phase:'error',message:'读取失败'};
 const html=render(failure,selection,range,2);
 assert.match(html,/重新读取/);
 assert.ok(html.includes('href="/personal/search?q=a+%26+b&amp;monthDay=02-29&amp;searchPage=2#personal-search-result-'+row.id+'">返回搜索结果'));
 assert.doesNotMatch(render(failure,selection,range),/返回搜索结果/);
 assert.doesNotMatch(render({phase:'auth',message:'会话已失效'},selection,range,2),/返回搜索结果/);
});
