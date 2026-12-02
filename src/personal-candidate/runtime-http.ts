import {handleAssistantPreview} from './assistant-preview-http.ts';
import type {OpenAIAssistantRuntime} from './openai-assistant.ts';
import type {CaptureExtractor} from '../platform/capture.ts';
import {handleFileIndexRequest} from '../personal-file-index/http.ts';
import {readRecentMemoRow,recentMemosLimit,recentMemosPath,type RecentMemosReader} from '../personal-journal/recent-memos.ts';
import {PersonalFinanceService} from '../personal-finance/service.ts';
import type {FileHandoffRuntime} from '../file-handoff/runtime.ts';
import {handleFileHandoffRequest} from '../file-handoff/http.ts';
import {handlePersonalFinance} from '../personal-finance/http.ts';
import {PersonalCalendarService} from '../calendar-candidate/personal-service.ts';
import {handlePersonalCalendar} from '../calendar-candidate/personal-http.ts';
import {applePreviewPath,handleAppleCalendarPreview,type AppleCalendarPreviewReader} from '../calendar-candidate/apple-preview-http.ts';
import {handleRequirementsRequest} from '../requirements-candidate/http.ts';
import {handleRequirementSupportRequest} from '../requirement-support-candidate/http.ts';
import {handleStorageReviewRequest} from '../storage-review/http.ts';
import {handleRecipeSelections} from '../cooking/recipe-selection-http.ts';
import {RecipeSelectionService} from '../cooking/recipe-selection-service.ts';
import {StorageReviewService} from '../storage-review/service.ts';
import {readReleaseArtifact,type ReleaseArtifact} from '../release-notes-candidate/runtime.ts';
import type {AuthorityService} from '../agent-authority/service.ts';
import type {ClassificationService} from './classification-service.ts';
import {handleOwnerClassificationRequest} from './classification-http.ts';
import {createHash,createHmac} from 'node:crypto';
import type {PlatformRepository,Principal,SessionReader} from '../platform/contracts.ts';
import {PlatformError} from '../platform/domain.ts';
import {assertLocalRequest} from '../platform/request-boundary.ts';
import {readWritePermit,type WritePermitBinding} from '../deployment-candidate/write-permit.ts';
import type {PersonalConfig} from './config.ts';
import {PersonalService} from './service.ts';
import {handlePersonalRequest} from './http.ts';
import {readTaskWorkspaceSnapshot,taskWorkspaceSnapshotPath,type TaskWorkspaceReader} from './task-workspace-read.ts';
export const personalPermitPath='/run/lifeos-platform/write-gate/permit.json';
/** No password, URL credentials, API secret or owner content participates in this digest. */
export function personalPermitBinding(config:PersonalConfig,sourceSha:string):WritePermitBinding{
 const configDigest=createHash('sha256').update(JSON.stringify({ownerId:config.ownerId,ownerEmail:config.ownerEmail,spaceId:config.spaceId,databaseName:config.databaseName,baseURL:config.baseURL,allowedTypes:config.allowedTypes,...(config.transport?{transport:config.transport}:{}),...(config.readonlyLoginApproved?{readonlyLoginApproved:true}:{}),...(config.calendarEnabled?{calendarEnabled:true}:{}),...(config.mediaEnabled?{mediaEnabled:true}:{}),...(config.articleEnabled?{articleEnabled:true}:{}),...(config.learningEnabled?{learningEnabled:true}:{}),...(config.cookingEnabled?{cookingEnabled:true}:{}),...(config.recipeSelectionEnabled?{recipeSelectionEnabled:true}:{}),...(config.careerEnabled?{careerEnabled:true}:{}),...(config.portfolioEnabled?{portfolioEnabled:true}:{}),...(config.healthEnabled?{healthEnabled:true}:{}),...(config.peopleEnabled?{peopleEnabled:true}:{}),...(config.financeEnabled?{financeEnabled:true}:{}),...(config.requirementsEnabled?{requirementsEnabled:true}:{}),...(config.requirementSupportEnabled?{requirementSupportEnabled:true}:{}),...(config.businessWriteMode?{businessWriteMode:config.businessWriteMode}:{})})).digest('hex');
 return{sourceSha,spaceId:config.spaceId,configDigest};
}
export function requirePersonalWritePermit(config:PersonalConfig,sourceSha:string):void{
 if(!readWritePermit(personalPermitPath,personalPermitBinding(config,sourceSha)))throw new PlatformError(503,'PERSONAL_WRITES_LOCKED','本人空间写入许可尚未激活或已失效，请保留原保存请求。');
}
/** Only the approved personal app uses this capability. Import/maintenance tools
 * retain their separate short-lived permit and do not inherit owner CRUD access. */
