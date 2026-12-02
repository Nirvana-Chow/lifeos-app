import {createHash,randomUUID} from 'node:crypto';
import {validateCalendarSchedule,type CalendarSchedule} from '../calendar-candidate/domain.ts';
import {normalizeCalendarPersonalFields} from '../calendar-candidate/personal-domain.ts';
import {readPersonalCalendarEntry} from '../calendar-candidate/personal-record.ts';
import type {CalendarRecord} from '../calendar-candidate/personal-projection.ts';
import {personalEntryType,validatePersonalBody} from '../personal-candidate/service.ts';
import type {PlatformRepository,PublicEntry,StoredEntry,Transaction} from '../platform/contracts.ts';
import {object,PlatformError,validateId,validateIdempotencyKey} from '../platform/domain.ts';
import {getRecordableRecipe} from './catalog.ts';
import {cookingPlanRejectionStatus,type CookingPlanRejectionCode} from './plan-config.ts';
import {requireRecipeSelectionKey} from './recipe-selection-domain.ts';
import {parseCookingRecipeSource} from './recipe-source.ts';

export const cookingPlanMarker='personal-cooking-plan-v1';
type Binding=Readonly<{ownerId:string;spaceId:string}>;
type SourceRejection=Binding&Readonly<{
 state:'not-created';key:string;intentId:string;recipeId:string;expectedSourceUrl:string|null;schedule:CalendarSchedule|null;
}>;
export class CookingPlanSourceRejected extends PlatformError {
  readonly rejected:SourceRejection;
  constructor(code:CookingPlanRejectionCode,message:string,rejected:SourceRejection){
    super(cookingPlanRejectionStatus[code],code,message);
    this.rejected=rejected;
  }
}
type Guard=()=>Promise<void>;
type RecipePin=Readonly<{id:string;sourceUrl:string}>;
type Evidence=Readonly<{
  marker:typeof cookingPlanMarker;ownerId:string;spaceId:string;eventId:string;sourceId:string;linkedRevision:1;
  intentId:string;recipe:RecipePin;
}>;
export type CookingPlanEvidenceRead=Readonly<{current:StoredEntry;creation:StoredEntry;raw:unknown}>;
export type ReadCookingPlanEvidence=(ownerId:string,eventId:string)=>Promise<CookingPlanEvidenceRead|null>;
type Plan=Readonly<{entry:CalendarRecord;recipe:RecipePin;linkedRevision:1;intentId:string}>;
const forbidden=()=>new PlatformError(403,'COOKING_PLAN_SCOPE_CHANGED','需要确认当前本人空间。');
const missing=()=>new PlatformError(404,'COOKING_PLAN_NOT_FOUND','没有可访问的菜谱安排。');
const unavailable=()=>new PlatformError(503,'COOKING_PLAN_UNAVAILABLE','暂时无法完整核对菜谱安排。');

