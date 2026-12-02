import {object,validateId,validateInbox,validateRevision} from '../platform/domain.ts';
import {validatePersonalObject} from '../personal-candidate/business.ts';
import type {PersonalBinding} from '../personal-candidate/client.ts';
import type {RecordFields} from '../personal-candidate/record-model.ts';

type DraftStorage=Pick<Storage,'getItem'|'setItem'>;
type DraftInput={id:string;kind:'journal'|'thought';fields:RecordFields};
export type JournalComposerDraft=DraftInput&{revision:number};

const storageKey=(binding:PersonalBinding)=>'lifeos.personal.composer-drafts.v1:'+JSON.stringify([binding.ownerId,binding.spaceId]);
const maximumDrafts=32;
const draftCommandPattern=/^(?:thought|record)-local-([0-9a-f-]{36})-([1-9][0-9]{0,9})-[0-9a-f]{24}$/;

function draftInput(value:unknown):DraftInput{
 const draft=object(value,['id','kind','fields']);
 if(draft.kind!=='journal'&&draft.kind!=='thought')throw Error('草稿的记录类别无效。');
 const fields=object(draft.fields,['title','text','occurredOn','personal']);
 if(typeof fields.title!=='string'||fields.title.length>240||fields.title.includes('\0'))throw Error('草稿的标题无效。');
 if(typeof fields.text!=='string'||fields.occurredOn===undefined)throw Error('草稿内容需要核对。');
 // An unfinished draft may have no meaningful title or body. Preserve input exactly.
 const {text,occurredOn}=validateInbox({title:fields.title.trim()?fields.title:'草稿',text:fields.text,occurredOn:fields.occurredOn});
 const personal='personal'in fields?validatePersonalObject(fields.personal):undefined;
 if(personal&&personal.type!=='journal')throw Error('草稿的记录类别无效。');
 return {id:validateId(draft.id),kind:draft.kind,fields:{title:fields.title,text,occurredOn,...(personal?{personal}:{})}};
}

export function listJournalDrafts(storage:DraftStorage,binding:PersonalBinding){
 const saved:unknown=JSON.parse(storage.getItem(storageKey(binding))??'[]');
 if(!Array.isArray(saved)||saved.length>maximumDrafts)throw Error('草稿列表需要核对。');
 const drafts=saved.map((value):JournalComposerDraft=>{
  const {revision,...draft}=object(value,['id','kind','fields','revision']);
  return {...draftInput(draft),revision:validateRevision(revision)};
 });
 if(new Set(drafts.map(draft=>draft.id)).size!==drafts.length)throw Error('草稿标识重复。');
 return drafts;
}

export function retainJournalDraft(storage:DraftStorage,binding:PersonalBinding,input:DraftInput){
 const draft=draftInput(input);
 const drafts=listJournalDrafts(storage,binding);
 const previous=drafts.find(item=>item.id===draft.id);
 if(previous&&JSON.stringify(previous.fields)===JSON.stringify(draft.fields)&&previous.kind===draft.kind)return previous;
 if(!previous&&drafts.length>=maximumDrafts)throw Error('草稿已满，请先保存已有草稿。');
 const retained={...draft,revision:(previous?.revision??0)+1};
 storage.setItem(storageKey(binding),JSON.stringify([retained,...drafts.filter(item=>item.id!==draft.id)]));
 return retained;
}

export function journalDraftCommandKey(draft:Pick<JournalComposerDraft,'id'|'revision'>,nonce:string,popup:boolean){
 return (popup?'thought-':'record-')+'local-'+draft.id+'-'+draft.revision+'-'+validateId(nonce).replaceAll('-','').slice(-24);
}
export const isJournalDraftCommandKey=(key:string)=>draftCommandPattern.test(key);

export function forgetJournalDraft(storage:DraftStorage,binding:PersonalBinding,identity:Pick<JournalComposerDraft,'id'|'revision'>){
 const drafts=listJournalDrafts(storage,binding);
 const retained=drafts.filter(draft=>draft.id!==identity.id||draft.revision!==identity.revision);
 if(drafts.length!==retained.length)storage.setItem(storageKey(binding),JSON.stringify(retained));
}

export function forgetConfirmedJournalDraft(storage:DraftStorage,binding:PersonalBinding,commandKey:string){
 const matched=draftCommandPattern.exec(commandKey);
 if(!matched)return;
 forgetJournalDraft(storage,binding,{id:matched[1],revision:Number(matched[2])});
}
