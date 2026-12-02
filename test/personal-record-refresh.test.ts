import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import {listJournalDrafts,retainJournalDraft,type JournalComposerDraft} from '../src/personal-journal/composer-drafts.ts';

const file = ts.createSourceFile('record-workbench.tsx', readFileSync(new URL(
  '../src/personal-candidate/record-workbench.tsx', import.meta.url,
), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const workbench = file.statements.find((node): node is ts.FunctionDeclaration =>
  ts.isFunctionDeclaration(node) && node.name?.text === 'PersonalRecordWorkbench',
)!;
const functions = new Set(['json','readStatus','canWriteThought','readThoughtTopicSnapshot','updateLocalDrafts','refresh','recheckJournalAuthorization','hide']);
const values = new Set(['keyOf','manualJournalDrafts','refreshing','refreshRequest','assistantIsActive']);
const selected = [...file.statements,...workbench.body!.statements].filter(node =>
  ((ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) && node.name &&
    (functions.has(node.name.text) || node.name.text === 'PersonalReadError')) ||
  (ts.isVariableStatement(node) && node.declarationList.declarations.some(declaration =>
    ts.isIdentifier(declaration.name) && values.has(declaration.name.text))),
);
const runtime = ts.transpileModule(selected.map(node=>node.getText(file)).join('\n'), {
  compilerOptions:{target:ts.ScriptTarget.ES2022},
}).outputText;
const ref = <T>(current:T) => ({current});
const scope = {ownerId:'synthetic-owner',spaceId:'synthetic-space'};
const ready = {...scope,storageVerified:true,writable:true,mediaEnabled:true,allowedTypes:['journal','topic']};

function fixture({holdAt,denyAt,thoughtPopup=false,assistantPopup=false,writeJournal=false}:{
  holdAt?:number;denyAt?:number;thoughtPopup?:boolean;assistantPopup?:boolean;writeJournal?:boolean;
} = {}) {
  const reads:{path:string;signal:AbortSignal|undefined}[] = [];
  const status:(typeof ready|null)[] = [];
  const errors:string[] = [];
  const draftStates:JournalComposerDraft[][] = [];
  const draftErrors:string[] = [];
  const invalidatedBindings:(typeof scope)[] = [];
  const stored = new Map<string,string>();
  const sessionStorage = {
    getItem:(key:string)=>stored.get(key)??null,
    setItem:(key:string,value:string)=>stored.set(key,value),
  };
  const held = Promise.withResolvers<Response>();
  const reached = Promise.withResolvers<void>();
  const untracked = () => {};
  const verifiedRef = ref(true);
  const context = {
    type:writeJournal||thoughtPopup||assistantPopup?'journal':'media',
    writeJournal,window:{sessionStorage},listJournalDrafts,
    thoughtPopup:thoughtPopup||assistantPopup?{scope:JSON.stringify([scope.ownerId,scope.spaceId])}:undefined,
    assistant:assistantPopup?{}:undefined,verifiedRef,document:{visibilityState:'visible'},
    generation:ref(0),current:ref(null),draftCache:ref(null),editorRef:ref(null),session:ref(null),useRef:ref,
    healthDetail:ref(null),healthTrigger:ref(null),
    fetch:async (url:string,init:RequestInit)=>{
      assert.equal(init.method??'GET','GET');
      const path=url.replace('/api/platform/personal/','').split('?')[0];
      reads.push({path,signal:init.signal??undefined});
      const response=()=>Response.json(path==='status'?ready:{scope:'full-current-snapshot',items:[],truncated:false,total:0});
      if(reads.length===denyAt)return Response.json({error:{message:'合成读取已拒绝。'}},{status:403});
      if(reads.length===holdAt){
        reached.resolve();
        // Deliver the late response even after abort, as a transport/body already queued might.
        return held.promise;
      }
      return response();
    },
    recordModuleEnabled:()=>true,
    ownerRecord:(value:unknown)=>value,emptyOptions:()=>({}),localStorage:{},
    PersonalMutationSession:class {
      readonly binding:typeof scope;
      constructor({binding}:{binding:typeof scope}){this.binding=binding;}
      subscribe(){}
      getSnapshot(){return {phase:'idle'};}
      invalidateBinding(){invalidatedBindings.push(this.binding);}
    },
    setStatus:(value:typeof ready|null)=>status.push(value),
    setError:(value:string)=>{if(value)errors.push(value);},
    setLocalDrafts:(value:JournalComposerDraft[])=>draftStates.push(value),
    setLocalDraftError:(value:string)=>draftErrors.push(value),
    setBusy:untracked,setEntries:untracked,setRelatedJournals:untracked,setResumeId:untracked,
    setEditor:untracked,setHistory:untracked,setOptions:untracked,setMutation:untracked,resetJournalAutosave:untracked,
  };
  const workbench = new Function('context',
    'const {'+Object.keys(context).join(',')+'}=context;\n'+runtime+'\nreturn {refresh,hide};',
  )(context) as {refresh:()=>Promise<void>;hide:()=>void};
  return {...workbench,reads,status,errors,draftStates,draftErrors,invalidatedBindings,sessionStorage,reached:reached.promise,
    lock:()=>{verifiedRef.current=false;},
    release:(path:string)=>held.resolve(Response.json(path==='status'?ready:{
      scope:'full-current-snapshot',items:[],truncated:false,total:0,
    })),
  };
}

test('hiding a record workbench aborts its background GET and sends no later reads',async t=>{
  const sequence=['status','media/snapshot','overview','status'];
  for(const holdAt of [1,2,3,4])await t.test('late '+sequence[holdAt-1]+' #'+holdAt,async()=>{
    const view=fixture({holdAt});
    const refresh=view.refresh();
    await view.reached;
    view.hide();
    view.release(sequence[holdAt-1]);
    await refresh;
    assert.deepEqual(view.reads.map(read=>read.path),sequence.slice(0,holdAt));
    const signal=view.reads[0].signal;
    assert.ok(signal?.aborted);
    assert.ok(view.reads.every(read=>read.signal===signal));
    assert.deepEqual(view.status,[null]);
    assert.deepEqual(view.draftStates,[[]]);
    assert.deepEqual(view.draftErrors,['']);
    assert.deepEqual(view.errors,[]);
  });
});

test('a new background refresh supersedes the old scope reads',async()=>{
  const view=fixture({holdAt:1});
  const old=view.refresh();
  await view.reached;
  await view.refresh();
  view.release('status');
  await old;
  assert.deepEqual(view.reads.map(read=>read.path),['status','status','media/snapshot','overview','status']);
  assert.ok(view.reads[0].signal?.aborted);
  const signal=view.reads[1].signal;
  assert.ok(signal&&!signal.aborted);
  assert.ok(view.reads.slice(1).every(read=>read.signal===signal));
  assert.deepEqual(view.status,[ready]);
  assert.deepEqual(view.errors,[]);
});

test('an active denial still hides the workbench and reports the error',async()=>{
  const view=fixture({denyAt:4});
  await view.refresh();
  assert.deepEqual(view.reads.map(read=>read.path),['status','media/snapshot','overview','status']);
  assert.deepEqual(view.status,[null]);
  assert.deepEqual(view.errors,['合成读取已拒绝。']);
});

test('hiding the homepage thought editor also stops its narrow topic read',async()=>{
  const view=fixture({holdAt:2,thoughtPopup:true});
  const refresh=view.refresh();
  await view.reached;
  view.hide();
  view.release('topic/snapshot');
  await refresh;
  assert.deepEqual(view.reads.map(read=>read.path),['status','topic/snapshot']);
  assert.ok(view.reads[1].signal?.aborted);
  assert.deepEqual(view.status,[null]);
  assert.deepEqual(view.errors,[]);
});

test('locking the assistant thought editor stops refresh and ignores an in-flight topic read',async()=>{
  const view=fixture({holdAt:2,assistantPopup:true});
  const active=view.refresh();
  await view.reached;
  view.lock();
  view.release('topic/snapshot');
  await active;
  await view.refresh();
  assert.deepEqual(view.reads.map(read=>read.path),['status','topic/snapshot']);
  assert.deepEqual(view.status,[]);
  assert.deepEqual(view.draftStates,[]);
  assert.deepEqual(view.errors,[]);
});

test('manual journal drafts appear only after the final owner check and are concealed on hide',async()=>{
  const view=fixture({holdAt:4,writeJournal:true});
  const input={
    id:'5443668b-e890-4ec5-91bc-7de0c61787a6',kind:'journal' as const,
    fields:{title:'',text:'Synthetic unfinished journal',occurredOn:null},
  };
  const own=retainJournalDraft(view.sessionStorage,scope,input);
  const foreignScope={...scope,spaceId:'another-space'};
  const foreign=retainJournalDraft(view.sessionStorage,foreignScope,{
    ...input,fields:{...input.fields,text:'Synthetic private draft from another space'},
  });
  const active=view.refresh();
  await view.reached;
  assert.deepEqual(view.reads.map(read=>read.path),['status','journal/snapshot','overview','status']);
  assert.deepEqual(view.draftStates,[]);
  view.release('status');
  await active;
  assert.deepEqual(view.draftStates,[[own]]);
  assert.deepEqual(view.status,[ready]);
  view.hide();
  assert.deepEqual(view.draftStates,[[own],[]]);
  assert.deepEqual(view.draftErrors,['','']);
  assert.deepEqual(view.status,[ready,null]);
  assert.deepEqual(view.invalidatedBindings,[scope]);
  assert.deepEqual(view.errors,[]);
  assert.deepEqual(listJournalDrafts(view.sessionStorage,scope),[own]);
  assert.deepEqual(listJournalDrafts(view.sessionStorage,foreignScope),[foreign]);
});
