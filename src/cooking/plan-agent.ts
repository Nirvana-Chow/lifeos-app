import type {TrustedAgentActor} from '../agent-authority/contracts.ts';
import type {AgentModules} from '../agent-api/config.ts';
import type {PersonalConfig} from '../personal-candidate/config.ts';
import {object,PlatformError} from '../platform/domain.ts';
import {readJSONBody} from '../platform/request-boundary.ts';
import {cookingPlansEnabled} from './plan-config.ts';
import {CookingPlanSourceRejected,type CookingPlanService} from './plan-service.ts';

export type CookingPlanAgentApproval=Readonly<{grantId:string;ownerId:string;spaceId:string}>;
const planPath='/v1/cooking-plans';
const idPath=/^\/v1\/cooking-plans\/([a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})$/;
const read={base:'getCalendar',descriptor:{id:'getCookingPlan',method:'GET',path:planPath+'/{id}',module:'cookingPlan',
  requiredScopes:['calendar:read'],description:'Independently verify one calendar cooking plan and its exact fixed recipe source.'}} as const;
const create={base:'createCalendar',descriptor:{id:'createCookingPlan',method:'POST',path:planPath,module:'cookingPlan',
  requiredScopes:['calendar:read','calendar:write'],description:'Create one confirmed calendar cooking plan from a fixed recipe source and original idempotency key.'}} as const;
export const cookingPlanDirectOperations=[read,create] as const;
export type CookingPlanDirectOperation=typeof cookingPlanDirectOperations[number];

/** The direct companion uses a separate exact approval and inherits no new scopes. */
export function readCookingPlanAgentApproval(env:Readonly<Record<string,string|undefined>>,config:PersonalConfig,modules:AgentModules):CookingPlanAgentApproval|null{
  const raw=env.LIFEOS_AGENT_COOKING_PLAN_APPROVAL;
  if(!raw||raw.length>2048||!cookingPlansEnabled(env.LIFEOS_PERSONAL_COOKING_PLANS)||
    config.calendarEnabled!==true||modules.personalRecords!==true||modules.businessDataPolicy!==true)return null;
  try{
    const approval=object(JSON.parse(raw),['version','grantId','ownerId','spaceId']);
    if(approval.version!=='cooking-plan-agent-v1'||typeof approval.grantId!=='string'||!/^[A-Za-z0-9_-]{6,128}$/.test(approval.grantId)||
      approval.ownerId!==config.ownerId||approval.spaceId!==config.spaceId)return null;
    return Object.freeze({grantId:approval.grantId,ownerId:config.ownerId,spaceId:config.spaceId});
  }catch{return null;}
}

export function cookingPlanDirectRoute(method:string,path:string){
  if(method==='POST'&&path===planPath)return {operation:create,id:null};
  const readId=method==='GET'?idPath.exec(path)?.[1]:undefined;
  return readId?{operation:read,id:readId}:null;
}

export function matchesCookingPlanApproval(approval:CookingPlanAgentApproval,actor:TrustedAgentActor){
  return actor.kind==='agent-grant'&&actor.businessDataPolicy==='all-personal-business-v1'&&!actor.oauthFence&&
    approval.grantId===actor.grantId&&approval.ownerId===actor.ownerId&&approval.spaceId===actor.spaceId;
}

function project(plan:Awaited<ReturnType<CookingPlanService['get']>>){
  const {entry,recipe,linkedRevision,intentId}=plan;
  return {id:entry.id,sourceId:entry.source.id,revision:entry.revision,linkedRevision,intentId,recipe,fields:entry.fields};
}

export async function runCookingPlanDirectRequest(request:Request,route:NonNullable<ReturnType<typeof cookingPlanDirectRoute>>,
  service:CookingPlanService,actor:TrustedAgentActor,guard:()=>Promise<void>){
  if(route.id)return {status:200,body:{plan:project(await service.get(actor.ownerId,route.id,guard))}};
  const input=object(await readJSONBody(request),['confirmed','intentId','recipeId','expectedSourceUrl','schedule']);
  if(input.confirmed!==true)throw new PlatformError(400,'CONFIRMATION_REQUIRED','需要明确确认菜谱与日程安排。');
  try{
    const result=await service.create(actor.ownerId,{...input,expectedOwnerId:actor.ownerId,expectedSpaceId:actor.spaceId},
      request.headers.get('idempotency-key')??'',guard,undefined,{grantId:actor.grantId});
    return {status:result.duplicate?200:201,body:{plan:project(result.plan),duplicate:result.duplicate}};
  }catch(error){
    if(!(error instanceof CookingPlanSourceRejected))throw error;
    const {ownerId:_,spaceId:__,...rejected}=error.rejected;
    return {status:error.status,body:{error:error.code,rejected}};
  }
}
