import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import test from 'node:test';
import ts from 'typescript';
import {ownerModules} from '../src/ui-review/owner-modules.ts';
import {cookingPlansPageEnabled} from '../src/cooking/plan-config.ts';
import {validateId} from '../src/platform/domain.ts';

const recipe={id:'0123456789abcdef',name:'合成菜谱',category:'vegetable_dish',difficulty:1,ingredients:['合成食材'],sourceUrl:'https://example.invalid',sections:[]};
const scope=JSON.stringify(['fixture-owner','fixture-space']);
const status={scope:'personal-manual-candidate',storageVerified:true,ownerId:'fixture-owner',spaceId:'fixture-space'};
const routes=['app/personal/cooking/page.tsx','app/personal/cooking/[id]/page.tsx'];
type Query=Record<string,string|string[]|undefined>;
function loadRoute(path:string,identity:unknown,recipeSelectionEnabled=false,planVersion?:string,calendarVersion='personal-calendar-v1') {
 const mod={exports:{} as {default:(input:{params:Promise<{id:string}>;searchParams:Promise<Query>})=>Promise<any>}};
 const catalogReads:string[]=[];
 const jsx=(type:unknown,props:unknown)=>({type,props});
 const imports:Record<string,unknown>={
  'react/jsx-runtime':{jsx,jsxs:jsx},
  'next/headers':{headers:async()=>new Headers()},
  'next/navigation':{redirect:(url:string)=>{throw Error('redirect:'+url);},notFound:()=>{throw Error('not found');}},
  runtime:{readPlatformPagePrincipal:async()=>{if(identity instanceof Error)throw identity;return identity;},readPlatformRecipeSelectionCapability:async()=>recipeSelectionEnabled},
  frame:{CookingFrame:'frame'},
  catalog:{categories:[{id:recipe.category,label:'素菜'}],listRecipes:()=>{catalogReads.push('all');return [recipe];},getRecipe:(id:string)=>{catalogReads.push(id);return id===recipe.id?recipe:undefined;}},
  workspace:{CookingWorkspace:'workspace'},detail:{CookingRecipe:'recipe'},'recipe-selection-workbench':{RecipeSelections:'selection'},
  'plan-config':{cookingPlansPageEnabled},
  domain:{validateId},
 };
 const output=ts.transpileModule(readFileSync(path,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}}).outputText;
 new Function('require','module','exports','process',output)((name:string)=>{
  const key=name.startsWith('.')?name.split('/').at(-1)!:name;
  assert.ok(key in imports,'Unexpected import '+name);return imports[key];
 },mod,mod.exports,{env:{LIFEOS_PERSONAL_COOKING_PLANS:planVersion,LIFEOS_PERSONAL_CALENDAR:calendarVersion}});
 return {page:(id=recipe.id,query:Query={})=>mod.exports.default({params:Promise.resolve({id}),searchParams:Promise.resolve(query)}),catalogReads};
}

test('cooking entry is available to the verified owner scope only',()=>{
 assert.deepEqual(ownerModules(status,scope).find(link=>link.id==='cooking'),{id:'cooking',label:'做饭',href:'/personal/cooking'});
 for(const state of [null,{...status,storageVerified:false},{...status,spaceId:'other-space'}])
  assert.equal(ownerModules(state,scope).some(link=>link.href==='/personal/cooking'),false);
});

test('both cooking URLs require verified access before looking up catalog data',async()=>{
 for(const path of routes)for(const identity of [null,Error('owner service unavailable')]){
  const {page,catalogReads}=loadRoute(path,identity);
  await assert.rejects(page(),/redirect:\/login/);
  assert.deepEqual(catalogReads,[]);
 }
});

test('owner can open catalog and direct details; unknown IDs fail closed',async()=>{
 const list=loadRoute(routes[0]!,{ownerId:'fixture-owner'});
 const catalog=await list.page();
 assert.equal(catalog.type,'frame');
 assert.equal(catalog.props.children.type,'workspace');
 assert.deepEqual(list.catalogReads,['all']);
 const detail=loadRoute(routes[1]!,{ownerId:'fixture-owner'});
 const selected=await detail.page();
 assert.equal(selected.type,'frame');
 assert.deepEqual(selected.props.children.props,{recipe,categoryLabel:'素菜',recipeSelectionEnabled:false,cookingPlanEnabled:false});
 await assert.rejects(detail.page('0000000000000000'),/not found/);
});

test('planning controls remain separate from the recipe collection capability',async()=>{
 const identity={ownerId:'fixture-owner'};
 assert.equal((await loadRoute(routes[1]!,identity,true,'unknown').page()).props.children.props.cookingPlanEnabled,false);
 assert.equal((await loadRoute(routes[1]!,identity,true,'cooking-plans-v1','').page()).props.children.props.cookingPlanEnabled,false);
 const enabled=(await loadRoute(routes[1]!,identity,false,'cooking-plans-v1').page()).props.children.props;
 assert.equal(enabled.cookingPlanEnabled,true);
 assert.equal(enabled.recipeSelectionEnabled,false);
});

test('only a canonical schedule ID reaches verification on an enabled recipe page',async()=>{
 const identity={userId:'fixture-owner'};
 const page=loadRoute(routes[1]!,identity,false,'cooking-plans-v1').page;
 const eventId='d5e61f55-db1b-44ca-b67c-14dd128dbb41';
 assert.deepEqual((await page(recipe.id,{fromSchedule:eventId})).props.children.props.scheduleOrigin,{eventId,ownerId:identity.userId});
 for(const fromSchedule of [[eventId,eventId],'https://example.invalid/event',undefined])
  assert.equal((await page(recipe.id,{fromSchedule})).props.children.props.scheduleOrigin,undefined);
 assert.equal((await loadRoute(routes[1]!,identity).page(recipe.id,{fromSchedule:eventId})).props.children.props.scheduleOrigin,undefined);
});


test('collection entry and controls stay closed unless separately enabled on the verified owner route',async()=>{
 const collection='app/personal/cooking/recipes/page.tsx';
 const identity={ownerId:'fixture-owner'};
 await assert.rejects(loadRoute(collection,null,true).page(),/redirect:\/login/);
 await assert.rejects(loadRoute(collection,identity).page(),/not found/);
 assert.equal((await loadRoute(collection,identity,true).page()).props.children.type,'selection');
 for(const path of routes){
  assert.equal((await loadRoute(path,identity).page()).props.children.props.recipeSelectionEnabled,false);
  assert.equal((await loadRoute(path,identity,true).page()).props.children.props.recipeSelectionEnabled,true);
 }
});
