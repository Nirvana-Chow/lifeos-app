import {PlatformError} from '../platform/domain.ts';
import {readJSONBody} from '../platform/request-boundary.ts';
import {recipeSelectionOwnerCommand,recipeSelectionPath} from './recipe-selection-domain.ts';
import type {RecipeSelectionService} from './recipe-selection-service.ts';

type Context={ownerId:string;spaceId:string;baseURL:string;service?:RecipeSelectionService;assertOwner:()=>Promise<void>;assertWritable:()=>Promise<void>};
const respond=(value:unknown,status=200)=>Response.json(value,{status,headers:{'Cache-Control':'private, no-store',Vary:'Cookie','X-Content-Type-Options':'nosniff'}});

export async function handleRecipeSelections(request:Request,url:URL,context:Context):Promise<Response|null> {
  if(url.pathname!==recipeSelectionPath&&!url.pathname.startsWith(recipeSelectionPath+'/'))return null;
  const {service,ownerId}=context;
  const tail=url.pathname.slice(recipeSelectionPath.length),match=/^\/([a-f0-9]{16})(\/history)?$/.exec(tail);
  if(tail&&!match||!service)throw new PlatformError(404,'RECIPE_SELECTION_UNAVAILABLE','没有可访问的个人菜谱入口。');
  const origin=request.headers.get('origin'),site=request.headers.get('sec-fetch-site'),sameOrigin=new URL(context.baseURL).origin;
  if(request.headers.has('authorization')||site==='cross-site'||site==='same-site'||origin!==null&&origin!==sameOrigin)
    throw new PlatformError(403,'ORIGIN_DENIED','个人菜谱仅限同源本人会话。');
  if(url.search)throw new PlatformError(400,'INVALID_QUERY','个人菜谱不接收额外查询条件。');
  if(request.method==='GET') {
    const response=!match?await service.snapshot(ownerId):match[2]?await service.history(ownerId,match[1]!):{entry:await service.get(ownerId,match[1]!)};
    await context.assertOwner();
    return respond(response);
  }
  if(request.method!=='PUT'||!match||match[2])throw new PlatformError(405,'METHOD_NOT_ALLOWED','仅可更新单条菜谱的收藏状态。');
  if(origin!==sameOrigin)throw new PlatformError(403,'ORIGIN_DENIED','收藏操作需要相同来源。');
  const input=recipeSelectionOwnerCommand.safeParse(await readJSONBody(request));
  if(!input.success)throw new PlatformError(400,'INVALID_RECIPE_SELECTION','请核对收藏状态、版本和当前空间。');
  const {expectedOwnerId,expectedSpaceId,...command}=input.data;
  if(expectedOwnerId!==ownerId||expectedSpaceId!==context.spaceId)throw new PlatformError(403,'RECIPE_SELECTION_SCOPE_CHANGED','本人空间已变化，请重新读取。');
  const guard=async()=>{
    if(request.signal.aborted)throw new PlatformError(409,'REQUEST_CANCELLED','请求已取消，请重新核对保存结果。');
    await context.assertOwner();await context.assertWritable();
    if(request.signal.aborted)throw new PlatformError(409,'REQUEST_CANCELLED','请求已取消，请重新核对保存结果。');
  };
  const {entry,duplicate,created}=await service.change(ownerId,match[1]!,command,request.headers.get('idempotency-key')??'',guard);
  await context.assertOwner();
  return respond({entry,duplicate},created?201:200);
}