export function requirePersonalBusinessWrite(config:PersonalConfig,sourceSha:string):void{
 if(config.businessWriteMode==='owner-managed')return;
 if(config.businessWriteMode==='disabled')throw new PlatformError(503,'PERSONAL_WRITES_LOCKED','本人空间业务写入已关闭，请保留原保存请求。');
 requirePersonalWritePermit(config,sourceSha);
}
const privateReadHeaders={'Cache-Control':'private, no-store','Vary':'Cookie','X-Content-Type-Options':'nosniff'};
const respond=(value:unknown,status=200,extra:Record<string,string>={})=>Response.json(value,{status,headers:{...privateReadHeaders,...extra}});
type OwnerDataPrincipal=Principal&{sessionRef?:string};
type TaskSnapshotValidation={key:string;readSession(headers:Headers):Promise<OwnerDataPrincipal|null>};
export function createPersonalPlatformHandler(options:{repository:PlatformRepository & Partial<TaskWorkspaceReader & RecentMemosReader>;sessions:SessionReader;taskSnapshotValidation?:TaskSnapshotValidation;config:PersonalConfig;storageVerified:boolean;assistantCapture?:CaptureExtractor;openAIAssistant?:OpenAIAssistantRuntime;fileIndexManifest?:string;appleCalendarPreview?:AppleCalendarPreviewReader;classification?:{authority:AuthorityService;service:ClassificationService};fileHandoff?:{runtime:FileHandoffRuntime;authority:AuthorityService};releaseArtifact?:()=>ReleaseArtifact|null;assertWritable:()=>Promise<void>}):(request:Request)=>Promise<Response>{
 const artifact=options.releaseArtifact??readReleaseArtifact;
 const serviceConfig=options.storageVerified?options.config:{...options.config,mediaEnabled:undefined,articleEnabled:undefined,careerEnabled:undefined,portfolioEnabled:undefined,cookingEnabled:undefined,recipeSelectionEnabled:undefined};
 const service=new PersonalService(options.repository,serviceConfig,{currentSourceSha:()=>artifact()?.sourceSha??null});
 const storageReview=options.storageVerified?new StorageReviewService(options.repository,options.config):undefined;
 const recipeSelections=options.storageVerified&&options.config.cookingEnabled&&options.config.recipeSelectionEnabled?new RecipeSelectionService(options.repository,options.config):undefined;
 const readWorkspaceAccess=async()=>{
  let writable=false;try{await options.assertWritable();writable=true;}catch{/* Report the capability as closed. */}
  return {scope:'personal-manual-candidate',ownerId:options.config.ownerId,spaceId:options.config.spaceId,
   storageVerified:options.storageVerified,allowedTypes:options.config.allowedTypes,writable};
 };
 return async request=>{
  try{
   const url=new URL(request.url);assertLocalRequest(request,options.config.baseURL);
   const taskValidation=request.method==='GET'&&url.pathname===taskWorkspaceSnapshotPath&&url.searchParams.get('include')==='access'
    ?options.taskSnapshotValidation:undefined;
   const readOwner=async():Promise<OwnerDataPrincipal>=>{
    if(request.signal.aborted)throw new PlatformError(499,'REQUEST_CANCELLED','已取消，尚未确认保存。');
    let principal:OwnerDataPrincipal|null;
    try{principal=taskValidation?await taskValidation.readSession(request.headers):await options.sessions.read(request.headers);}
    catch{throw new PlatformError(503,'AUTH_UNAVAILABLE','身份服务暂不可用。');}
    if(!principal)throw new PlatformError(401,'LOGIN_REQUIRED','请先登录。');
    if(principal.userId!==options.config.ownerId||principal.email.toLowerCase()!==options.config.ownerEmail)throw new PlatformError(403,'ACCOUNT_NOT_ALLOWED','此账号没有访问本人空间的权限。');
    return principal;
   };
   const assertOwner=async()=>{await readOwner();};
   if(url.pathname==='/api/platform/personal/availability'){
    if(request.method!=='GET'||url.search)return respond({error:{code:'METHOD_NOT_ALLOWED',message:'此状态仅可读取。'}},405);
    let writable=false;try{await options.assertWritable();writable=true;}catch{}
    return respond({configured:true,writable,loginAllowed:options.config.readonlyLoginApproved===true||writable,https:new URL(options.config.baseURL).protocol==='https:',transport:options.config.transport??'https',origin:options.config.baseURL,userAccepted:false});
   }
   const owner=await readOwner();
   const fileIndexResponse=await handleFileIndexRequest(request,{service,storageVerified:options.storageVerified,manifest:options.fileIndexManifest,assertOwner});
   if(fileIndexResponse)return fileIndexResponse;
   if(url.pathname==='/api/platform/personal/file-handoffs'||url.pathname.startsWith('/api/platform/personal/file-handoffs/')){
    if(!options.fileHandoff)return respond({error:{code:'NOT_FOUND',message:'文件交接尚未开放。'}},404);
    if(request.headers.has('authorization'))throw new PlatformError(403,'OWNER_ONLY','文件网页入口仅限本人会话。');
    const actor=await options.fileHandoff.authority.resolveOwnerActor(request.headers);if(!actor)throw new PlatformError(403,'OWNER_ONLY','需要当前本人 MFA 会话。');
    return(await handleFileHandoffRequest(request,{mount:'/api/platform/personal/file-handoffs',session:options.fileHandoff.runtime.forOwner(actor),current:async(write)=>{
     await assertOwner();await options.fileHandoff!.authority.assertCurrentAuthority(actor,write?'acknowledgeFileHandoff':url.pathname.endsWith('/content')?'downloadFileHandoff':'getFileHandoff');
     if(write){if(request.headers.get('origin')!==options.config.baseURL)throw new PlatformError(403,'ORIGIN_DENIED','文件确认需要相同来源。');await options.assertWritable();}
    }}))!;
   }
   if(url.pathname==='/api/platform/personal/status'||url.pathname==='/api/platform/status'){
    if(request.method!=='GET'||url.search)return respond({error:{code:'METHOD_NOT_ALLOWED',message:'此状态仅可读取。'}},405);
    return respond({...await readWorkspaceAccess(),requirementsEnabled:options.config.requirementsEnabled===true,calendarEnabled:options.config.calendarEnabled===true,articleEnabled:options.storageVerified&&options.config.articleEnabled===true,mediaEnabled:options.storageVerified&&options.config.mediaEnabled===true,careerEnabled:options.storageVerified&&options.config.careerEnabled===true,portfolioEnabled:options.storageVerified&&options.config.portfolioEnabled===true,cookingEnabled:options.storageVerified&&options.config.cookingEnabled===true,recipeSelectionEnabled:!!recipeSelections,healthEnabled:options.config.healthEnabled===true,peopleEnabled:options.config.peopleEnabled===true,financeEnabled:options.config.financeEnabled===true,requirementSupportEnabled:options.config.requirementSupportEnabled===true,personalAccountReady:true,personalDataAuthorized:true,storageReviewEnabled:options.storageVerified,fileHandoffEnabled:!!options.fileHandoff,aiEnabled:false,userAccepted:false});
   }
   // Personal mode has a narrow independent API. Legacy fixture/AI/import/finance routes stay closed.
   if(!url.pathname.startsWith('/api/platform/personal/'))throw new PlatformError(404,'PERSONAL_ROUTE_ONLY','本人模式仅开放手工待办与日记入口。');
   const savedRecipes=await handleRecipeSelections(request,url,{ownerId:options.config.ownerId,spaceId:options.config.spaceId,baseURL:options.config.baseURL,
    service:recipeSelections,assertOwner,assertWritable:options.assertWritable});
   if(savedRecipes)return savedRecipes;
   const assistantResponse=await handleAssistantPreview(request,url,{config:options.config,storageVerified:options.storageVerified,assertOwner,extractor:options.assistantCapture,openAI:options.openAIAssistant});
   if(assistantResponse)return assistantResponse;
   if(url.pathname===recentMemosPath){
    const origin=request.headers.get('origin'),site=request.headers.get('sec-fetch-site');
    if(request.headers.has('authorization')||origin!==null&&origin!==new URL(options.config.baseURL).origin||site==='cross-site'||site==='same-site')
     throw new PlatformError(403,'OWNER_ONLY','最近思考仅限同源本人会话。');
    if(request.method!=='GET')return respond({error:{code:'METHOD_NOT_ALLOWED',message:'最近思考仅可读取。'}},405,{Allow:'GET'});
    if(url.search||request.body!==null)throw new PlatformError(400,'INVALID_QUERY','最近思考不接受查询参数。');
    const {ownerId,spaceId,allowedTypes}=options.config;
    if(!allowedTypes.includes('journal'))throw new PlatformError(403,'PERSONAL_TYPE_DENIED','此本人记录类别未开放。');
    if(!options.storageVerified||!options.repository.readRecentMemos)throw new PlatformError(503,'RECENT_MEMOS_UNAVAILABLE','暂时无法读取最近思考。');
    const result=await options.repository.readRecentMemos(ownerId,spaceId,allowedTypes.includes('topic'));
    if(result.rows.length>recentMemosLimit)throw new PlatformError(503,'RECENT_MEMOS_UNAVAILABLE','最近思考超出显示上限。');
    const rows=result.rows.map(readRecentMemoRow);
    await assertOwner();
    return respond({scope:'recent-memos-v1',ownerId,spaceId,rows,classificationPending:result.classificationPending});
   }
   if(url.pathname===taskWorkspaceSnapshotPath){
    if(request.headers.has('authorization'))throw new PlatformError(403,'OWNER_ONLY','待办工作区仅限本人会话。');
    const origin=request.headers.get('origin'),site=request.headers.get('sec-fetch-site');
    if(origin!==null&&origin!==new URL(options.config.baseURL).origin||site==='cross-site'||site==='same-site')
     throw new PlatformError(403,'ORIGIN_DENIED','待办工作区需要相同来源。');
    if(request.method!=='GET')return respond({error:{code:'METHOD_NOT_ALLOWED',message:'待办工作区仅可读取。'}},405,{Allow:'GET'});
    const includeAccess=url.searchParams.get('include')==='access';
    const value=await readTaskWorkspaceSnapshot(request,options.config,options.storageVerified,options.repository,includeAccess);
    if(!includeAccess){await assertOwner();return respond(value);}
    const access=await readWorkspaceAccess();
    const current=await readOwner();
    const key=taskValidation?.key;
    if(!key||!current.sessionRef||owner.sessionRef!==current.sessionRef)return respond({...value,access});
    const {observedAt,...snapshot}=value;
    // The observation timestamp changes on every read. Visible records and access all participate.
    const digest=createHmac('sha256',key).update(JSON.stringify(['lifeos-task-snapshot-v1',current.sessionRef,snapshot,access])).digest('base64url');
    const ETag=`W/"lifeos-task-v1-${digest}"`;
    if(request.headers.get('if-none-match')===ETag)return new Response(null,{status:304,
     headers:{...privateReadHeaders,ETag,'X-LifeOS-Snapshot-Observed-At':observedAt}});
    return respond({...value,access},200,{ETag});
   }
   if(url.pathname==='/api/platform/personal/todo-classifications'||url.pathname.startsWith('/api/platform/personal/todo-classifications/')){
    if(!options.classification)return respond({error:{code:'NOT_FOUND',message:'分类尚未开放。'}},404);
    if(request.headers.has('authorization'))throw new PlatformError(403,'OWNER_ONLY','仅限本人会话。');
    const actor=await options.classification.authority.resolveOwnerActor(request.headers);
    if(!actor)throw new PlatformError(403,'OWNER_ONLY','需要当前本人 MFA 会话。');
    return (await handleOwnerClassificationRequest(request,actor,options.classification.service,{baseURL:options.config.baseURL,assertOwner,assertWritable:options.assertWritable}))!;
   }
   if(url.pathname==='/api/platform/personal/calendar'||url.pathname.startsWith('/api/platform/personal/calendar/')){
    if(request.headers.has('authorization'))throw new PlatformError(403,'OWNER_ONLY','日程网页入口仅限当前本人 MFA 会话。');
    if(url.pathname===applePreviewPath){
     const origin=request.headers.get('origin'),site=request.headers.get('sec-fetch-site');
     if(origin!==null&&origin!==new URL(options.config.baseURL).origin||site==='cross-site'||site==='same-site')throw new PlatformError(403,'ORIGIN_DENIED','Apple 日历预演需要相同来源。');
     return await handleAppleCalendarPreview(request,{ownerId:options.config.ownerId,spaceId:options.config.spaceId},assertOwner,options.config.calendarEnabled&&options.storageVerified?options.appleCalendarPreview:undefined);
    }
    let writable=false;try{await options.assertWritable();writable=true;}catch{}
    const calendar=options.config.calendarEnabled&&options.storageVerified?new PersonalCalendarService(service,{ownerId:options.config.ownerId,spaceId:options.config.spaceId,enabled:true,writable}):undefined;
    const response=await handlePersonalCalendar(request,{ownerId:options.config.ownerId,baseURL:options.config.baseURL,service:calendar,guard:async()=>{if(request.signal.aborted)throw new PlatformError(409,'REQUEST_CANCELLED','请求已取消，保存结果未确认。');await assertOwner();await options.assertWritable();}});
    await assertOwner();return response!;
   }
   if(url.pathname==='/api/platform/personal/finance'||url.pathname.startsWith('/api/platform/personal/finance/')){let writable=false;try{await options.assertWritable();writable=true;}catch{}const finance=options.config.financeEnabled&&options.storageVerified?new PersonalFinanceService(options.repository,{ownerId:options.config.ownerId,spaceId:options.config.spaceId,enabled:true,writable}):undefined;return (await handlePersonalFinance(request,{ownerId:options.config.ownerId,baseURL:options.config.baseURL,service:finance,assertOwner,guard:options.assertWritable}))!;}
   const supportResponse=await handleRequirementSupportRequest(request,options.config.ownerId,service.requirementSupport,{assertOwner,assertWritable:options.assertWritable},artifact);
   if(supportResponse)return supportResponse;
   const storageReviewResponse=await handleStorageReviewRequest(request,{ownerId:options.config.ownerId,baseURL:options.config.baseURL,service:storageReview,assertOwner,assertWritable:options.assertWritable});
   if(storageReviewResponse)return storageReviewResponse;
   const requirementResponse=await handleRequirementsRequest(request,options.config.ownerId,service.requirements,{assertOwner,assertWritable:options.assertWritable,storageVerified:options.storageVerified});
   if(requirementResponse)return requirementResponse;
   if(/^\/api\/platform\/personal\/(media|career|portfolio|cooking|article)(?:\/|$)/.test(url.pathname)&&!options.storageVerified)throw new PlatformError(503,'PERSONAL_STORAGE_UNAVAILABLE','本人记录存储尚未核验。');
   const response=await handlePersonalRequest(request,options.config.ownerId,options.config.baseURL,service,{assertOwner,assertWritable:options.assertWritable});
   return response??respond({error:{code:'NOT_FOUND',message:'此本人空间接口未开放。'}},404);
  }catch(error){return error instanceof PlatformError?respond({error:{code:error.code,message:error.message}},error.status):respond({error:{code:'PERSONAL_UNAVAILABLE',message:'本人空间暂不可用，保存结果未确认。'}},503);}
 };
}
