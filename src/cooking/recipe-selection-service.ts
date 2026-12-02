import {createHash,randomUUID} from 'node:crypto';
import type {PlatformRepository,StoredEntry,Transaction} from '../platform/contracts.ts';
import type {InboxDraft} from '../platform/domain.ts';
import {object,PlatformError,validateIdempotencyKey} from '../platform/domain.ts';
import {getRecordableRecipe} from './catalog.ts';
import {parseCookingRecipeSource} from './recipe-source.ts';
import {howToCookRevision,isRecipeSelectionEntry,recipeSelectionCommand,recipeSelectionDetail,recipeSelectionMarker,requireRecipeSelectionKey,type RecipeSelection,type RecipeSelectionSource} from './recipe-selection-domain.ts';

type Binding={ownerId:string;spaceId:string};
type SelectionEntry=StoredEntry&{draft:InboxDraft&{recipeSelection:{selected:boolean}}};
type WriteGuard=()=>Promise<void>;
export type RecipeSelectionGrantAudit=Readonly<{kind:'agent-grant';grantId:string;operationId:string}>;
const unavailable=()=>new PlatformError(503,'RECIPE_SELECTION_UNAVAILABLE','暂时无法核对个人菜谱。');
const missing=()=>new PlatformError(404,'RECIPE_NOT_FOUND','没有可访问的菜谱。');
const conflict=()=>new PlatformError(409,'REVISION_CONFLICT','收藏状态已变化，请重新读取。');

