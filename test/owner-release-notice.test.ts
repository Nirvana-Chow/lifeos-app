import * as navigationIcons from '../src/workbench/navigation-icons.ts';
import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';import ts from 'typescript';
import {isWorkspaceRoute} from '../src/personal-candidate/workspace-route-context.ts';
import {projectDetailHref} from '../src/personal-candidate/project-detail-href.ts';
import {ownerModules,verifiedModuleScope} from '../src/ui-review/owner-modules.ts';
import * as selectors from '../src/ui-review/selectors.ts';
import * as privateNavigation from '../src/workbench/private-navigation.ts';
import * as workspaceHierarchy from '../src/ui-review/workspace-hierarchy.ts';
const jsx={jsx:(type:unknown,props:Record<string,unknown>)=>({type,props}),jsxs:(type:unknown,props:Record<string,unknown>)=>({type,props}),Fragment:'fragment'};
function nodes(tree:any,match:(node:any)=>boolean):any[]{if(!tree||typeof tree!=='object')return[];if(Array.isArray(tree))return tree.flatMap(n=>nodes(n,match));return[...(match(tree)?[tree]:[]),...nodes(tree.props?.children,match)];}
function render(phase:'idle'|'uncertain'|'rejected',foreign=false){
 const calls:string[]=[],module={exports:{} as any};
 const imports:Record<string,unknown>={'react/jsx-runtime':jsx,'./ui/button':{Button:'button'},
  './requirement-support-hooks':{useSupportOwner:()=>({owner:{ownerId:'owner',spaceId:'space',writable:true,requirementsEnabled:true,requirementSupportEnabled:true},session:{retry:()=>calls.push('retry')},mutation:{phase,pending:{kind:'read'}}})},
  './owner-release-notice.module.css':{default:{}}};
 const code=ts.transpileModule(readFileSync(new URL('../src/ui-review/owner-release-notice.tsx',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}}).outputText;
 new Function('require','module','exports',code)((name:string)=>{assert.ok(name in imports);return imports[name];},module,module.exports);
 return{calls,tree:module.exports.OwnerReleaseNotice({scope:JSON.stringify([foreign?'other':'owner','space'])})};
}
test('an interrupted reminder stays recoverable inline and is hidden across owner scope',()=>{
 const {tree,calls}=render('uncertain');const recovery=nodes(tree,n=>n.props?.role==='status')[0];assert.ok(recovery);
 nodes(recovery,n=>n.type==='button')[0].props.onClick();assert.deepEqual(calls,['retry']);
 assert.equal(nodes(recovery,n=>n.props?.href==='/personal/requirements/updates').length,1);
 assert.equal(render('uncertain',true).tree,null);
});
test('an ordinary or rejected reminder renders no automatic announcement',()=>{
 assert.equal(render('idle').tree,null);assert.equal(render('rejected').tree,null);
});

test('workspace settings navigation keeps the three legacy routes outside the default menu',()=>{
 const source=readFileSync(new URL('../src/ui-review/workspace.tsx',import.meta.url),'utf8');
 const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}}).outputText;
 const scope=JSON.stringify(['owner','space']);
 const status={scope:'personal-manual-candidate',storageVerified:true,ownerId:'owner',spaceId:'space',requirementsEnabled:true,requirementSupportEnabled:true};
 const jsxOnly=new Set(['../personal-search/dialog','lucide-react','./ui/button','./ui/input','./ui/badge','./ui/dialog','./task-table','./task-project-gantt','./task-board','./task-grid','../workbench/theme-switch','./category-grid','./owner-release-notice','../personal-candidate/privacy','./requirements-page','./daily-overview']);
 const components=new Proxy({},{get:(_target,name)=>String(name)});
 function settings(value:unknown,preferenceScope=scope){
  const navigated:string[]=[],module={exports:{} as any};
  const imports:Record<string,unknown>={
   '../workbench/workspace-layout-control':{},'radix-ui':{Popover:{}},
   '../web-assistant/web-assistant':{WebAssistantHeaderButton:()=>null,useWebAssistantTodoNavigation:()=>{}},
   'react/jsx-runtime':jsx,
   react:{useEffect:()=>{},useLayoutEffect:()=>{},useMemo:(fn:()=>unknown)=>fn(),useRef:(value:unknown)=>({current:value}),useState:(value:unknown)=>[value,()=>{}]},
   '../personal-candidate/project-detail-href':{projectDetailHref},
   '../personal-candidate/privacy':{LogoutButton:'logout-button',useOwnerPageVerification:()=>null},
   '../personal-candidate/workspace-route-context':{isWorkspaceRoute},
   '../workbench/navigation-icons':navigationIcons,
   './selectors':selectors,'./workspace-hierarchy':workspaceHierarchy,'../workbench/private-navigation':privateNavigation,
   './owner-module-navigation':{useOwnerModules:(enabled:boolean,currentScope:string|null)=>({links:enabled?ownerModules(value,currentScope):[],scope:verifiedModuleScope(value),path:'/personal/requirements/updates'}),OwnerModuleLinks:'owner-links'},
  };
  // Inspect the real workspace tree and capability mapper. JSX-only children
  // need no browser, data reads or independent implementations of their UI.
  new Function('require','module','exports',code)((name:string)=>{
   if(name in imports)return imports[name];
   if(name.endsWith('.css'))return {default:{}};
   assert.ok(jsxOnly.has(name),'unexpected workspace dependency '+name);return components;
  },module,module.exports);
  const tree=module.exports.LifeOSWorkspace({state:{status:'unknown'},access:{authenticated:true,writable:false,loginAllowed:true},initialPage:'settings',viewPreferenceScope:preferenceScope,onNavigatePage:(page:string)=>navigated.push(page)});
  const sidebar=nodes(tree,node=>node.type==='aside');assert.equal(sidebar.length,1);
 const navigation=nodes(sidebar[0],node=>node.type==='nav'&&node.props?.['aria-label']==='设置分类');assert.equal(navigation.length,1);
  const pool=nodes(navigation[0],node=>node.props?.['aria-label']==='需求池'&&typeof node.props?.onClick==='function');assert.equal(pool.length,1);
  pool[0].props.onClick();assert.deepEqual(navigated,['requirements'],'the pool keeps its existing finite workspace destination');
  return nodes(navigation[0],node=>node.type==='owner-links').flatMap(node=>node.props.links.map((link:{href:string})=>link.href));
 }
 for(const closed of [null,{}, {...status,storageVerified:false},{...status,requirementsEnabled:false},{...status,requirementSupportEnabled:false}])assert.deepEqual(settings(closed),[]);
 assert.deepEqual(settings(status,JSON.stringify(['foreign-owner','space'])),[]);
 assert.deepEqual(settings(status),[]);
});
