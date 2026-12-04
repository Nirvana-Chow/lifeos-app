import {validateCalendarSchedule,type CalendarSchedule} from '../calendar-candidate/domain.ts';
import {readPersonalCalendarStatus,type CalendarBinding} from '../calendar-candidate/personal-client.ts';
import {validateCalendarRecord} from '../calendar-candidate/personal-record.ts';
import type {CalendarRecord} from '../calendar-candidate/personal-projection.ts';
import {object,validateId,validateIdempotencyKey} from '../platform/domain.ts';
import {cookingPlansPath,cookingPlanRejectionStatus,type CookingPlanRejectionCode} from './plan-config.ts';
import {recipeSelectionKeyPattern} from './recipe-selection-domain.ts';
import {parseCookingRecipeSource} from './recipe-source.ts';

type CommandBody=Readonly<{
  confirmed:true;expectedOwnerId:string;expectedSpaceId:string;intentId:string;recipeId:string;expectedSourceUrl?:string;schedule:CalendarSchedule|null;
}>;
export type CookingPlanCommand=Readonly<{key:string;body:CommandBody}>;
export class CookingPlanNotCreated extends Error {
  readonly code:CookingPlanRejectionCode;
  constructor(code:CookingPlanRejectionCode,message:string){super(message);this.code=code;}
}
type Store=Pick<Storage,'getItem'|'setItem'|'removeItem'>;
const storageKey=(binding:CalendarBinding)=>'lifeos:cooking-plan:v1:'+JSON.stringify([binding.ownerId,binding.spaceId]);
const same=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
type Plan=Readonly<{entry:CalendarRecord;recipe:{id:string;sourceUrl:string};linkedRevision:1;intentId:string}>;

function checkedRecipe(value:unknown){
  if(typeof value!=='string'||!recipeSelectionKeyPattern.test(value))throw Error('菜谱标识无效。');
  return value;
}

function checkedSchedule(value:unknown){
  return value===null?null:validateCalendarSchedule(value);
}

function checkedSource(value:unknown){
  if(typeof value!=='string'||!parseCookingRecipeSource(value))throw Error('需要明确的固定菜谱来源。');
  return value;
}

export function freezeCookingPlan(binding:CalendarBinding,recipeId:string,sourceUrl:string,schedule:CalendarSchedule|null):CookingPlanCommand{
  return {key:crypto.randomUUID(),body:{confirmed:true,expectedOwnerId:binding.ownerId,expectedSpaceId:binding.spaceId,
    intentId:crypto.randomUUID(),recipeId:checkedRecipe(recipeId),expectedSourceUrl:checkedSource(sourceUrl),schedule:checkedSchedule(schedule)}};
}

export function readPendingCookingPlan(store:Store,binding:CalendarBinding):CookingPlanCommand|null{
  const value=store.getItem(storageKey(binding));
  if(value===null)return null;
  try{
    const command=object(JSON.parse(value),['key','body']);
    const body=object(command.body,['confirmed','expectedOwnerId','expectedSpaceId','intentId','recipeId','expectedSourceUrl','schedule']);
    if(body.confirmed!==true||body.expectedOwnerId!==binding.ownerId||body.expectedSpaceId!==binding.spaceId)throw Error();
    return {key:validateIdempotencyKey(command.key),body:{confirmed:true,expectedOwnerId:binding.ownerId,
      expectedSpaceId:binding.spaceId,intentId:validateId(body.intentId),recipeId:checkedRecipe(body.recipeId),
      ...(Object.hasOwn(body,'expectedSourceUrl')?{expectedSourceUrl:checkedSource(body.expectedSourceUrl)}:{}),
      schedule:checkedSchedule(body.schedule)}};
  }catch{throw Error('无法核对浏览器中保留的原请求，暂不能新建安排。');}
}

async function confirmedRejection(response:Response,command:CookingPlanCommand){
  if(response.status!==404&&response.status!==409)return null;
  try{
    const raw=object(await response.json(),['error','rejected']);
    const error=object(raw.error,['code','message']);
    const rejected=object(raw.rejected,['state','key','ownerId','spaceId','intentId','recipeId','expectedSourceUrl','schedule']);
    if(typeof error.code!=='string'||!Object.hasOwn(cookingPlanRejectionStatus,error.code)||
      cookingPlanRejectionStatus[error.code as CookingPlanRejectionCode]!==response.status||
      typeof error.message!=='string'||error.message.length<1||error.message.length>240)return null;
    const body=command.body;
    return rejected.state==='not-created'&&rejected.key===command.key&&rejected.ownerId===body.expectedOwnerId&&
      rejected.spaceId===body.expectedSpaceId&&rejected.intentId===body.intentId&&rejected.recipeId===body.recipeId&&
      rejected.expectedSourceUrl===(body.expectedSourceUrl??null)&&same(rejected.schedule,body.schedule)?
      {code:error.code as CookingPlanRejectionCode,message:error.message}:null;
  }catch{return null;}
}

