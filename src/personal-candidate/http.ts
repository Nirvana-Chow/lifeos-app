import {PlatformError,validateId} from '../platform/domain.ts';
import {assertLocalRequest,readJSONBody} from '../platform/request-boundary.ts';
import {journalListQuery,projectJournalListSnapshot} from '../personal-journal/history.ts';
import {personalEntryType} from './service.ts';
import type {PersonalService,PersonalGuard} from './service.ts';
import type {PersonalType} from './config.ts';
export type PersonalHTTPGuards={assertOwner:PersonalGuard;assertWritable:PersonalGuard};
const respond=(value:unknown,status=200,extra:Record<string,string>={})=>Response.json(value,{status,headers:{'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Vary':'Cookie',...extra}});
/** Mount only after the platform origin/session/owner boundary. Guards must
 * re-read that same request identity and deployment permit, never client claims. */
export async function handlePersonalRequest(request:Request,owner:string,baseURL:string,service:PersonalService,guards:PersonalHTTPGuards):Promise<Response|null>{
 const url=new URL(request.url),match=/^\/api\/platform\/personal\/(todo|journal|project|domain|topic|person|health|media|career|portfolio|cooking|article|overview|search|export)(?:\/([^/]+))?(?:\/(history))?\/?$/.exec(url.pathname);
 if(!match)return null;
 if(baseURL!==service.config.baseURL)throw new PlatformError(403,'ORIGIN_DENIED','本人空间来源无效。');
 assertLocalRequest(request,baseURL);
 const guard=async(write=false)=>{if(request.signal.aborted)throw new PlatformError(409,'REQUEST_CANCELLED','请求已取消，未确认保存。');await guards.assertOwner();if(write)await guards.assertWritable();if(request.signal.aborted)throw new PlatformError(409,'REQUEST_CANCELLED','请求已取消，未确认保存。');};
 await guard();const type=match[1];
 const extraGate=type==='article'?service.config.articleEnabled:type==='media'?service.config.mediaEnabled:type==='career'?service.config.careerEnabled:type==='portfolio'?service.config.portfolioEnabled:type==='cooking'?service.config.cookingEnabled:undefined;
 if(['media','career','portfolio','cooking','article'].includes(type)&&extraGate!==true)throw new PlatformError(404,'PERSONAL_MODULE_UNAVAILABLE','此本人记录模块尚未开放。');
 if(match[2]==='snapshot'&&!['overview','search','export'].includes(type)){
  const journalList=type==='journal'&&url.search===journalListQuery;
  if(request.method!=='GET'||url.search&&!journalList||match[3])throw new PlatformError(400,'INVALID_QUERY','完整快照仅可读取。');
  const {spaceId}=service.config;
  const items=(await service.currentSnapshot(owner)).filter(entry=>personalEntryType(entry,spaceId)===type);
  if(journalList){
   const list=projectJournalListSnapshot(items,{ownerId:owner,spaceId},new Date().toISOString());
   await guard();
   return respond(list);
  }
  await guard();
  return respond({scope:'full-current-snapshot',items,total:items.length,truncated:false,observedAt:new Date().toISOString()});
 }
 const id=match[2]?validateId(match[2]):null,history=match[3]==='history';
 if(type==='overview'||type==='search'){if(id||history)throw new PlatformError(404,'NOT_FOUND','无此查询。');if(request.method!=='GET')return respond({error:{code:'METHOD_NOT_ALLOWED',message:'查询仅可读取。'}},405,{Allow:'GET'});const key=type==='overview'?'today':'q',params=url.searchParams,keys=[...params.keys()];
  const allowed=type==='overview'?['today']:['q','from','to','monthDay','searchPage'];
  if(!params.has(key)||new Set(keys).size!==keys.length||keys.some(k=>!allowed.includes(k)))throw new PlatformError(400,'INVALID_QUERY','查询参数无效。');
  const value=type==='overview'?await service.overview(owner,params.get(key)!):await service.search(owner,params.get(key)!,
   {from:params.get('from')??undefined,to:params.get('to')??undefined,monthDay:params.get('monthDay')??undefined},params.get('searchPage')??undefined);
  await guard();return respond(value);
 }
 const allowed=type==='export'||history?['GET']:id?['GET','PATCH']:['GET','POST'];
 if(!allowed.includes(request.method))return respond({error:{code:'METHOD_NOT_ALLOWED',message:'此本人空间操作不支持该方法。'}},405,{Allow:allowed.join(', ')});
 if(type==='topic'&&id&&history&&url.searchParams.has('revision')){
  const params=url.searchParams,revision=params.get('revision')!,sourceId=params.get('sourceId');
  if([...params.keys()].length!==2||sourceId===null||!/^[1-9]\d{0,9}$/.test(revision))
   throw new PlatformError(400,'INVALID_QUERY','标签版本查询参数无效。');
  const entry=await service.topicRevision(owner,id,sourceId,Number(revision));
  await guard();
  return respond({scope:'topic-record-revision-v1',entry});
 }
 if(type==='project'&&id&&history&&request.method==='GET'&&url.searchParams.get('view')==='review-evidence'){
  if([...url.searchParams.keys()].length!==1||request.body!==null)throw new PlatformError(400,'INVALID_QUERY','查询参数无效。');
  const current=await service.get(owner,'project',id);
  const versions=await service.history(owner,'project',id);
  const revisions=versions.items.filter(item=>item.id===id&&item.source.id===current.source.id&&item.revision<=current.revision)
   .map(item=>item.revision);
  const complete=!versions.truncated&&revisions.length===current.revision&&revisions.every((revision,index)=>revision===current.revision-index);
  await guard();
  return respond({scope:'project-review-evidence',projectId:id,sourceId:current.source.id,revision:current.revision,
    historyCoverage:complete?'complete':'partial',originalDecision:null});
 }
 const queries=[...url.searchParams.keys()];if(queries.some(key=>key!=='limit')||url.searchParams.getAll('limit').length>1)throw new PlatformError(400,'INVALID_QUERY','读取参数无效。');const text=url.searchParams.get('limit'),limit=text===null?50:/^[1-9]\d{0,2}$/.test(text)?Number(text):NaN;
 if(type==='export'){if(id||history)throw new PlatformError(404,'NOT_FOUND','无此本人空间操作。');const value=await service.exportSnapshot(owner,limit);await guard();return respond(value);}
 const personalType=type as PersonalType;
 if(request.method==='GET'){const value=history&&id?await service.history(owner,personalType,id,limit):id?{entry:await service.get(owner,personalType,id)}:await service.list(owner,personalType,limit);await guard();return respond(value);}
 if(request.headers.get('origin')!==new URL(baseURL).origin)throw new PlatformError(403,'ORIGIN_DENIED','本人空间保存需要相同来源。');
 await guard(true);const input=await readJSONBody(request),key=request.headers.get('idempotency-key')??'';
 const namedTodo=personalType==='todo'&&input!==null&&typeof input==='object'&&Object.hasOwn(input,'topicNames');
 const result=namedTodo
  ?await service.mutateTodoWithTopicNames(owner,id,input,key,()=>guard(true),'owner-web')
  :await service.mutate(owner,personalType,id,input,key,()=>guard(true),undefined,personalType==='todo'&&!id?'owner-web':undefined);
 // A historical receipt or committed result still requires the current owner before disclosure.
 await guard();return respond(result,!id&&!result.duplicate?201:200);
}
