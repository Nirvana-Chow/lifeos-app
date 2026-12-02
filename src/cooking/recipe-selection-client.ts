import {z} from 'zod';
import {CookingScopeLost,cookingReadOptions,readCookingAccess,sameCookingBinding,type CookingAccess} from './log-access';
import {recipeSelectionCommand,recipeSelectionDetail,recipeSelectionPath,type RecipeSelectionCommand} from './recipe-selection-domain';

const detail=z.strictObject({entry:recipeSelectionDetail.nullable()});
const snapshot=z.strictObject({items:z.array(recipeSelectionDetail).max(10000),total:z.number().int(),truncated:z.literal(false)});
const history=z.strictObject({items:z.array(recipeSelectionDetail).max(100),truncated:z.boolean()});
const receipt=z.strictObject({entry:recipeSelectionDetail,duplicate:z.boolean()});
const pendingSchema=z.strictObject({command:recipeSelectionCommand,key:z.uuid()});
export type PendingRecipeSelection={command:RecipeSelectionCommand;key:string};
export class RecipeSelectionError extends Error {
  readonly status:number;
  constructor(status:number){super('个人菜谱请求失败');this.status=status;}
}
function pendingKey(binding:CookingAccess,id:string){return 'lifeos.recipe-selection.'+JSON.stringify([binding.ownerId,binding.spaceId,id]);}
export function pendingRecipeSelection(binding:CookingAccess,id:string) {
  try{return pendingSchema.parse(JSON.parse(sessionStorage.getItem(pendingKey(binding,id))??'null'));}catch{return null;}
}
export function keepRecipeSelection(binding:CookingAccess,id:string,pending:PendingRecipeSelection|null) {
  try{const key=pendingKey(binding,id);if(pending)sessionStorage.setItem(key,JSON.stringify(pending));else sessionStorage.removeItem(key);}catch{}
}
export async function assertRecipeSelectionAccess(binding:CookingAccess,signal:AbortSignal,write=false) {
  const current=await currentCookingAccess(signal);
  if(!current||!sameCookingBinding(binding,current)||write&&!current.writable)throw new RecipeSelectionError(403);
  return current;
}
async function currentCookingAccess(signal:AbortSignal){
  try{return await readCookingAccess(fetch,signal);}
  catch(error){if(error instanceof CookingScopeLost)throw new RecipeSelectionError(403);throw error;}
}
async function read<T>(suffix:string,schema:z.ZodType<T>,signal:AbortSignal,init?:RequestInit) {
  const response=await fetch(recipeSelectionPath+suffix,{...cookingReadOptions(signal),redirect:'error',...init});
  if(!response.ok)throw new RecipeSelectionError(response.status);
  return schema.parse(await response.json());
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
  const saved=await read('/'+id,receipt,signal,{method:'PUT',headers:{'content-type':'application/json','idempotency-key':pending.key},
    body:JSON.stringify(pending.command)});
  try{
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
