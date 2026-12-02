'use client';

import {useEffect,useLayoutEffect,useRef,useState,type RefObject} from 'react';
import {makePersonalCommand,PersonalMutationSession,type PersonalBinding,type PersonalState} from '../personal-candidate/client';
import {ownerRecord} from '../personal-candidate/record-model';
import {useOwnerPageVerification} from '../personal-candidate/privacy';
import {useDeviceSessionActive} from '../session-duration/guard';
import type {PublicEntry} from '../platform/contracts';
import {Button} from '../ui-review/ui/button';
import {Input} from '../ui-review/ui/input';
import {Dialog,DialogContent,DialogDescription,DialogTitle} from '../ui-review/ui/dialog';
import {LifeOSWorkspace} from '../ui-review/workspace';
import {articleAttributionLabels,normalizeArticleFields,type ArticleFields,type ArticlePersonal} from './domain';
import s from './workspace.module.css';

type Access=PersonalBinding&{writable:boolean};
type Editor={baseline:PublicEntry|null;fields:ArticleFields;initial:string;needsVersionReview?:true};
type Reading={entry:PublicEntry;history:PublicEntry[];truncated:boolean};

const present=(record:PublicEntry):ArticleFields=>{
  const {draft}=record;
  if(!('text' in draft))throw Error('文章内容无法核对。');
  return normalizeArticleFields({title:draft.title,text:draft.text,occurredOn:draft.occurredOn,personal:draft.personal});
};
const newFields=():ArticleFields=>({
  title:'',text:'',occurredOn:null,
  personal:{type:'article',schemaVersion:1,author:null,attribution:'original',sourceURL:null},
});
const articleAutosaveDelayMs=1200;
const sameScope=(a:PersonalBinding,b:PersonalBinding)=>a.ownerId===b.ownerId&&a.spaceId===b.spaceId;

class ArticleAccessError extends Error {}

async function read<T>(path:string,signal?:AbortSignal):Promise<T>{
  const response=await fetch('/api/platform/personal/'+path,{credentials:'same-origin',cache:'no-store',signal});
  if(response.status===401||response.status===403)throw new ArticleAccessError('本人会话已失效。');
  if(response.status===404){
    const problem=await response.json().catch(()=>null);
    if(problem?.error?.code==='PERSONAL_MODULE_UNAVAILABLE')throw new ArticleAccessError('文章模块尚未开放。');
  }
  if(!response.ok)throw Error('暂时无法读取文章，请重试。');
  return response.json() as Promise<T>;
}
async function checkAccess(signal?:AbortSignal):Promise<Access>{
  const value=await read<{scope?:string;ownerId?:string;spaceId?:string;articleEnabled?:boolean;storageVerified?:boolean;writable?:boolean}>('status',signal);
  if(value.scope!=='personal-manual-candidate'||typeof value.ownerId!=='string'||typeof value.spaceId!=='string'||!value.storageVerified)throw Error('本人空间尚未核对。');
  if(value.articleEnabled!==true)throw new ArticleAccessError('文章模块尚未开放。');
  return {ownerId:value.ownerId,spaceId:value.spaceId,writable:value.writable===true};
}
function errorText(error:unknown){
  return error instanceof Error?error.message:'操作未完成，请重试。';
}

function ArticleReader({reading,canEdit,onEdit}:{reading:Reading;canEdit:boolean;onEdit:()=>void}){
  const [selected,setSelected]=useState<number|null>(null);
  const item=reading.history.find(version=>version.revision===selected)??reading.entry;
  const current=item.revision===reading.entry.revision;
  const article=present(item);
  return <article className={s.reader} aria-label={article.title}>
    <header className={s.heading}>
      <h2>{article.title}</h2>
      {current&&canEdit&&<Button type="button" variant="outline" onClick={onEdit}>编辑文章</Button>}
    </header>
    <div className={s.meta}>
      {!current&&<span>历史版本 {item.revision}（只读）</span>}
      {article.personal.author&&<span>{article.personal.author}</span>}
      <span>{articleAttributionLabels[article.personal.attribution]}</span>
      {article.occurredOn&&<time dateTime={article.occurredOn}>{article.occurredOn}</time>}
      {article.personal.sourceURL&&<a href={article.personal.sourceURL} target="_blank" rel="noopener noreferrer">打开原文</a>}
    </div>
    <div className={s.prose}>{article.text}</div>
    {reading.history.length>0&&<details className={s.history}>
      <summary>版本历史</summary>
      <ul>{reading.history.map(row=><li key={row.revision}>
        <Button type="button" variant="ghost" aria-pressed={item.revision===row.revision} onClick={()=>setSelected(row.revision)}>
          {row.revision===reading.entry.revision?'当前版本':'版本'} {row.revision}
        </Button>
      </li>)}</ul>
      {reading.truncated&&<p>这里只显示最近的版本。</p>}
    </details>}
  </article>;
}

