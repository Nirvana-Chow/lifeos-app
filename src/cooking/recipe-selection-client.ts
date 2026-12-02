import {z} from 'zod';
import {CookingScopeLost,cookingReadOptions,readCookingAccess,sameCookingBinding,type CookingAccess} from './log-access';
import {recipeSelectionOwnerCommand,recipeSelectionDetail,recipeSelectionPath,type RecipeSelectionOwnerCommand} from './recipe-selection-domain';

const detail=z.strictObject({entry:recipeSelectionDetail.nullable()});
const snapshot=z.strictObject({items:z.array(recipeSelectionDetail).max(10000),total:z.number().int(),truncated:z.literal(false)});
const history=z.strictObject({items:z.array(recipeSelectionDetail).max(100),truncated:z.boolean()});
const receipt=z.strictObject({entry:recipeSelectionDetail,duplicate:z.boolean()});
const pendingSchema=z.strictObject({command:recipeSelectionOwnerCommand,key:z.uuid()});
export type PendingRecipeSelection=Readonly<{command:RecipeSelectionOwnerCommand;key:string}>;
export class RecipeSelectionError extends Error {
  readonly status:number;
  constructor(status:number){super('个人菜谱请求失败');this.status=status;}
}
export class RecipeSelectionRecoveryUnavailable extends Error {}

function pendingKey(binding:CookingAccess,id:string){return 'lifeos.recipe-selection.'+JSON.stringify([binding.ownerId,binding.spaceId,id]);}
function matchesBinding(binding:CookingAccess,pending:PendingRecipeSelection){
  return pending.command.expectedOwnerId===binding.ownerId&&pending.command.expectedSpaceId===binding.spaceId;
}
export function freezeRecipeSelection(binding:CookingAccess,selected:boolean,expectedRevision:number|null):PendingRecipeSelection {
  return Object.freeze({command:Object.freeze({selected,expectedRevision,expectedOwnerId:binding.ownerId,expectedSpaceId:binding.spaceId}),key:crypto.randomUUID()});
}
export function pendingRecipeSelection(binding:CookingAccess,id:string):PendingRecipeSelection|null {
  try{
    const stored=sessionStorage.getItem(pendingKey(binding,id));
    if(stored===null)return null;
    const pending=pendingSchema.parse(JSON.parse(stored));
    return matchesBinding(binding,pending)?Object.freeze({...pending,command:Object.freeze(pending.command)}):null;
  }catch{return null;}
}

function keepRecipeSelection(binding:CookingAccess,id:string,pending:PendingRecipeSelection) {
  try{
    const command=pendingSchema.parse(pending);
    if(!matchesBinding(binding,command))throw Error();
    const key=pendingKey(binding,id),encoded=JSON.stringify(command);
    const existing=sessionStorage.getItem(key);
    if(existing!==null&&existing!==encoded)throw Error();
    if(existing===null)sessionStorage.setItem(key,encoded);
    if(sessionStorage.getItem(key)!==encoded)throw Error();
    return {pending:command,replay:existing!==null};
  }catch{throw new RecipeSelectionRecoveryUnavailable('暂时无法核对原收藏请求。');}
}

export function clearRecipeSelection(binding:CookingAccess,id:string,pending:PendingRecipeSelection) {
  try{
    const key=pendingKey(binding,id);
    if(sessionStorage.getItem(key)===JSON.stringify(pendingSchema.parse(pending)))sessionStorage.removeItem(key);
  }catch{/* A retained acknowledged request can only replay its original receipt. */}
}
export async function assertRecipeSelectionAccess(binding:CookingAccess,signal:AbortSignal,write=false) {
  const current=await currentCookingAccess(signal);
  signal.throwIfAborted();
  if(!current||!sameCookingBinding(binding,current)||write&&!current.writable)throw new RecipeSelectionError(403);
  return current;
}
async function currentCookingAccess(signal:AbortSignal){
  try{signal.throwIfAborted();return await readCookingAccess(fetch,signal,true);}
  catch(error){if(error instanceof CookingScopeLost)throw new RecipeSelectionError(403);throw error;}
}
async function read<T>(suffix:string,schema:z.ZodType<T>,signal:AbortSignal,init?:RequestInit) {
  signal.throwIfAborted();
  const response=await fetch(recipeSelectionPath+suffix,{...cookingReadOptions(signal),redirect:'error',...init});
  if(!response.ok)throw new RecipeSelectionError(response.status);
  const parsed=schema.parse(await response.json());
  signal.throwIfAborted();
  return parsed;
}
export async function readRecipeSelections(id:string|undefined,signal:AbortSignal){
  const binding=await currentCookingAccess(signal);
  if(!binding)throw new RecipeSelectionError(403);
  const result=id?await read('/'+id,detail,signal):await read('',snapshot,signal);
  const items='entry' in result?result.entry?[result.entry]:[]:result.items;
  if(('total' in result&&result.total!==items.length)||items.some(item=>id&&item.recipe.id!==id)||
    new Set(items.map(item=>item.recipe.id)).size!==items.length)throw new RecipeSelectionError(503);
  return {binding:await assertRecipeSelectionAccess(binding,signal),items};
}
export async function readRecipeSelectionHistory(binding:CookingAccess,id:string,signal:AbortSignal){
  await assertRecipeSelectionAccess(binding,signal);
  const result=await read('/'+id+'/history',history,signal);
  await assertRecipeSelectionAccess(binding,signal);
  if(!result.items.length||result.items.some((item,index)=>item.recipe.id!==id||item.sourceId!==result.items[0]?.sourceId||
    item.revision!==result.items[0]!.revision-index))throw new RecipeSelectionError(503);
  return result;
}
export async function writeRecipeSelection(binding:CookingAccess,id:string,pending:PendingRecipeSelection,signal:AbortSignal){
  await assertRecipeSelectionAccess(binding,signal,true);
  const submission=keepRecipeSelection(binding,id,pending);
  const stored=submission.pending;
  const saved=await read('/'+id,receipt,signal,{method:'PUT',headers:{'content-type':'application/json','idempotency-key':stored.key},
    body:JSON.stringify(stored.command)}).catch(error=>{
      // A subsequent rejection does not establish the outcome of an earlier dispatch.
      if(submission.replay&&error instanceof RecipeSelectionError&&[400,404,409].includes(error.status))throw new RecipeSelectionError(503);
      throw error;
    });
  try{
    await assertRecipeSelectionAccess(binding,signal);
    const {entry}=await read('/'+id,detail,signal);
    await assertRecipeSelectionAccess(binding,signal);
    if(saved.entry.recipe.id!==id||saved.entry.selected!==pending.command.selected||!entry||entry.recipe.id!==id||
      entry.sourceId!==saved.entry.sourceId||entry.revision<saved.entry.revision||JSON.stringify(entry.recipe)!==JSON.stringify(saved.entry.recipe)||
      entry.revision===saved.entry.revision&&entry.selected!==saved.entry.selected)throw new RecipeSelectionError(503);
    return {entry,changedSinceReceipt:entry.revision>saved.entry.revision};
  }catch(error){
    if(error instanceof RecipeSelectionError&&[401,403].includes(error.status))throw error;
    // The write was acknowledged; a later failed readback must keep its original key.
    throw new RecipeSelectionError(503);
  }
}
