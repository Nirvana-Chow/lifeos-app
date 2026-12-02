import {useMemo,useState} from 'react';
import {Button} from '../ui-review/ui/button';
import type {FinanceSnapshot,PersonalFinanceEntry} from './contracts';
import {formatFinanceAmount} from './domain';
import {projectAccountFlow,type TransferEdge} from './account-flow-model';
import s from './workbench.module.css';

type FlowActions={
 locked:boolean;
 onOpen:(entry:PersonalFinanceEntry,trigger:HTMLButtonElement)=>void;
};

function AccountTransfer({edge,currency,locked,onOpen}:FlowActions&{edge:TransferEdge;currency:FinanceSnapshot['summary']['currency']}){
 const [expanded,setExpanded]=useState(false);
 return <li>
  <details onToggle={event=>setExpanded(event.currentTarget.open)}>
   <summary className={s.flowEdge}>
    <span className={s.flowNode}>{edge.from}</span>
    <span aria-label="转至" className={s.flowArrow}>⟶</span>
    <span className={s.flowNode}>{edge.to}</span>
    <span className={s.flowAmount}>{currency} {formatFinanceAmount(edge.amountMinor.toString())} · {edge.entries.length} 笔流水</span>
   </summary>
   {expanded&&<ol className={s.flowRecords}>
    {edge.entries.map((entry,index)=><li key={entry.id}>
     <Button type="button" variant="ghost" className={s.flowRecord} disabled={locked}
      onClick={event=>onOpen(entry,event.currentTarget)}>
      第 {index+1} 笔 · {entry.fields.occurredOn} · {currency} {formatFinanceAmount(entry.fields.amountMinor)}{entry.fields.notes ? ` · ${entry.fields.notes}` : ''} · 查看原流水
     </Button>
    </li>)}
   </ol>}
  </details>
 </li>;
}

export function AccountFlowDiagram({snapshot,locked,onOpen}:FlowActions&{snapshot:FinanceSnapshot}){
 const [startOverride,setStart]=useState<string|null>(null);
 const [endOverride,setEnd]=useState<string|null>(null);
 const start=startOverride??snapshot.coverage.firstOccurredOn??'';
 const end=endOverride??snapshot.coverage.lastOccurredOn??'';
 const invalid=!start||!end||start>end;
 const flow=useMemo(()=>projectAccountFlow(snapshot,start,end),[snapshot,start,end]);

 return <section aria-label="账户间转账">
  <h3>账户间转账</h3>
  {snapshot.total===0?<p className={s.muted}>已读取流水中暂无账户间转账。</p>:<>
   <p className={s.muted}>手工流水 · {flow.currency} · 余额未知</p>
   <div className={`${s.filters} ${s.flowDates}`}>
    <label>转账图起始日期<input type="date" value={start} onChange={event=>setStart(event.target.value)}/></label>
    <label>转账图截止日期<input type="date" value={end} onChange={event=>setEnd(event.target.value)}/></label>
   </div>
   {invalid?<p role="status">请填写完整日期，起始日期须早于或等于截止日期。</p>:<>
    <p className={s.muted}>{start} 至 {end}（含首尾） · {flow.currency}</p>
    {flow.count===0?<p className={s.muted}>所选日期内暂无账户间转账。</p>:<>
     <p>已记录 {flow.count} 笔 · 转出与转入各 {flow.currency} {formatFinanceAmount(flow.totalMinor.toString())} · 不计入收入或支出</p>
     <ul className={s.flowEdges} aria-label="转账方向与原流水">
      {flow.edges.map(edge=><AccountTransfer key={JSON.stringify([edge.from,edge.to])} edge={edge}
       currency={flow.currency} locked={locked} onOpen={onOpen}/>)}
     </ul>
    </>}
    {flow.isolatedAccounts.length>0&&<>
     <p className={s.muted}>本期无转账的已记录账户</p>
     <ul className={s.flowAccounts}>{flow.isolatedAccounts.map(account=><li key={account} className={s.flowNode}>{account}</li>)}</ul>
    </>}
   </>}
  </>}
 </section>;
}
