import assert from 'node:assert/strict';
import test from 'node:test';
import {
 forgetConfirmedJournalDraft, journalDraftCommandKey, listJournalDrafts, retainJournalDraft,
} from '../src/personal-journal/composer-drafts.ts';

const owner = {ownerId:'owner-one',spaceId:'space-one'};
const id = '5443668b-e890-4ec5-91bc-7de0c61787a6';
const command = '33d3ac6d-0a99-4545-b6ba-556ff5289673';
const fields = {title:'',text:'  Synthetic unfinished body\n',occurredOn:null};

function memory() {
 const entries = new Map<string,string>();
 return {
  getItem:(key:string)=>entries.get(key)??null,
  setItem:(key:string,value:string)=>entries.set(key,value),
 };
}

test('keeps incomplete manual input only for the current owner and space',()=>{
 const storage=memory();
 const draft=retainJournalDraft(storage,owner,{id,kind:'journal',fields});
 assert.deepEqual(listJournalDrafts(storage,owner),[draft]);
 assert.deepEqual(draft.fields,fields);
 assert.deepEqual(listJournalDrafts(storage,{...owner,spaceId:'other-space'}),[]);
 assert.deepEqual(listJournalDrafts(storage,{...owner,ownerId:'other-owner'}),[]);
});

test('only the confirmed manual command removes its exact draft revision',()=>{
 const storage=memory();
 const first=retainJournalDraft(storage,owner,{id,kind:'thought',fields:{...fields,title:'Thought'}});
 const firstKey=journalDraftCommandKey(first,command,true);
 const next=retainJournalDraft(storage,owner,{id,kind:'thought',fields:{...fields,title:'Revised'}});
 forgetConfirmedJournalDraft(storage,owner,firstKey);
 forgetConfirmedJournalDraft(storage,owner,'thought-'+command);
 assert.deepEqual(listJournalDrafts(storage,owner),[next]);
 forgetConfirmedJournalDraft(storage,owner,journalDraftCommandKey(next,command,false));
 assert.deepEqual(listJournalDrafts(storage,owner),[]);
});
