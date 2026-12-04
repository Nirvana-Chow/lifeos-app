'use client';

import {useEffect, useLayoutEffect, useRef, useState} from 'react';
import {
  matchesNamedTopicApprovalCommand, namedTopicApprovalChangeSchema, readNamedTopicApprovalResult,
  type NamedTopicApprovalChange, type NamedTopicApprovalRead, type NamedTopicApprovalResult,
} from '../agent-api/named-todo-topic-management-contract';
import {namedTodoTopicOperations, type NamedTodoTopicOperation} from '../agent-api/named-todo-topics';
import {Button} from '../ui-review/ui/button';
import {Dialog, DialogContent, DialogDescription, DialogTitle} from '../ui-review/ui/dialog';
import {useOwnerPageVerification} from './privacy';
import styles from './account-api-keys.module.css';

const labels: Record<NamedTodoTopicOperation, string> = {
  createTodoWithTopicNames: '新建待办时按名称匹配或创建标签',
  updateTodoWithTopicNames: '编辑待办时按名称匹配或创建标签',
};
const rejected: Record<number,string> = {400:'INVALID_KEY_REQUEST',401:'AUTH_REQUIRED',403:'ACCESS_DENIED',404:'NOT_FOUND',409:'KEY_CONFLICT'};
const options = {credentials:'same-origin', cache:'no-store', redirect:'error'} as const;
type Approval = NamedTopicApprovalResult['approval'];
type Grant = {id: string; name: string; status: string};

function pathFor({id, operationId}: NamedTopicApprovalRead) {
  return '/api/platform/account/api-keys/'+encodeURIComponent(id)+'/named-todo-topics/'+operationId;
}

async function readApproval(input: NamedTopicApprovalRead, signal: AbortSignal) {
  const query = input.commandId ? '?commandId='+encodeURIComponent(input.commandId) : '';
  const response = await fetch(pathFor(input)+query, {...options,signal});
  if (!response.ok) throw Error('Could not read named label approval');
  const result = readNamedTopicApprovalResult(input,await response.json());
  signal.throwIfAborted();
  if (!result) throw Error('Named label approval result did not match');
  return result;
}

function readSavedCommand(storageKey: string, grantId: string) {
  const saved=sessionStorage.getItem(storageKey);
  if (!saved) return null;
  const command=namedTopicApprovalChangeSchema.parse(JSON.parse(saved));
  if (command.id!==grantId) throw Error('Grant changed');
  return command;
}

