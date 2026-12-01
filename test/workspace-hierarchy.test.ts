import test from 'node:test';
import assert from 'node:assert/strict';
import type {AreaRow,ProjectRow} from '../src/ui-review/contract.ts';
import type {OwnerModuleLink} from '../src/ui-review/owner-modules.ts';

import {ownerModules} from '../src/ui-review/owner-modules.ts';
import * as hierarchy from '../src/ui-review/workspace-hierarchy.ts';
const project=(id:string,area:ProjectRow['area'],stage='active'):ProjectRow=>({id,title:id,revision:1,area,stage,nextStep:'真实下一步'});

test('navigation groups only supplied authorized links without dropping or duplicating existing destinations',()=>{
 assert.equal(typeof hierarchy.groupWorkspaceModules,'function','grouped workspace navigation is required');
 const links:OwnerModuleLink[]=[{id:'journal',label:'日记',href:'/personal/journal'},{id:'calendar',label:'日程',href:'/personal/schedule'},{id:'finance',label:'财务',href:'/personal/finance'}];
 assert.deepEqual(hierarchy.groupWorkspaceModules(links).map(group=>[group.label,group.links.map(link=>link.id)]),[['日常',['calendar','journal']],['财务',['finance']]]);
 const development:OwnerModuleLink={id:'development-projects',label:'开发项目',href:'/personal/development-projects'};
 assert.deepEqual(hierarchy.groupWorkspaceModules([development]).map(({label,pages,links})=>[label,pages,links]),[
  ['日常',['overview','tasks'],[]],['开发项目',[],[development]],
 ]);
 assert.deepEqual(hierarchy.groupWorkspaceModules([]).flatMap(group=>group.links),[]);
 assert.deepEqual(hierarchy.groupWorkspaceModules(links).flatMap(group=>group.links).map(link=>link.href).sort(),['/personal/finance','/personal/journal','/personal/schedule']);
});

test('domain overview associates active projects by stable identity and retains unassigned and unloaded references',()=>{
 assert.equal(typeof hierarchy.overviewDomains,'function','domain project overview is required');
 const areas:AreaRow[]=[{id:'a',title:'相同名称',revision:1},{id:'b',title:'相同名称',revision:1}];
 const projects=[project('first',{id:'b',title:'相同名称'}),project('second',null),project('third',{id:'missing',title:'未加载领域'}),project('planned',{id:'a',title:'相同名称'},'planned'),project('done',null,'completed')];
 const result=hierarchy.overviewDomains(areas,projects);
 assert.deepEqual(result.map(group=>[group.id,group.title,group.projects.map(row=>row.id)]),[['a','相同名称',[]],['b','相同名称',['first']],['missing','未加载领域',['third']],[null,'未关联领域',['second']]]);
 assert.equal(result[2].loaded,false);
 assert.equal(result[1].projects[0].nextStep,'真实下一步');
 assert.equal(projects.length,5);
 assert.deepEqual(hierarchy.overviewDomains([],[]),[]);
});

test('search is discoverable in the authorized navigation grouping',()=>{
 const search={id:'search',label:'搜索本人记录',href:'/personal/search'} as OwnerModuleLink;
 assert.deepEqual(hierarchy.groupWorkspaceModules([search]).flatMap(group=>group.links),[search]);
});

test('support and tool destinations stay outside the business tabs',()=>{
 const links:OwnerModuleLink[]=[
  {id:'storage-review',label:'存储审核',href:'/personal/storage-review'},
  {id:'file-handoffs',label:'文件交接',href:'/personal/file-handoffs'},
  {id:'updates',label:'更新记录',href:'/personal/requirements/updates'},
  {id:'project-reports',label:'项目回顾',href:'/personal/reports'},
 ];
 assert.deepEqual(hierarchy.groupWorkspaceModules(links).map(group=>group.label),['日常']);
 assert.deepEqual(hierarchy.groupWorkspaceModules(links).flatMap(group=>group.links),[]);
});

test('cooking is in learning independently of the media flag and remains owner-scoped',()=>{
 const status={scope:'personal-manual-candidate',ownerId:'synthetic-owner',spaceId:'synthetic-space',storageVerified:true,peopleEnabled:true};
 for(const mediaEnabled of [true,false]){
  const groups=hierarchy.groupWorkspaceModules(ownerModules({...status,mediaEnabled},null));
  assert.deepEqual(groups.find(group=>group.id==='learning')?.links.map(link=>link.href),
   mediaEnabled?['/personal/media','/personal/cooking']:['/personal/cooking']);
  assert.deepEqual(groups.find(group=>group.id==='relationships')?.links.map(link=>link.href),['/personal/people']);
 }
 assert.deepEqual(hierarchy.groupWorkspaceModules(ownerModules(status,'foreign-scope')).flatMap(group=>group.links),[]);
});

test('development projects are gated and career and resume remain distinct links',()=>{
 const links:OwnerModuleLink[]=[
  {id:'development-projects',label:'开发项目',href:'/personal/development-projects'},
  {id:'career',label:'职业',href:'/personal/career'},
  {id:'resume',label:'简历',href:'/personal/resume'},
 ];
 const groups=hierarchy.groupWorkspaceModules(links);
 assert.deepEqual(groups.find(group=>group.id==='development-projects')?.pages,[]);
 assert.deepEqual(groups.find(group=>group.id==='development-projects')?.links,[links[0]]);
 assert.deepEqual(groups.find(group=>group.id==='career')?.links,links.slice(1));
});