function idFor(binding:Binding,recipeId:string):string {
  const hex=createHash('sha256').update(JSON.stringify([recipeSelectionMarker,binding.ownerId,binding.spaceId,recipeId])).digest('hex').slice(0,32);
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-5${hex.slice(13,16)}-${((parseInt(hex[16]!,16)&3)|8).toString(16)}${hex.slice(17,20)}-${hex.slice(20)}`;
}
function checked(entry:StoredEntry,binding:Binding,expectedKey?:string):RecipeSelection {
  try {
    const source=entry.source,original=object(source.original,['marker','spaceId','recipe']);
    const draft=object(entry.draft,['title','text','occurredOn','disposition','recipeSelection']);
    const selection=object(draft.recipeSelection,['selected']);
    if(entry.ownerId!==binding.ownerId||entry.kind!=='inbox'||entry.syncState!=='draft'||entry.externalStatus!==null||
      source.system!=='website'||source.externalId!==entry.id||source.version!==1||original.marker!==recipeSelectionMarker||
      original.spaceId!==binding.spaceId||draft.text!==''||draft.occurredOn!==null||draft.disposition!=='reference')throw unavailable();
    const value=recipeSelectionDetail.parse({id:entry.id,sourceId:source.id,selected:selection.selected,recipe:original.recipe,
      revision:entry.revision,updatedAt:entry.updatedAt});
    const recipeSource=parseCookingRecipeSource(value.recipe.sourceUrl);
    if(!recipeSource||createHash('sha256').update(recipeSource.hashInput).digest('hex').slice(0,16)!==value.recipe.id||
      entry.id!==idFor(binding,value.recipe.id)||draft.title!==value.recipe.title||(expectedKey!==undefined&&value.recipe.id!==expectedKey))throw unavailable();
    return value;
  }catch{throw unavailable();}
}
function originalPin(id:string):RecipeSelectionSource {
  const recipe=getRecordableRecipe(id);
  const source=recipe&&parseCookingRecipeSource(recipe.sourceUrl);
  if(!recipe||!source)throw missing();
  return {id,title:recipe.name,platform:source.provider==='howtocook'?'HowToCook':'Wikibooks Cookbook',sourceUrl:recipe.sourceUrl,
    version:source.provider==='howtocook'?howToCookRevision(recipe.sourceUrl):source.revision,authorsUrl:source.provider==='howtocook'?null:source.authorsUrl};
}
function publicFrom(entry:StoredEntry){const {ownerId,...value}=structuredClone(entry);void ownerId;return value;}

export class RecipeSelectionService {
  private readonly repository:PlatformRepository;
  private readonly config:Binding;
  constructor(repository:PlatformRepository,{ownerId,spaceId}:Binding){
    this.repository=repository;
    this.config={ownerId,spaceId};
  }
  private binding(owner:string) {
    if(owner!==this.config.ownerId)throw missing();
    return this.config;
  }
  async snapshot(owner:string) {
    const binding=this.binding(owner);
    if(!this.repository.readRecipeSelectionSnapshot)throw unavailable();
    const rows=await this.repository.readRecipeSelectionSnapshot(owner,binding.spaceId);
    if(!Array.isArray(rows)||rows.length>10000||rows.some(row=>row?.ownerId!==owner||!isRecipeSelectionEntry(row))||new Set(rows.map(row=>row.id)).size!==rows.length)throw unavailable();
    const items=rows.map(row=>checked(row,binding));
    items.sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)||a.recipe.id.localeCompare(b.recipe.id));
    return {items,total:items.length,truncated:false as const};
  }
  async get(owner:string,key:string) {
    const binding=this.binding(owner),recipeId=requireRecipeSelectionKey(key);
    const stored=await this.repository.get(owner,'inbox',idFor(binding,recipeId));
    return stored?checked(stored,binding,recipeId):null;
  }
  async history(owner:string,key:string) {
    const binding=this.binding(owner),current=await this.get(owner,key);
    if(!current)throw missing();
    const rows=await this.repository.history(owner,'inbox',current.id);
    const items=rows.map(row=>checked(row,binding,key));
    if(items.length!==Math.min(100,current.revision)||items.some((item,index)=>item.sourceId!==current.sourceId||item.revision!==current.revision-index))throw unavailable();
    return {items,truncated:current.revision>items.length};
  }
  async change(owner:string,key:string,input:unknown,commandId:string,guard:WriteGuard,transactionGuard?:(tx:Transaction)=>Promise<void>,audit?:RecipeSelectionGrantAudit) {
    const binding=this.binding(owner),recipeId=requireRecipeSelectionKey(key),id=idFor(binding,recipeId);
    validateIdempotencyKey(commandId);
    const parsed=recipeSelectionCommand.safeParse(input);
    if(!parsed.success)throw new PlatformError(400,'INVALID_RECIPE_SELECTION','请确认收藏状态与原版本。');
    const command=parsed.data,raw={recipeId,...command,...(audit?{actor:audit}:{})};
    const digest=createHash('sha256').update(JSON.stringify([recipeSelectionMarker,binding.ownerId,binding.spaceId,raw])).digest('hex');
    await guard();
    return this.repository.transaction(owner,commandId,async tx=>{
      await guard();
      await transactionGuard?.(tx);
      const receipt=await tx.receipt();
      if(receipt){
        if(receipt.digest!==digest)throw new PlatformError(409,'COMMAND_CONFLICT','保存请求标识已用于不同内容。');
        return {entry:checked({...receipt.result.entry,ownerId:owner},binding,recipeId),duplicate:true,created:false};
      }
      if(!tx.lockRecordIdentity)throw unavailable();
      await tx.lockRecordIdentity('inbox',id);
      const old=await tx.get('inbox',id),current=old?checked(old,binding,recipeId):null;
      if(command.expectedRevision!==(current?.revision??null)||(!current&&!command.selected))throw conflict();
      if(current?.revision===2147483647)throw conflict();
      const now=new Date().toISOString(),recipe=current?.recipe??originalPin(recipeId);
      const changed=current?.selected!==command.selected;
      const entry:SelectionEntry=!changed&&old?old as SelectionEntry:{
        id,ownerId:owner,kind:'inbox',draft:{title:recipe.title,text:'',occurredOn:null,disposition:'reference',recipeSelection:{selected:command.selected}},
        source:old?.source??{id:randomUUID(),system:'website',externalId:id,version:1,asOf:now,original:{marker:recipeSelectionMarker,spaceId:binding.spaceId,recipe}},
        revision:(current?.revision??0)+1,createdAt:old?.createdAt??now,updatedAt:now,syncState:'draft',externalStatus:null,
      };
      const value=checked(entry,binding,recipeId);
      await guard();
      await transactionGuard?.(tx);
      if(changed)await tx.write(entry,raw,!old);
      await tx.saveReceipt({digest,result:{entry:publicFrom(entry),duplicate:false}});
      return {entry:value,duplicate:false,created:!old};
    });
  }
}
