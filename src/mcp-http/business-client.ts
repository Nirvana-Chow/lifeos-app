import {LifeOSApiClient,apiDiscoveryFailure,readApiRateLimit,type CapabilityCatalog,type OperationResult,validateLocalArguments} from '../mcp-candidate/client.ts';
import {parseArguments,type Operation} from '../mcp-candidate/schemas.ts';
import {responseEntry,verifyReceipt,verifyCurrent} from '../mcp-candidate/semantic.mjs';
import {PlatformError} from '../platform/domain.ts';
import {isBusinessMcpOperation,isBusinessMcpApiRoute} from './business-policy.ts';

export type BusinessDispatcher=(request:Request)=>Promise<Response>;
export type HttpOperationResult=OperationResult&{retry?:{operationId:string;idempotencyKey:string;requireSameArguments:true}};
const apiMount='/api/platform/agent',responseLimit=8*1024*1024;
const object=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);

/** In-process transport to the existing Agent boundary; no socket or alternate writer. */
export function inProcessApiFetch(origin:string,token:string,dispatch:BusinessDispatcher,signal:AbortSignal):typeof fetch{
 return async(input,init)=>{
  const original=new Request(input,init),url=new URL(original.url);
  const combined=AbortSignal.any([signal,original.signal]);
  if(url.origin!==origin||url.search||url.hash||!url.pathname.startsWith(apiMount+'/')||
     !['GET','POST','PATCH'].includes(original.method)||!isBusinessMcpApiRoute(original.method,url.pathname.slice(apiMount.length))||
     original.headers.get('authorization')!=='Bearer '+token||combined.aborted)throw Error('API_TARGET_REJECTED');
  const headers=new Headers({host:new URL(origin).host,authorization:'Bearer '+token,accept:'application/json'});
  for(const name of ['content-type','idempotency-key']){const value=original.headers.get(name);if(value!==null)headers.set(name,value);}
  const request=new Request(original.url,{method:original.method,headers,signal:combined,
   ...(original.method==='GET'?{}:{body:await original.text()})});
  if(combined.aborted)throw Error('API_REQUEST_CANCELLED');
  return new Promise<Response>((resolve,reject)=>{
   const cleanup=()=>combined.removeEventListener('abort',cancel);
   const cancel=()=>{cleanup();reject(Error('API_REQUEST_CANCELLED'));};
   combined.addEventListener('abort',cancel,{once:true});
   if(combined.aborted){cancel();return;}
   // Cancellation ends this wait, not a database transaction that may already
   // have committed. The writer's original command remains recoverable.
   Promise.resolve().then(()=>{if(combined.aborted)throw Error();return dispatch(request);}).then(
    response=>{cleanup();resolve(response);},()=>{cleanup();reject(Error('API_DISPATCH_FAILED'));});
  });
 };
}

async function readResult(response:Response,token:string):Promise<{status:number;data:Record<string,unknown>}>{
 if(response.redirected||response.status>=300&&response.status<400){await response.body?.cancel();throw Error('API_REDIRECT_REJECTED');}
 const reader=response.body?.getReader();const chunks:Uint8Array[]=[];let size=0;
 try{if(reader)for(;;){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;if(size>responseLimit)throw Error();chunks.push(part.value);}}
 catch{await reader?.cancel().catch(()=>{});throw Error('API_RESPONSE_INVALID');}finally{reader?.releaseLock();}
 try{const data:unknown=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
  if(!object(data)||JSON.stringify(data).includes(token))throw Error();return{status:response.status,data};
 }catch{throw Error('API_RESPONSE_INVALID');}
}

