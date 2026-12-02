import assert from 'node:assert/strict';
import test from 'node:test';
import {requirements, type Requirement} from '../src/platform/requirements.ts';
import type {RequirementItem} from '../src/requirements-candidate/service.ts';
import {requirementDelivery, requirementIsComplete} from '../src/ui-review/requirements-delivery.ts';
import {requirementRowProgress} from '../src/ui-review/requirements-row-progress.ts';

const observedAt='2026-11-26T08:00:00Z';
const mergedAt='2026-11-25T02:00:00Z', liveAt='2026-11-25T14:00:00Z';
const sha='a'.repeat(40), commit='https://github.com/Nirvana-Chow/lifeos-app/commit/'+sha;
const merged:Requirement['evidence'][number]={scope:'delivery-merged',ref:commit,at:mergedAt};
const live:Requirement['evidence'][number]={scope:'delivery-production-verified',ref:commit,at:liveAt,
 resultHref:'https://lifeos.nirvanachow.com/personal?page=projects',
 verificationHref:'https://github.com/Nirvana-Chow/lifeos-app/blob/'+sha+'/docs/verification/fixture.md'};

function fixture(state?: NonNullable<RequirementItem['fields']['workflow']>['state']): RequirementItem {
 const requirement:Requirement={...requirements().requirements[0],id:'LO-SYNTHETIC',status:'not_started',
  roadmap:undefined,evidence:[],blockedBy:[]};
 return {id:requirement.id,revision:1,sourceId:'10000000-0000-4000-8000-000000000001',baselineBinding:null,
  baselineConflict:false,requirement,fields:{title:requirement.title,body:'合成正文',phaseId:'foundation',priority:'P2',
   plannedStartOn:null,plannedEndOn:null,...(state?{workflow:{state,purpose:'合成用途',nextStep:'合成下一步'}}:{})}};
}

function progress(row: RequirementItem) {
 const delivery=requirementDelivery(row.requirement,row.fields.workflow,row.fields.body,observedAt);
 return {...requirementRowProgress(row,observedAt),historicallyAccepted:requirementIsComplete(row.requirement,delivery,observedAt)};
}

test('the summary row uses saved business workflow labels',()=>{
 for(const [state,label] of [['in_progress','登记为开发中'],['awaiting_review','待工程检查'],['planned','待开发'],
  ['blocked','有阻塞'],['done','已完成'],[undefined,'推进未记录']] as const){
  assert.deepEqual(progress(fixture(state)),{state:label,latest:undefined,
   action:state&&state!=='done'?{label:'下一步',text:'合成下一步'}:undefined,historicallyAccepted:false});
 }
});

test('saved workflow and historical release and acceptance can disagree',()=>{
 const row=fixture('done');
 row.requirement.evidence=[merged];
 assert.deepEqual(progress(row),{state:'已完成',latest:{label:'查看合并结果',href:commit,at:mergedAt},action:undefined,historicallyAccepted:false});
 row.requirement.evidence.push(live);
 row.requirement.status='accepted';
 row.requirement.acceptance={by:'user',baselineVersion:'fixture',ref:'synthetic-owner-review'};
 row.fields.workflow!.state='blocked';
 assert.deepEqual(progress(row),{state:'有阻塞',
  latest:{label:'打开正式站结果',href:live.resultHref,at:liveAt},
  action:{label:'下一步',text:'合成下一步'},historicallyAccepted:true});
 delete row.fields.workflow;
 assert.equal(progress(row).state,'推进未记录');
 row.fields.workflow=null;
 assert.equal(progress(row).state,'推进未记录');
 row.fields.workflow=fixture('done').fields.workflow;
 row.baselineConflict=true;
 assert.equal(progress(row).state,'推进未记录');
 row.baselineConflict=false;row.sourceId=null;row.revision=0;
 assert.equal(progress(row).state,'推进未记录');
});