export function NamedTodoTopicPermissions({grant, disabled, onLock}: {grant: Grant; disabled: boolean; onLock: (locked: boolean)=>void}) {
  const ownerActive = useOwnerPageVerification() !== false;
  const active = useRef(ownerActive);
  const request = useRef<AbortController|null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const focusFallback = useRef<HTMLElement|null>(null);
  const ownsLock = useRef(false);
  const storageKey = 'lifeos:named-todo-topic-approval:'+grant.id;
  const [open,setOpen] = useState(false);
  const [busy,setBusy] = useState(false);
  const [approvals,setApprovals] = useState<Approval[]>([]);
  const [choice,setChoice] = useState<Approval|null>(null);
  const [pending,setPending] = useState<NamedTopicApprovalChange|null>(null);
  const [hasSavedCommand,setHasSavedCommand] = useState(false);
  const [retryAllowed,setRetryAllowed] = useState(false);
  const [message,setMessage] = useState('');

  useLayoutEffect(()=>{
    active.current=ownerActive;
    if (!ownerActive) {
      setOpen(false);
      setBusy(false);
      setApprovals([]);
      setChoice(null);
      setPending(null);
    }
    return ()=>{
      active.current=false;
      request.current?.abort();
      request.current=null;
      if (ownsLock.current) {ownsLock.current=false; onLock(false);}
    };
  },[ownerActive,onLock]);

  useEffect(()=>{
    if (!ownerActive || grant.status==='active') return;
    try {setHasSavedCommand(readSavedCommand(storageKey,grant.id)!==null);}
    catch {setHasSavedCommand(false);}
  },[grant.id,grant.status,ownerActive,storageKey]);

  function close() {
    if (request.current) return;
    setOpen(false);
    setChoice(null);
    if (ownsLock.current) {ownsLock.current=false; onLock(false);}
  }

  async function run(action: (signal:AbortSignal)=>Promise<void>, failure: string) {
    if (!active.current || request.current) return;
    const controller=new AbortController();
    request.current=controller;
    setBusy(true);
    const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(10_000)]);
    try {await action(signal);}
    catch {if (!controller.signal.aborted) setMessage(failure);}
    finally {
      if (request.current===controller) {request.current=null; setBusy(false);}
    }
  }

  async function loadApprovals(signal: AbortSignal) {
    const results=await Promise.all(namedTodoTopicOperations.map(({id:operationId})=>readApproval({id:grant.id,operationId},signal)));
    signal.throwIfAborted();
    setApprovals(results.map(result=>result.approval));
  }

  function openPermission() {
    if (!active.current || disabled) return;
    focusFallback.current=trigger.current?.closest('li')?.querySelector('[data-grant-name]')??null;
    ownsLock.current=true;
    onLock(true);
    setOpen(true);
    setChoice(null);
    setPending(null);
    setApprovals([]);
    setRetryAllowed(false);
    setMessage('');
    try {
      const command=readSavedCommand(storageKey,grant.id);
      if (command) {
        setPending(command);
        setMessage('上次变更结果待核对。');
        return;
      }
    } catch {
      setMessage('读取本机恢复记录失败。请关闭后重试。');
      return;
    }
    void run(loadApprovals,'暂时无法读取标签权限。请关闭后重试。');
  }

  async function verify(command: NamedTopicApprovalChange, signal: AbortSignal) {
    setRetryAllowed(false);
    const result=await readApproval(command,signal);
    const {approval,receipt}=result;
    if (!matchesNamedTopicApprovalCommand(command,receipt)) {
      setRetryAllowed(receipt===null && approval.grantDigest===command.expectedGrantDigest && approval.revision===command.expectedApprovalRevision);
      setMessage('还无法确认这笔变更，已保留原请求。');
      return;
    }
    sessionStorage.removeItem(storageKey);
    setPending(null);
    setHasSavedCommand(false);
    setApprovals(current=>current.map(item=>item.operationId===approval.operationId?approval:item));
    const confirmed=approval.revision===receipt?.revision?'已核对本次变更。':'已核对本次变更。当前权限后来已有变化。';
    setMessage(confirmed);
    try {await loadApprovals(signal);}
    catch {if (!signal.aborted) setMessage(confirmed+'请重新打开查看全部权限。');}
  }

  function send(command: NamedTopicApprovalChange, firstSend: boolean) {
    void run(async signal=>{
      setMessage('正在提交并核对…');
      setRetryAllowed(false);
      const {id,operationId,...body}=command;
      const response=await fetch(pathFor({id,operationId}),{...options,signal,method:'PATCH',
        headers:{'content-type':'application/json'},body:JSON.stringify(body)});
      signal.throwIfAborted();
      if (!response.ok) {
        const error=await response.json();
        signal.throwIfAborted();
        if (!firstSend || !Object.hasOwn(rejected,response.status) || error?.error!==rejected[response.status]) throw Error('Unverified rejection');
        sessionStorage.removeItem(storageKey);
        setPending(null);
        setApprovals([]);
        setMessage(response.status===409?'权限已变化，未保存。请重新打开核对。':'变更未保存。请核对本人登录和原权限。');
        return;
      }
      await verify(command,signal);
    },'结果暂未确认，已保留原请求。');
  }

  function confirm() {
    if (!active.current || !choice || pending || request.current || grant.status!=='active') return;
    try {
      const command=namedTopicApprovalChangeSchema.parse({id:grant.id,operationId:choice.operationId,
        commandId:crypto.randomUUID(),approved:!choice.approved,confirmed:true,
        expectedGrantDigest:choice.grantDigest,expectedApprovalRevision:choice.revision});
      sessionStorage.setItem(storageKey,JSON.stringify(command));
      setPending(command);
      setChoice(null);
      send(command,true);
    } catch {setMessage('无法保留恢复信息，变更未提交。');}
  }

  return <>
    {(grant.status==='active' || hasSavedCommand || open) &&
      <Button ref={trigger} type="button" variant="outline" disabled={disabled} aria-label={'标签权限 '+grant.name}
        onClick={openPermission}>{grant.status==='active'?'标签权限':'核对标签权限'}</Button>}
    {ownerActive && <Dialog open={open} onOpenChange={value=>{if (!value) close();}}>
      <DialogContent className={styles.keyDialog} aria-busy={busy} showCloseButton={false}
        onCloseAutoFocus={event=>{event.preventDefault();requestAnimationFrame(()=>(trigger.current??focusFallback.current)?.focus());}}
        onEscapeKeyDown={event=>{if (request.current) event.preventDefault();}}
        onPointerDownOutside={event=>{if (request.current) event.preventDefault();}}>
        <DialogTitle>待办标签权限 · {grant.name}</DialogTitle>
        <DialogDescription>逐项批准给这把密钥。执行仍需原待办和标签权限，并确认每次按名称提交的变更。</DialogDescription>
        {busy && !message && <p>正在读取权限…</p>}
        {!pending && !choice && <ul className={styles.list}>
          {approvals.map(approval=><li className={styles.grant} key={approval.operationId}>
            <span>{labels[approval.operationId]} · {approval.approved?'已批准':'未批准'}</span>
            {grant.status==='active' && <Button type="button" variant="outline" disabled={busy}
              aria-label={`${approval.approved?'撤回':'批准'} ${labels[approval.operationId]}`}
              onClick={()=>setChoice(approval)}>{approval.approved?'撤回':'批准'}</Button>}
          </li>)}
        </ul>}
        {choice && <p>{choice.approved?'撤回':'批准'}「{labels[choice.operationId]}」？</p>}
        {pending && <p>待核对：{pending.approved?'批准':'撤回'}「{labels[pending.operationId]}」。</p>}
        <p role="status" aria-live="polite">{message}</p>
        <div className={styles.actions}>
          {choice && <><Button type="button" disabled={busy} onClick={confirm}>确认{choice.approved?'撤回':'批准'}</Button>
            <Button type="button" variant="outline" onClick={()=>setChoice(null)}>返回</Button></>}
          {pending && <Button type="button" disabled={busy} onClick={()=>void run(signal=>verify(pending,signal),'暂时无法核对，已保留原请求。')}>核对原请求</Button>}
          {pending && retryAllowed && <Button type="button" variant="outline" disabled={busy || grant.status!=='active'}
            onClick={()=>send(pending,false)}>重新发送原请求</Button>}
          <Button type="button" variant="outline" disabled={busy} onClick={close}>关闭</Button>
        </div>
      </DialogContent>
    </Dialog>}
  </>;
}