/** Stateless execution relies on the API's durable command receipts, never an in-memory retry ID. */
export class HttpBusinessClient{
 private readonly api:LifeOSApiClient;
 private readonly transport:typeof fetch;
 private readonly origin:string;
 private readonly token:string;
 constructor(origin:string,token:string,dispatch:BusinessDispatcher,signal:AbortSignal){
  this.origin=origin;this.token=token;
  this.transport=inProcessApiFetch(origin,token,dispatch,signal);
  this.api=new LifeOSApiClient({origin,credentialProvider:async()=>token,credentialFormat:token.includes('.')?'business-oauth-jwt':'api-key',fileHandoff:'file-handoff-v1'},this.transport);
 }
 async discover():Promise<CapabilityCatalog>{const catalog=await this.api.discover();return{apiVersion:catalog.apiVersion,operations:catalog.operations.filter(operation=>isBusinessMcpOperation(operation.id))};}
 private async readback(operation:Operation,args:Record<string,unknown>,data:Record<string,unknown>){
  try{const entry=responseEntry(data),id=typeof args.id==='string'?args.id:entry?.id;
   const catalog=await this.discover(),read=catalog.operations.find(candidate=>candidate.module===operation.module&&candidate.method==='GET'&&candidate.path.endsWith('{id}'));
   if(!read||typeof id!=='string')return{ok:false,status:403,error:'READBACK_UNAVAILABLE'};
   return await this.api.execute(read.id,{id,...(read.path.includes('{type}')?{type:args.type}:{})});
  }catch(error){return apiDiscoveryFailure(error,'READBACK_UNAVAILABLE');}
 }
 // The HTTP handler may supply its own freshly authorized catalog for this one
 // inbound request. Agent reads, mutations and readback still check current access.
 async execute(operationId:string,input:unknown,requestCatalog?:CapabilityCatalog):Promise<HttpOperationResult>{
  if(!isBusinessMcpOperation(operationId))return{ok:false,status:403,error:'OPERATION_UNAVAILABLE'};
  let operation:Operation,args:Record<string,unknown>,parsed:ReturnType<typeof parseArguments>;
  try{
   const validated=validateLocalArguments(operationId,input);operation=validated.operation;parsed=validated.parsed;
   args=structuredClone(input) as Record<string,unknown>;
  }catch(error){
   if(error instanceof PlatformError)return{ok:false,status:error.status,error:error.code};
   if(error&&typeof error==='object'&&'status'in error&&error.status===403)return{ok:false,status:403,error:'OPERATION_UNAVAILABLE'};
   return{ok:false,status:400,error:'INVALID_ARGUMENTS'};
  }
  try{const catalog=requestCatalog??await this.discover();if(!catalog.operations.some(candidate=>candidate.id===operation.id))return{ok:false,status:403,error:'OPERATION_UNAVAILABLE'};}
  catch(error){return apiDiscoveryFailure(error);}
  if(operation.method==='GET'||operation.id==='previewTodoClassification')return this.api.execute(operationId,args);
  const key=parsed.key!;
  const unknown=(error:string,status=0):HttpOperationResult=>({ok:false,status,error,outcome:'unknown',retry:{operationId,idempotencyKey:key,requireSameArguments:true}});
  // Observe a current preimage when available, but never let a stale preimage
  // prevent the authoritative API from replaying an exact durable command.
  const before=operation.method==='PATCH'?await this.readback(operation,args,{}):undefined;
  if(before?.ok===false&&before.status===429)return before;
  let result:{status:number;data:Record<string,unknown>};
  try{
   const response=await this.transport(this.origin+apiMount+parsed.path,{method:operation.method,signal:AbortSignal.timeout(30000),headers:{authorization:'Bearer '+this.token,'content-type':'application/json','idempotency-key':key},body:JSON.stringify(parsed.body)});
   const rateLimit=readApiRateLimit(response);
   if(rateLimit){await response.body?.cancel().catch(()=>{});return rateLimit;}
   result=await readResult(response,this.token);
  }
  catch{return unknown('API_WRITE_OUTCOME_UNKNOWN');}
  if(result.status<200||result.status>=300){
   const error=typeof result.data.error==='string'&&/^[A-Z][A-Z0-9_]{0,79}$/.test(result.data.error)?result.data.error:'API_ERROR';
   const failed=result.status>=500?unknown(error,result.status):{ok:false,status:result.status,error};
   return operation.module==='fileHandoff'&&typeof result.data.handoffId==='string'&&/^[a-f0-9-]{36}$/.test(result.data.handoffId)?{...failed,data:{handoffId:result.data.handoffId}}:failed;
  }
  try{
   let preimage=before?.ok?responseEntry(before.data):undefined;
   const expected=args.expectedRevision;
   if(operation.method==='PATCH'&&preimage?.revision!==expected){
    if(result.data.duplicate!==true)throw Error('RECEIPT_PREIMAGE_UNAVAILABLE');
    // The durable API receipt is authoritative for inherited fields on replay;
    // its explicit arguments/CAS are still checked by the common validator.
    const entry=responseEntry(result.data);preimage={sourceId:entry?.sourceId,fields:entry?.fields};
   }
   verifyReceipt(operation,args,preimage,result.data);
  }catch{return unknown('API_RECEIPT_INVALID',result.status);}
  const readback=await this.readback(operation,args,result.data);
  return{ok:true,...result,readback,verification:verifyCurrent(result.data,readback)};
 }
}