export function keepCookingPlan(store:Store,binding:CalendarBinding,command:CookingPlanCommand){
  const pending=readPendingCookingPlan(store,binding);
  if(pending&&!same(pending,command))throw Error('还有一条安排待确认，请先重试原请求。');
  if(!pending){
    store.setItem(storageKey(binding),JSON.stringify(command));
    if(!same(readPendingCookingPlan(store,binding),command))throw Error('浏览器无法可靠保留原请求，尚未发送。');
  }
}

function readPlan(input:unknown,binding:CalendarBinding):Plan{
  const raw=object(input,['entry','recipe','linkedRevision','intentId']);
  const recipe=object(raw.recipe,['id','sourceUrl']);
  if(raw.linkedRevision!==1||typeof recipe.sourceUrl!=='string'||!parseCookingRecipeSource(recipe.sourceUrl))
    throw Error('菜谱来源未通过核对。');
  const entry=validateCalendarRecord(raw.entry,binding.spaceId);
  if(entry.fields.personal.calendarKind!=='event')throw Error('需要可核对的日程安排。');
  return {entry,recipe:{id:checkedRecipe(recipe.id),sourceUrl:recipe.sourceUrl},linkedRevision:1,intentId:validateId(raw.intentId)};
}

async function verifiedScope(fetcher:typeof fetch,binding:CalendarBinding,write=false){
  const status=await readPersonalCalendarStatus(fetcher);
  if(!status.configured||status.ownerId!==binding.ownerId||status.spaceId!==binding.spaceId||write&&!status.writable)
    throw Error('当前私人空间或写入权限已变化，请保留原请求。');
}

export async function readCookingPlan(fetcher:typeof fetch,binding:CalendarBinding,id:string){
  const response=await fetcher(cookingPlansPath+'/'+validateId(id),{credentials:'same-origin',cache:'no-store',redirect:'error'});
  if(!response.ok)throw Error('菜谱安排暂不可用。');
  const raw=object(await response.json(),['plan','recipeHref']),plan=readPlan(raw.plan,binding);
  if(plan.entry.id!==id||raw.recipeHref!==plan.recipe.sourceUrl&&raw.recipeHref!=='/personal/cooking/'+plan.recipe.id)
    throw Error('日程和原菜谱来源不匹配。');
  await verifiedScope(fetcher,binding);
  return {plan,recipeHref:raw.recipeHref as string};
}

export async function submitCookingPlan(fetcher:typeof fetch,store:Store,binding:CalendarBinding,command:CookingPlanCommand,signal:AbortSignal){
  if(!same(readPendingCookingPlan(store,binding),command))throw Error('请核对浏览器保存的原请求。');
  await verifiedScope(fetcher,binding,true);
  const response=await fetcher(cookingPlansPath,{method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',
    headers:{'content-type':'application/json','idempotency-key':command.key},body:JSON.stringify(command.body)})
    .catch(()=>{throw Error('网络连接中断，请重试原请求。');});
  if(!response.ok){
    const rejection=await confirmedRejection(response,command);
    if(!rejection)throw Error('保存结果尚未确认，原请求已保留。');
    await verifiedScope(fetcher,binding);
    signal.throwIfAborted();
    if(!same(readPendingCookingPlan(store,binding),command))throw Error('请核对浏览器保存的原请求。');
    store.removeItem(storageKey(binding));
    if(readPendingCookingPlan(store,binding)!==null)throw Error('暂时无法解除原请求，请重试。');
    throw new CookingPlanNotCreated(rejection.code,rejection.message);
  }
  const raw=object(await response.json(),['plan','duplicate']),receipt=readPlan(raw.plan,binding);
  const fields=receipt.entry.fields.personal;
  if(typeof raw.duplicate!=='boolean'||receipt.entry.revision!==1||receipt.intentId!==command.body.intentId||receipt.recipe.id!==command.body.recipeId||
    command.body.expectedSourceUrl!==undefined&&receipt.recipe.sourceUrl!==command.body.expectedSourceUrl||
    fields.calendarKind!=='event'||!same(fields.schedule,command.body.schedule))throw Error('保存回执未通过核对。');
  const {plan}=await readCookingPlan(fetcher,binding,receipt.entry.id);
  if(plan.entry.source.id!==receipt.entry.source.id||plan.entry.revision<receipt.entry.revision||plan.intentId!==receipt.intentId||
    !same(plan.recipe,receipt.recipe)||plan.entry.revision===receipt.entry.revision&&!same(plan.entry.fields,receipt.entry.fields))
    throw Error('尚未独立核对到同一条菜谱安排。');
  signal.throwIfAborted();
  if(same(readPendingCookingPlan(store,binding),command))store.removeItem(storageKey(binding));
  return plan.entry;
}
