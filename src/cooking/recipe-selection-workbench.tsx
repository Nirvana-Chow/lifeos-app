'use client';

import Link from 'next/link';
import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {useDeviceSessionActive} from '../session-duration/guard';
import {useOwnerPageVerification} from '../personal-candidate/privacy';
import {Button} from '../ui-review/ui/button';
import {sameCookingBinding,type CookingAccess} from './log-access';
import {clearRecipeSelection,freezeRecipeSelection,pendingRecipeSelection,readRecipeSelectionHistory,readRecipeSelections,RecipeSelectionError,RecipeSelectionRecoveryUnavailable,writeRecipeSelection,type PendingRecipeSelection} from './recipe-selection-client';
import type {RecipeSelection} from './recipe-selection-domain';
import styles from './workspace.module.css';

type View={recipeId:string|undefined;binding:CookingAccess;items:RecipeSelection[]};

export function RecipeSelections({recipeId}:{recipeId?:string}){
  const ownerVerified=useOwnerPageVerification();
  const deviceVerified=useDeviceSessionActive();
  const verified=ownerVerified===true&&deviceVerified;
  const scope=useRef<CookingAccess|null>(null);
  const operation=useRef<AbortController|null>(null);
  const [loaded,setView]=useState<View|null>(null);
  const view=loaded?.recipeId===recipeId?loaded:null;
  const [pending,setPending]=useState<{id:string;value:PendingRecipeSelection}|null>(null);
  const [history,setHistory]=useState<{id:string;items:RecipeSelection[];truncated:boolean}|null>(null);
  const [message,setMessage]=useState('');
  const [busy,setBusy]=useState(false);
  const [refresh,setRefresh]=useState(0);

  useLayoutEffect(()=>{
    if(!verified){
      operation.current?.abort();operation.current=null;
      setView(null);setHistory(null);setPending(null);setBusy(false);setMessage('');
    }
  },[verified]);

  useEffect(()=>{
    if(!verified)return;
    const read=new AbortController();operation.current=read;
    setBusy(true);setMessage('');
    void readRecipeSelections(recipeId,read.signal).then(value=>{
      if(read.signal.aborted)return;
      if(scope.current&&!sameCookingBinding(scope.current,value.binding))throw new RecipeSelectionError(403);
      scope.current=value.binding;
      setView({...value,recipeId});
      setHistory(null);
      const keys=recipeId?[recipeId]:value.items.map(item=>item.recipe.id);
      const unsaved=keys.map(id=>({id,value:pendingRecipeSelection(value.binding,id)})).find(item=>item.value!==null);
      setPending(unsaved?.value?{id:unsaved.id,value:unsaved.value}:null);
    }).catch(()=>{
      if(!read.signal.aborted){setView(null);setPending(null);setHistory(null);setMessage('暂时无法读取个人菜谱。');}
    }).finally(()=>{if(!read.signal.aborted){operation.current=null;setBusy(false);}});
    return()=>{operation.current?.abort();operation.current=null;};
  },[recipeId,refresh,verified]);

  async function select(id:string,item:RecipeSelection|undefined){
    if(!view||!view.binding.writable||operation.current||!verified||pending&&pending.id!==id)return;
    const value=pending?.value??freezeRecipeSelection(view.binding,!item?.selected,item?.revision??null);
    const binding=view.binding,request=new AbortController();operation.current=request;
    setPending({id,value});setBusy(true);setMessage('');
    try{
      const saved=await writeRecipeSelection(binding,id,value,request.signal);
      if(request.signal.aborted)return;
      clearRecipeSelection(binding,id,value);setPending(null);setHistory(null);
      setView(previous=>previous?{...previous,items:[saved.entry,...previous.items.filter(entry=>entry.recipe.id!==id)]}:null);
      setMessage(saved.changedSinceReceipt?'记录已变化，已显示当前状态。':saved.entry.selected?'已收藏菜谱。':'已移出收藏，可重新收藏。');
    }catch(error){
      if(request.signal.aborted)return;
      if(error instanceof RecipeSelectionRecoveryUnavailable){
        setMessage('本次收藏请求未发出。请恢复浏览器会话存储后重试。');
      }else if(error instanceof RecipeSelectionError&&[400,404,409].includes(error.status)){
        clearRecipeSelection(binding,id,value);setPending(null);
        setMessage('操作未确认，请重新读取当前状态。');
      }else{
        if(error instanceof RecipeSelectionError&&[401,403].includes(error.status)){setView(null);setHistory(null);}
        setMessage('保存结果未确认，请重试原请求。');
      }
    }finally{if(!request.signal.aborted){operation.current=null;setBusy(false);}}
  }

  async function showHistory(id:string){
    if(!view||operation.current||!verified)return;
    const request=new AbortController();operation.current=request;setBusy(true);setMessage('');
    try{
      const result=await readRecipeSelectionHistory(view.binding,id,request.signal);
      if(!request.signal.aborted)setHistory({id,...result});
    }catch(error){if(!request.signal.aborted){
      if(error instanceof RecipeSelectionError&&[401,403].includes(error.status)){setView(null);setHistory(null);}
      setMessage('暂时无法读取收藏历史。');
    }}finally{if(!request.signal.aborted){operation.current=null;setBusy(false);}}
  }

  if(!verified)return null;
  const controls=(id:string,item?:RecipeSelection)=><>
    {view?.binding.writable&&<Button type="button" variant="outline" disabled={busy||!!pending&&pending.id!==id} onClick={()=>void select(id,item)}>{pending?.id===id?'重试原收藏请求':item?.selected?'移出收藏':'收藏菜谱'}</Button>}
    {item&&<Button type="button" variant="ghost" disabled={busy} onClick={()=>history?.id===id?setHistory(null):void showHistory(id)}>{history?.id===id?'收起收藏历史':'查看收藏历史'}</Button>}
    {history?.id===id&&<ol aria-label="收藏历史">{history.items.map(entry=><li key={entry.revision}>{entry.selected?'已收藏':'移出收藏'} · 版本 {entry.revision}</li>)}{history.truncated&&<li>仅显示最近 100 个版本。</li>}</ol>}
  </>;
  const renderItem=(entry:RecipeSelection)=><li key={entry.id}>
    <Link href={'/personal/cooking/'+entry.recipe.id}>{entry.recipe.title}</Link>
    <p>{entry.recipe.platform} · {entry.recipe.version}</p>
    <a href={entry.recipe.sourceUrl} target="_blank" rel="noreferrer">收藏时的原菜谱</a>
    {entry.recipe.authorsUrl&&<a href={entry.recipe.authorsUrl} target="_blank" rel="noreferrer">原作者与修订记录</a>}
    {controls(entry.recipe.id,entry)}
  </li>;
  return <section aria-label="个人菜谱" className={styles.recipeSection}>
    {recipeId?<>
      <Link href="/personal/cooking/recipes" className={styles.recipeLink}>我的收藏</Link>
      {view&&controls(recipeId,view.items[0])}
    </>:<>
      <h2>我的收藏</h2>
      <Link href="/personal/cooking" className={styles.recipeLink}>浏览菜谱</Link>
      {view&&<>
        {view.items.some(entry=>entry.selected)?<ul className={styles.recipeList}>{view.items.filter(entry=>entry.selected).map(renderItem)}</ul>:<p>还没有收藏菜谱。</p>}
        {view.items.some(entry=>!entry.selected)&&<details>
          <summary>已移出的菜谱</summary>
          <ul className={styles.recipeList}>{view.items.filter(entry=>!entry.selected).map(renderItem)}</ul>
        </details>}
      </>}
    </>}
    {busy&&<p role="status">正在核对收藏…</p>}
    {message&&<p role="status">{message}</p>}
    {message&&!busy&&(!view||message.includes('重新读取'))&&<Button type="button" variant="ghost" onClick={()=>setRefresh(value=>value+1)}>重新读取</Button>}
  </section>;
}