function planId(binding:Binding,intentId:string){
  const hex=createHash('sha256').update(JSON.stringify([cookingPlanMarker,binding.ownerId,binding.spaceId,intentId])).digest('hex');
  const variant=((parseInt(hex[16]!,16)&3)|8).toString(16);
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-5${hex.slice(13,16)}-${variant}${hex.slice(17,20)}-${hex.slice(20,32)}`;
}

function event(entry:StoredEntry|PublicEntry,binding:Binding,id:string){
  if(entry.id!==id||'ownerId'in entry&&entry.ownerId!==binding.ownerId||personalEntryType(entry,binding.spaceId)!=='calendar')throw missing();
  const current=readPersonalCalendarEntry(entry,binding.spaceId);
  if(current.fields.personal.calendarKind!=='event')throw missing();
  return current;
}

function project(evidence:unknown,original:CalendarRecord,binding:Binding):Plan {
  const valid=object(evidence,['marker','ownerId','spaceId','eventId','sourceId','linkedRevision','intentId','recipe']);
  const pin=object(valid.recipe,['id','sourceUrl']);
  const recipeId=requireRecipeSelectionKey(pin.id);
  const source=parseCookingRecipeSource(pin.sourceUrl);
  const intentId=validateId(valid.intentId);
  if(valid.marker!==cookingPlanMarker||valid.ownerId!==binding.ownerId||valid.spaceId!==binding.spaceId||
    valid.eventId!==original.id||valid.sourceId!==original.source.id||valid.linkedRevision!==1||original.revision!==1||
    original.id!==planId(binding,intentId)||!source||
    createHash('sha256').update(source.hashInput).digest('hex').slice(0,16)!==recipeId)throw missing();
  return {entry:original,recipe:{id:recipeId,sourceUrl:pin.sourceUrl as string},linkedRevision:1,intentId};
}

export class CookingPlanService {
  private readonly binding:Binding;
  private readonly repository:PlatformRepository;
  private readonly readEvidence:ReadCookingPlanEvidence;
  private readonly now:()=>string;
  private readonly readRecipe:typeof getRecordableRecipe;
  constructor(
    repository:PlatformRepository,
    binding:Binding,
    readEvidence:ReadCookingPlanEvidence,
    now=()=>new Date().toISOString(),readRecipe=getRecordableRecipe,
  ){
    this.binding={ownerId:binding.ownerId,spaceId:binding.spaceId};
    this.repository=repository;
    this.readEvidence=readEvidence;
    this.now=now;
    this.readRecipe=readRecipe;
  }

  private authorize(ownerId:string){
    if(ownerId!==this.binding.ownerId)throw forbidden();
    return this.binding;
  }

  recipeHref(pin:RecipePin){
    return this.readRecipe(pin.id)?.sourceUrl===pin.sourceUrl?'/personal/cooking/'+pin.id:pin.sourceUrl;
  }

  async get(ownerId:string,id:string,guard:Guard){
    const binding=this.authorize(ownerId);
    id=validateId(id);
    await guard();
    const read=await this.readEvidence(ownerId,id);
    if(!read)throw missing();
    let plan:Plan;
    try{
      const creation=event(read.creation,binding,id);
      const current=event(read.current,binding,id);
      if(current.source.id!==creation.source.id||current.createdAt!==creation.createdAt)throw missing();
      plan={...project(read.raw,creation,binding),entry:current};
    }catch{throw missing();}
    await guard();
    return plan;
  }

  async create(ownerId:string,input:unknown,key:string,guard:Guard,transactionGuard?:(tx:Transaction)=>Promise<void>,
    producer?:Readonly<{grantId:string}>){
    const binding=this.authorize(ownerId);
    validateIdempotencyKey(key);
    const raw=object(input,['confirmed','expectedOwnerId','expectedSpaceId','intentId','recipeId','expectedSourceUrl','schedule']);
    if(raw.confirmed!==true||raw.expectedOwnerId!==ownerId||raw.expectedSpaceId!==binding.spaceId)throw forbidden();
    const recipeId=requireRecipeSelectionKey(raw.recipeId),intentId=validateId(raw.intentId);
    let expectedSourceUrl:string|null=null;
    if(Object.hasOwn(raw,'expectedSourceUrl')){
      if(typeof raw.expectedSourceUrl!=='string'||!parseCookingRecipeSource(raw.expectedSourceUrl))
        throw new PlatformError(400,'INVALID_RECIPE_SOURCE','菜谱的固定来源无效。');
      expectedSourceUrl=raw.expectedSourceUrl;
    }
    const schedule=raw.schedule===null?null:validateCalendarSchedule(raw.schedule);
    const id=planId(binding,intentId);
    const fingerprint=JSON.stringify(raw.schedule,raw.schedule===null?undefined:Object.keys(raw.schedule as object).sort());
    const digest=createHash('sha256').update(JSON.stringify([cookingPlanMarker,ownerId,binding.spaceId,intentId,recipeId,
      ...(expectedSourceUrl===null?[]:[expectedSourceUrl]),fingerprint,
      ...(producer?['agent-api',producer.grantId]:[])])).digest('hex');
    await guard();
    return this.repository.transaction(ownerId,key,async tx=>{
      await guard();
      await transactionGuard?.(tx);
      const receipt=await tx.receipt();
      if(receipt){
        if(receipt.digest!==digest)throw new PlatformError(409,'COMMAND_CONFLICT','保存请求标识已用于不同内容。');
        const result=receipt.result;
        if(!('cookingPlan'in result))throw unavailable();
        const plan=project(result.cookingPlan,event(result.entry,binding,id),binding);
        if(plan.intentId!==intentId||plan.recipe.id!==recipeId||expectedSourceUrl!==null&&plan.recipe.sourceUrl!==expectedSourceUrl)
          throw unavailable();
        const current=await tx.get('inbox',id);
        if(!current||event(current,binding,id).source.id!==plan.entry.source.id)throw missing();
        await guard();
        return{plan,duplicate:true};
      }
      if(!tx.lockRecordIdentity)throw unavailable();
      await tx.lockRecordIdentity('inbox',id);
      if(await tx.get('inbox',id))throw new PlatformError(409,'COOKING_PLAN_EXISTS','这次安排已存在，请核对原请求。');
      const recipe=this.readRecipe(recipeId);
      if(expectedSourceUrl===null||!recipe||recipe.sourceUrl!==expectedSourceUrl){
        await guard();
        const rejected:SourceRejection={state:'not-created',...binding,key,intentId,recipeId,expectedSourceUrl,schedule};
        if(expectedSourceUrl===null)throw new CookingPlanSourceRejected('COOKING_PLAN_SOURCE_UNCONFIRMED','本次安排未保存，请重新打开菜谱确认来源。',rejected);
        if(!recipe)throw new CookingPlanSourceRejected('COOKING_PLAN_SOURCE_RETIRED','此菜谱已无法新建安排，本次安排未保存。',rejected);
        throw new CookingPlanSourceRejected('COOKING_PLAN_SOURCE_CHANGED','菜谱版本已变化，本次安排未保存。请重新打开菜谱核对。',rejected);
      }
      const now=this.now(),sourceId=randomUUID();
      const fields=normalizeCalendarPersonalFields({title:recipe.name,text:'',occurredOn:null,personal:{
        type:'calendar',schemaVersion:1,calendarKind:'event',links:{project:null,domain:null,people:[]},schedule,
      }});
      const create=validatePersonalBody('calendar',null,{confirmed:true,spaceId:binding.spaceId,fields},binding.spaceId);
      const entry:StoredEntry={
        id,ownerId,kind:'inbox',draft:{...fields,disposition:'reference'},
        source:{id:sourceId,system:'website',externalId:id,version:1,asOf:now,original:{
          marker:'personal-manual-v1',spaceId:binding.spaceId,type:'calendar',input:create,
        }},
        revision:1,createdAt:now,updatedAt:now,syncState:'draft',externalStatus:null,
      };
      const evidence:Evidence={marker:cookingPlanMarker,ownerId,spaceId:binding.spaceId,eventId:id,sourceId,linkedRevision:1,
        intentId,recipe:{id:recipeId,sourceUrl:recipe.sourceUrl}};
      const plan=project(evidence,event(entry,binding,id),binding);
      const {ownerId:_,...publicEntry}=entry;
      const result={entry:publicEntry,duplicate:false,cookingPlan:evidence};
      await guard();
      await tx.write(entry,evidence,true);
      await tx.saveReceipt({digest,result});
      await guard();
      return{plan,duplicate:false};
    });
  }
}