export function ArticleWorkspace({embedded=false,navigationGuard}:{embedded?:boolean;navigationGuard?:RefObject<(()=>boolean)|null>}={}){
  const ownerVerified=useOwnerPageVerification();
  const deviceSessionActive=useDeviceSessionActive();
  const verified=ownerVerified===true&&deviceSessionActive;
  const verifiedRef=useRef(verified);
  const binding=useRef<Access|null>(null);
  const session=useRef<PersonalMutationSession|null>(null);
  const draftCache=useRef<{owner:PersonalBinding;editor:Editor}|null>(null);
  const request=useRef<AbortController|null>(null);
  const preflight=useRef<AbortController|null>(null);
  const submitting=useRef(false);
  const composing=useRef(false);
  const autosaveTimer=useRef<number|undefined>(undefined);
  const bodyInput=useRef<HTMLTextAreaElement>(null);
  const bodySelection=useRef<{entryId:string;start:number;end:number;direction:'forward'|'backward'|'none'}|null>(null);
  const [autosave,setAutosave]=useState(false);
  const [autosaveNotice,setAutosaveNotice]=useState('');
  const dialogRoot=useRef<HTMLDivElement>(null);
  const [access,setAccess]=useState<Access|null>(null);
  const [items,setItems]=useState<PublicEntry[]>([]);
  const [reading,setReading]=useState<Reading|null>(null);
  const [editor,setEditor]=useState<Editor|null>(null);
  const [latest,setLatest]=useState<PublicEntry|null>(null);
  const editorRef=useRef(editor);
  editorRef.current=editor;
  const [mutation,setMutation]=useState<PersonalState|null>(null);
  const [loading,setLoading]=useState(true);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const [retryLoad,setRetryLoad]=useState(0);
  const blocked=busy||mutation?.phase==='saving'||mutation?.phase==='uncertain';
  const dirty=!!editor&&JSON.stringify(editor.fields)!==editor.initial;

  useLayoutEffect(()=>{verifiedRef.current=verified;},[verified]);
  useEffect(()=>{
    if(!verified)return;
    let unsubscribe:(()=>void)|undefined;
    const controller=new AbortController();
    setLoading(true);
    setError('');
    void (async()=>{
      try{
        const before=await checkAccess(controller.signal);
        const index=await read<{items:unknown[];total:number;truncated:boolean}>('article/snapshot',controller.signal);
        const after=await checkAccess(controller.signal);
        if(!sameScope(before,after)||index.truncated!==false||index.total!==index.items.length)throw Error('无法核对文章列表。');
        if(controller.signal.aborted||!verifiedRef.current)return;
        const entries=index.items.map(item=>ownerRecord(item,'article',after.spaceId));
        const active=new PersonalMutationSession({
          binding:{ownerId:after.ownerId,spaceId:after.spaceId},storage:window.localStorage,verifyReadback:true,
          assertBinding:()=>verifiedRef.current&&binding.current!==null&&sameScope(binding.current,after),
          onAuthorizationLost:()=>conceal('本人会话或写入权限已变化，请重新核对。'),
        });
        binding.current=after;
        session.current=active;
        unsubscribe=active.subscribe(()=>setMutation(active.getSnapshot()));
        setMutation(active.getSnapshot());
        setAccess(after);
        setItems(entries);
        const cached=draftCache.current;
        draftCache.current=null;
        if(cached&&sameScope(cached.owner,after))setEditor(cached.editor);
      }catch(error){if(!controller.signal.aborted)setError(errorText(error));}
      finally{if(!controller.signal.aborted)setLoading(false);}
    })();
    return()=>{
      resetAutosave();
      controller.abort();
      request.current?.abort();
      preflight.current?.abort();
      if(binding.current&&editorRef.current)draftCache.current={owner:binding.current,editor:editorRef.current};
      binding.current=null;
      unsubscribe?.();
      session.current?.invalidateBinding();
      session.current=null;
      setAccess(null);setItems([]);setReading(null);setEditor(null);setLatest(null);setMutation(null);setBusy(false);setNotice('');
    };
  },[verified,retryLoad]);

  useEffect(()=>{
    const warn=(event:BeforeUnloadEvent)=>{
      if(dirty||submitting.current||session.current?.getSnapshot().phase==='uncertain'){event.preventDefault();event.returnValue='';}
    };
    window.addEventListener('beforeunload',warn);
    return()=>window.removeEventListener('beforeunload',warn);
  },[dirty]);

  function cancelAutosave(){window.clearTimeout(autosaveTimer.current);autosaveTimer.current=undefined;}
  function resetAutosave(){
    cancelAutosave();composing.current=false;bodySelection.current=null;
    setAutosave(false);setAutosaveNotice('');
  }
  function discardEditor(){resetAutosave();setEditor(null);}
  function conceal(message:string){
    resetAutosave();
    if(binding.current&&editorRef.current)draftCache.current={owner:binding.current,editor:editorRef.current};
    binding.current=null;
    request.current?.abort();
    preflight.current?.abort();
    session.current?.invalidateBinding();
    session.current=null;
    setAccess(null);setItems([]);setReading(null);setEditor(null);setLatest(null);setMutation(null);setBusy(false);setNotice('');
    setError(message);
  }
  function updateWriteAccess(after:Access){
    if(binding.current?.writable===after.writable)return;
    binding.current=after;
    setAccess(after);
  }

  function mayLeave(){
    if(submitting.current||(dirty&&!window.confirm('放弃尚未保存的修改？')))return false;
    cancelAutosave();
    return true;
  }
  useLayoutEffect(()=>{
    if(!navigationGuard)return;
    const guard=()=>session.current?.getSnapshot().phase!=='uncertain'&&mayLeave();
    navigationGuard.current=guard;
    return()=>{if(navigationGuard.current===guard)navigationGuard.current=null;};
  });
  function edit(baseline:PublicEntry|null){
    resetAutosave();
    const fields=baseline?present(baseline):newFields();
    session.current?.cancel();
    setError('');
    setNotice('');
    setLatest(null);
    setEditor({baseline,fields,initial:JSON.stringify(fields)});
  }
  async function open(id:string){
    const owner=binding.current;
    if(!owner||!verifiedRef.current)return;
    request.current?.abort();
    const controller=new AbortController();
    request.current=controller;
    setError('');
    try{
      const [current,versions]=await Promise.all([
        read<{entry:unknown}>('article/'+id,controller.signal),
        read<{items:unknown[];truncated:boolean}>('article/'+id+'/history',controller.signal),
      ]);
      const after=await checkAccess(controller.signal);
      if(controller.signal.aborted||!verifiedRef.current||!binding.current)return;
      if(!sameScope(owner,after)||!sameScope(binding.current,after))throw new ArticleAccessError('本人空间已变化。');
      updateWriteAccess(after);
      const entry=ownerRecord(current.entry,'article',after.spaceId);
      const history=versions.items.map(row=>ownerRecord(row,'article',after.spaceId));
      if(entry.id!==id||history[0]?.revision!==entry.revision||history.some(row=>row.id!==id||row.source.id!==entry.source.id))throw Error('文章版本已更新，请重新打开。');
      setReading({entry,history,truncated:versions.truncated===true});
    }catch(error){
      if(!controller.signal.aborted){
        if(error instanceof ArticleAccessError)conceal(error.message);
        else setError(errorText(error));
      }
    }
  }
  async function readLatest(){
    const owner=binding.current, baseline=editor?.baseline;
    if(!owner||!verifiedRef.current||!baseline||!editor.needsVersionReview||submitting.current)return;
    request.current?.abort();
    const controller=new AbortController();
    request.current=controller;
    submitting.current=true;
    setBusy(true);
    setError('');
    setLatest(null);
    try{
      const {entry}=await read<{entry:unknown}>('article/'+baseline.id,controller.signal);
      const after=await checkAccess(controller.signal);
      if(controller.signal.aborted||!verifiedRef.current||!binding.current)return;
      if(!sameScope(owner,after)||!sameScope(binding.current,after))throw new ArticleAccessError('本人空间已变化。');
      updateWriteAccess(after);
      const current=ownerRecord(entry,'article',after.spaceId);
      if(current.id!==baseline.id||current.source.id!==baseline.source.id||current.revision<=baseline.revision)
        throw Error('无法核对文章的更新版本。');
      setLatest(current);
    }catch(error){
      if(!controller.signal.aborted){
        if(error instanceof ArticleAccessError)conceal(error.message);
        else setError(errorText(error));
      }
    }finally{
      submitting.current=false;
      if(!controller.signal.aborted)setBusy(false);
    }
  }

  function confirmVersion(){
    if(!latest||!editor?.needsVersionReview||blocked||!access?.writable)return;
    const {needsVersionReview:_,...draft}=editor;
    setEditor({...draft,baseline:latest});
    session.current?.cancel();
    setLatest(null);
    setError('');
  }

  async function save(mode:'manual'|'retry'|'autosave'='manual'){
    cancelAutosave();
    const active=session.current, owner=binding.current;
    const retry=mode==='retry', automatic=mode==='autosave';
    if(!active||!owner?.writable||!verifiedRef.current||submitting.current||(!retry&&(!editor||editor.needsVersionReview)))return;
    if(automatic&&(!editor?.baseline||editorRef.current!==editor||composing.current||document.visibilityState!=='visible'||
      ['saving','uncertain','rejected'].includes(active.getSnapshot().phase)))return;
    const input=bodyInput.current;
    const selection=automatic&&editor?.baseline&&input&&document.activeElement===input
      ?{entryId:editor.baseline.id,start:input.selectionStart,end:input.selectionEnd,direction:input.selectionDirection}:null;
    submitting.current=true;
    setBusy(true);
    setError('');
    setNotice('');
    setAutosaveNotice('');
    const controller=new AbortController();
    preflight.current=controller;
    try{
      const after=await checkAccess(controller.signal);
      if(!verifiedRef.current||session.current!==active)return;
      if(!sameScope(owner,after)||!after.writable)throw new ArticleAccessError('本人会话或写入权限已变化。');
      if(retry){
        if(active.getSnapshot().pending?.type!=='article')return;
        await active.retry(true);
      }else if(editor){
        if(automatic&&(editorRef.current!==editor||document.visibilityState!=='visible'||composing.current))return;
        const command=makePersonalCommand({ownerId:owner.ownerId,spaceId:owner.spaceId},'article',editor.baseline?.id??null,editor.fields,crypto.randomUUID(),true,editor.baseline?.revision);
        await active.submit(command,true);
      }
      if(!verifiedRef.current||session.current!==active)return;
      const result=active.getSnapshot();
      if(result.phase==='rejected'&&result.articleRevisionConflict){
        setLatest(null);
        setEditor(current=>current?{...current,needsVersionReview:true}:null);
      }
      if(result.phase!=='saved'||!result.saved){
        if(automatic)resetAutosave();
        return;
      }
      const saved=result.saved, entry=result.observed??saved;
      setItems(current=>[entry,...current.filter(row=>row.id!==entry.id)]);
      if(automatic){
        const newer=entry.revision>saved.revision;
        const fields=present(saved);
        if(newer)resetAutosave();
        else bodySelection.current=selection;
        setEditor({baseline:saved,fields,initial:JSON.stringify(fields),...(newer?{needsVersionReview:true as const}:{})});
        setLatest(newer?entry:null);
        setAutosaveNotice(newer?'已自动保存，请核对随后更新的版本。':'文章已自动保存。');
        await open(entry.id);
        return;
      }
      discardEditor();
      setLatest(null);
      setNotice(entry.revision===result.saved.revision?'文章已保存。':'文章已保存，之后有新的修改。');
      await open(entry.id);
    }catch(error){
      if(verifiedRef.current&&session.current===active){
        if(automatic)resetAutosave();
        if(error instanceof ArticleAccessError)conceal(error.message);
        else setError(errorText(error));
      }
    }
    finally{
      preflight.current=null;
      submitting.current=false;
      if(verifiedRef.current&&session.current===active)setBusy(false);
    }
  }

  useEffect(()=>{
    if(!autosave||!verified||!access?.writable||!editor?.baseline||editor.needsVersionReview||
      blocked||mutation?.phase==='rejected'||composing.current)return;
    const saved=present(editor.baseline);
    const text=editor.fields.text;
    if(!text.trim()||text.includes('\0')||text===saved.text||
      JSON.stringify({...editor.fields,text:saved.text})!==JSON.stringify(saved))return;
    autosaveTimer.current=window.setTimeout(()=>void save('autosave'),articleAutosaveDelayMs);
    return cancelAutosave;
  },[access,autosave,blocked,editor,mutation?.phase,verified]);

  useEffect(()=>{
    const selection=bodySelection.current, input=bodyInput.current;
    if(blocked||!selection||!input)return;
    bodySelection.current=null;
    const focus=document.activeElement;
    if(editor?.baseline?.id!==selection.entryId||
      (focus!==document.body&&!input.closest('[role="dialog"]')?.contains(focus)))return;
    input.focus({preventScroll:true});
    input.setSelectionRange(selection.start,selection.end,selection.direction);
  },[blocked,editor]);

  const canEdit=verified&&access?.writable===true&&!blocked;
  const latestFields=latest?present(latest):null;
  const recovery=mutation?.phase==='uncertain'&&mutation.pending?.type==='article'&&access?.writable&&
    <Button type="button" variant="outline" disabled={busy} onClick={()=>void save('retry')}>重试原保存请求</Button>;
  const content=<div ref={dialogRoot} className={s.page}>
    <div className={s.heading}>{embedded?<h2>长文笔记</h2>:<h1>文章</h1>}<Button type="button" disabled={!canEdit} onClick={()=>edit(null)}>新建文章</Button></div>
    {loading&&<p role="status">正在读取文章…</p>}
    {notice&&<p role="status">{notice}</p>}
    {!editor&&error&&<div className={s.feedback}><p role="alert">{error}</p>{!access&&<Button variant="outline" onClick={()=>setRetryLoad(value=>value+1)}>重新核对</Button>}</div>}
    {!editor&&mutation?.error&&<p role="alert">{mutation.error}</p>}
    {!editor&&recovery}
    {access&&<div className={s.columns}>
      <section className={s.index} aria-label="文章列表">
        {items.length===0&&<p>还没有文章。</p>}
        <ul>{items.map(entry=><li key={entry.id}><Button type="button" variant="ghost" onClick={()=>void open(entry.id)} aria-pressed={reading?.entry.id===entry.id}>{'title' in entry.draft?entry.draft.title:''}</Button></li>)}</ul>
      </section>
      {reading&&<ArticleReader key={reading.entry.id+':'+reading.entry.revision} reading={reading} canEdit={canEdit} onEdit={()=>edit(reading.entry)}/>}
    </div>}
    {editor&&<Dialog open onOpenChange={open=>{if(!open&&!blocked&&mayLeave())discardEditor();}}>
      <DialogContent className={s.dialog} container={dialogRoot.current} showCloseButton={!blocked}>
        <DialogTitle>{editor.baseline?'编辑文章':'新建文章'}</DialogTitle>
        <DialogDescription>请填写作者或原文链接，方便日后查阅。</DialogDescription>
        <form onSubmit={event=>{event.preventDefault();void save();}}>
          <fieldset disabled={blocked||!access?.writable} className={s.form}>
            <label>标题<Input required maxLength={240} value={editor.fields.title} onChange={event=>setEditor({...editor,fields:{...editor.fields,title:event.target.value}})}/></label>
            {editor.baseline&&<div>
              <Button type="button" variant="outline" aria-pressed={autosave} disabled={editor.needsVersionReview}
                onClick={()=>{cancelAutosave();setAutosave(!autosave);setAutosaveNotice('');}}>本篇自动保存</Button>
              <p>仅在本次编辑自动保存正文。标题、来源及日期请手动保存。</p>
            </div>}
            <label>正文<textarea ref={bodyInput} onCompositionStart={()=>{cancelAutosave();composing.current=true;}}
              onCompositionEnd={event=>{composing.current=false;setEditor({...editor,fields:{...editor.fields,text:event.currentTarget.value}});}}
              aria-label="正文" required rows={8} maxLength={16384} value={editor.fields.text} onChange={event=>setEditor({...editor,fields:{...editor.fields,text:event.target.value}})}/></label>
            <label>作者<Input maxLength={240} value={editor.fields.personal.author??''} onChange={event=>setEditor({...editor,fields:{...editor.fields,personal:{...editor.fields.personal,author:event.target.value||null}}})}/></label>
            <label>原文链接<Input type="url" maxLength={2048} value={editor.fields.personal.sourceURL??''} onChange={event=>setEditor({...editor,fields:{...editor.fields,personal:{...editor.fields.personal,sourceURL:event.target.value||null}}})}/></label>
            <label>内容归属<select value={editor.fields.personal.attribution} onChange={event=>setEditor({...editor,fields:{...editor.fields,personal:{...editor.fields.personal,attribution:event.target.value as ArticlePersonal['attribution']}}})}>
              {Object.entries(articleAttributionLabels).map(([value,label])=><option key={value} value={value}>{label}</option>)}
            </select></label>
            <label>文章日期<Input type="date" value={editor.fields.occurredOn??''} onChange={event=>setEditor({...editor,fields:{...editor.fields,occurredOn:event.target.value||null}})}/></label>
            <div className={s.actions}>
              <Button variant="outline" type="button" onClick={()=>{if(mayLeave())discardEditor();}}>取消</Button>
              <Button type="submit" disabled={editor.needsVersionReview}>保存文章</Button>
            </div>
          </fieldset>
        </form>
        {autosaveNotice&&!dirty&&<p role="status">{autosaveNotice}</p>}
        {(error||mutation?.error)&&<p role="alert">{error||mutation?.error}</p>}
        {editor.needsVersionReview&&<div className={s.conflict}>
          <p>草稿已保留。请核对最新版本后继续编辑。</p>
          <div>
            <Button type="button" variant="outline" disabled={blocked} onClick={()=>void readLatest()}>读取最新版本</Button>
          </div>
          {latest&&latestFields&&<section aria-label="最新保存版本" className={s.comparison}>
            <h3>最新保存版本 · {latest.revision}</h3>
            <p>{latestFields.title}</p>
            <div className={s.meta}>
              <span>{articleAttributionLabels[latestFields.personal.attribution]}</span>
              {latestFields.personal.author&&<span>{latestFields.personal.author}</span>}
              {latestFields.occurredOn&&<time dateTime={latestFields.occurredOn}>{latestFields.occurredOn}</time>}
              {latestFields.personal.sourceURL&&<span>{latestFields.personal.sourceURL}</span>}
            </div>
            <div className={s.prose}>{latestFields.text}</div>
            <div>
              <Button type="button" variant="outline" disabled={blocked||!access?.writable} onClick={confirmVersion}>
                确认以版本 {latest.revision} 继续编辑
              </Button>
            </div>
          </section>}
        </div>}
        {recovery}
      </DialogContent>
    </Dialog>}
  </div>;
  if(embedded)return content;
  return <LifeOSWorkspace desktopNavigation state={{status:'unknown'}} access={{authenticated:true,writable:null,loginAllowed:true}}
    contentPage={{wide:true,title:'文章',content}} onBeforeNavigate={mayLeave}/>;
}
