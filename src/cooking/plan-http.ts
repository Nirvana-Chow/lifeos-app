import {PlatformError} from '../platform/domain.ts';
import {assertLocalRequest,readJSONBody} from '../platform/request-boundary.ts';
import {CookingPlanSourceRejected,type CookingPlanService} from './plan-service.ts';
import {cookingPlansPath} from './plan-config.ts';

export {cookingPlansPath};
type Options=Readonly<{
  baseURL:string;
  service?:CookingPlanService;
  resolveOwner:(request:Request)=>Promise<string|null>;
  assertOwner:(ownerId:string,request:Request)=>Promise<void>;
  assertWritable:(request:Request)=>Promise<void>;
}>;
const response=(body:unknown,status:number,headers:Record<string,string>={})=>Response.json(body,{status,headers:{
  'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff',Vary:'Cookie',...headers,
}});

/** Mount only with the existing verified owner-session and writable guards. */
export function createCookingPlanHandler(options:Options){
  const {baseURL,service}=options;
  return async(request:Request)=>{
    const url=new URL(request.url),prefix=cookingPlansPath+'/';
    const id=url.pathname.startsWith(prefix)?url.pathname.slice(prefix.length):null;
    if(url.pathname!==cookingPlansPath&&(id===null||!/^[0-9a-f-]{36}$/i.test(id)))return null;
    const method=id===null?'POST':'GET';
    if(!service)return response({error:{code:'NOT_FOUND',message:'菜谱安排暂不可用。'}},404);
    if(request.method!==method)return response({error:{code:'METHOD_NOT_ALLOWED',message:'此操作不支持该方法。'}},405,{Allow:method});
    try{
      assertLocalRequest(request,baseURL);
      if(url.search)throw new PlatformError(400,'INVALID_QUERY','不接受查询字段。');
      if(request.headers.has('authorization'))throw new PlatformError(403,'OWNER_ONLY','需要当前本人会话。');
      if(method==='POST'&&request.headers.get('origin')!==new URL(baseURL).origin)
        throw new PlatformError(403,'ORIGIN_DENIED','保存需要相同来源。');
      const owner=await options.resolveOwner(request);
      if(!owner)throw new PlatformError(401,'AUTH_REQUIRED','请登录后再操作。');
      const assertCurrent=async()=>{
        if(request.signal.aborted)throw new PlatformError(409,'REQUEST_CANCELLED','请求已取消，请重试原请求。');
        await options.assertOwner(owner,request);
        if(request.signal.aborted)throw new PlatformError(409,'REQUEST_CANCELLED','请求已取消，请重试原请求。');
      };
      if(id!==null){
        const plan=await service.get(owner,id,assertCurrent);
        return response({plan,recipeHref:service.recipeHref(plan.recipe)},200);
      }
      const input=await readJSONBody(request);
      const result=await service.create(owner,input,request.headers.get('idempotency-key')??'',async()=>{
        await options.assertWritable(request);
        await assertCurrent();
      });
      await assertCurrent();
      return response(result,result.duplicate?200:201);
    }catch(error){
      if(error instanceof CookingPlanSourceRejected)return response({error:{code:error.code,message:error.message},rejected:error.rejected},error.status);
      return error instanceof PlatformError?response({error:{code:error.code,message:error.message}},error.status):
        response({error:{code:'COOKING_PLAN_UNAVAILABLE',message:'暂时无法完整核对菜谱安排，请保留原请求。'}},503);
    }
  };
}