test('future engineering evidence stays hidden without changing the saved workflow label',()=>{
 const row=fixture('done');
 const future='2026-11-26T08:00:01Z';
 row.requirement.status='accepted';
 row.requirement.acceptance={by:'user',baselineVersion:'fixture',ref:'synthetic-owner-review',at:future};
 row.requirement.evidence=[{...merged,at:future},{...live,at:future}];
 assert.deepEqual(progress(row),{state:'已完成',latest:undefined,action:undefined,historicallyAccepted:false});
 row.requirement.evidence=[merged,{...live,at:future}];
 assert.deepEqual(progress(row),{state:'已完成',latest:{label:'查看合并结果',href:commit,at:mergedAt},action:undefined,historicallyAccepted:false});
 row.requirement.evidence=[merged,live];
 assert.equal(progress(row).historicallyAccepted,false);
 row.requirement.acceptance.at=observedAt;
 assert.equal(progress(row).historicallyAccepted,true);
});

test('the latest applicable saved follow-up is dated without copying the private note or trusting future data',()=>{
 const row=fixture('in_progress');
 row.requirement.evidence=[merged,live];
 row.fields.body='【开发跟进 2026-11-25T08:00:00Z】\n合成早于上线\n【开发跟进 2026-11-26T07:00:00Z】\n合成正文哨兵\n【开发跟进 2031-11-26T00:00:00Z】\n未来记录';
 const result=progress(row);
 assert.deepEqual(result.latest,{label:'已记录跟进',at:'2026-11-26T07:00:00Z'});
 assert.doesNotMatch(JSON.stringify(result),/正文哨兵|未来记录/);
 row.baselineConflict=true;
 assert.equal(progress(row).latest?.href,live.resultHref);
 row.baselineConflict=false;row.sourceId=null;row.revision=0;
 assert.equal(progress(row).latest?.at,liveAt);
});

test('a known blocker takes priority only in the saved blocked state',()=>{
 const row=fixture('blocked');
 row.requirement.blockedBy=['  ', '等待\n  合成依赖确认', '其他依赖'];
 assert.deepEqual(progress(row).action,{label:'阻塞',text:'等待 合成依赖确认'});
 row.fields.workflow!.state='in_progress';
 assert.deepEqual(progress(row).action,{label:'下一步',text:'合成下一步'});
 row.fields.workflow!.state='done';
 assert.equal(progress(row).action,undefined);
});

test('the saved update time belongs to the verified row, independently of progress evidence',()=>{
 const row=fixture('in_progress');
 row.requirement.evidence=[merged,live];
 row.updatedAt='2026-11-26T08:01:00.000Z';
 const result=progress(row);
 assert.equal(result.updatedAt,row.updatedAt,'the verified post-save row can be newer than the full pool snapshot');
 assert.equal(result.latest?.at,liveAt);
 row.baselineConflict=true;
 assert.equal(progress(row).updatedAt,undefined);
 row.baselineConflict=false;
 row.updatedAt=undefined;
 assert.equal(progress(row).updatedAt,undefined);
 row.updatedAt='2026-11-26T08:01:00.000Z';
 row.sourceId=null;row.revision=0;
 assert.equal(progress(row).updatedAt,undefined);
 row.updatedAt=null;
 assert.equal(progress(row).updatedAt,undefined);
});

test('only a current saved step or a baseline-only engineering step appears in the row',()=>{
 const row=fixture('planned');
 row.requirement.roadmap={...requirements().requirements[0].roadmap!,nextStep:'合成工程下一步'};
 row.fields.workflow!.nextStep='  ';
 assert.equal(progress(row).action,undefined);
 row.fields.workflow!.nextStep='🧭'.repeat(81);
 assert.deepEqual(progress(row).action,{label:'下一步',text:'🧭'.repeat(80)+'…'});
 row.baselineConflict=true;
 assert.equal(progress(row).action,undefined);
 row.baselineConflict=false;
 row.revision=0;
 assert.equal(progress(row).action,undefined);
 row.sourceId=null;
 assert.deepEqual(progress(row).action,{label:'工程下一步',text:'合成工程下一步'});
 row.requirement.blockedBy=['合成依赖'];
 assert.deepEqual(progress(row).action,{label:'阻塞',text:'合成依赖'});
});
