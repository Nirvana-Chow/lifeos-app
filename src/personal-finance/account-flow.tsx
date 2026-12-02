import {useMemo,useState,type ReactNode} from 'react';
import {Button} from '../ui-review/ui/button';
import type {FinanceSnapshot,PersonalFinanceEntry} from './contracts';
import {financeKindLabels,formatFinanceAmount} from './domain';
import {projectAccountFlow,type TransferEdge} from './account-flow-model';
import {RecordedFlowDiagram} from './recorded-flow';
import s from './workbench.module.css';

type FlowActions={
 locked:boolean;
 onOpen:(entry:PersonalFinanceEntry,trigger:HTMLButtonElement)=>void;
};

const sourcePageSize=50;
const unassignedAccount='@unassigned';
type FlowSourcesProps=FlowActions&{
 label:ReactNode;
 summaryClass?:string;
 entries:readonly PersonalFinanceEntry[];
};

function FlowSources({label,summaryClass,entries,locked,onOpen}:FlowSourcesProps){
 const [expanded,setExpanded]=useState(false);
 const [limit,setLimit]=useState(sourcePageSize);
 return <details onToggle={event=>setExpanded(event.currentTarget.open)}>
  <summary className={summaryClass}>{label}</summary>
  {expanded&&<>
   <ol className={s.flowRecords}>
    {entries.slice(0,limit).map((entry,index)=><li key={entry.id}>
     <Button type="button" variant="ghost" className={s.flowRecord} disabled={locked}
      onClick={event=>onOpen(entry,event.currentTarget)}>
      第 {index+1} 笔 · {entry.fields.occurredOn} · {financeKindLabels[entry.fields.kind]} · {entry.fields.currency} {formatFinanceAmount(entry.fields.amountMinor)}{entry.fields.notes ? ` · ${entry.fields.notes}` : ''} · 查看原流水
     </Button>
    </li>)}
   </ol>
   {entries.length>limit&&<Button type="button" variant="outline" onClick={()=>setLimit(limit+sourcePageSize)}>
    加载更多流水（剩余 {entries.length-limit} 笔）
   </Button>}
  </>}
 </details>;
}

function AccountTransfer({edge,currency,locked,onOpen}:FlowActions&{edge:TransferEdge;currency:FinanceSnapshot['summary']['currency']}){
 return <li><FlowSources summaryClass={s.flowEdge} entries={edge.entries} locked={locked} onOpen={onOpen} label={<>
  <span className={s.flowNode}>{edge.from}</span>
  <span aria-label="转至" className={s.flowArrow}>⟶</span>
  <span className={s.flowNode}>{edge.to}</span>
  <span className={s.flowAmount}>{currency} {formatFinanceAmount(edge.amountMinor.toString())} · {edge.entries.length} 笔流水</span>
 </>}/></li>;
}

export function AccountFlowDiagram({snapshot,locked,onOpen}:FlowActions&{snapshot:FinanceSnapshot}){
 const [startOverride,setStart]=useState<string|null>(null);
 const [endOverride,setEnd]=useState<string|null>(null);
 const [account,setAccount]=useState('');
 const start=startOverride??snapshot.coverage.firstOccurredOn??'';
 const end=endOverride??snapshot.coverage.lastOccurredOn??'';
 const accountRef=account===unassignedAccount?null:account||undefined;
 const invalid=!start||!end||start>end;
 const flow=useMemo(()=>projectAccountFlow(snapshot,start,end,accountRef),[snapshot,start,end,accountRef]);

 return <section aria-label="已记录资金流向">
  <h3>资金流向</h3>
  {snapshot.total===0?<p className={s.muted}>暂无已记录流水可绘制。</p>:<>
   <p className={s.muted}>已读取手工流水 · {snapshot.coverage.firstOccurredOn} 至 {snapshot.coverage.lastOccurredOn} · {flow.currency} · 余额未知</p>
   <div className={`${s.filters} ${s.flowDates}`}>
    <label>流向起始日期<input type="date" value={start} onChange={event=>setStart(event.target.value)}/></label>
    <label>流向截止日期<input type="date" value={end} onChange={event=>setEnd(event.target.value)}/></label>
    <label>资金流向账户<select value={account} onChange={event=>setAccount(event.target.value)}>
     <option value="">全部账户</option>
     <option value={unassignedAccount}>未归属收支</option>
     {snapshot.accounts.map(({reference})=><option key={reference} value={reference}>{reference}</option>)}
    </select></label>
   </div>
   {invalid?<p role="status">请填写完整日期，起始日期须早于或等于截止日期。</p>:<>
    <p className={s.muted}>{start} 至 {end}（含首尾） · {flow.currency}</p>
    {flow.unassignedCount>0&&<p className={s.muted}>所选日期有 {flow.unassignedCount} 笔收支或退款的账户未归属，可选择「未归属收支」查看。</p>}
    {(flow.incomeEntries.length>0||flow.netExpenseEntries.length>0)?<>
     <RecordedFlowDiagram income={BigInt(flow.summary.byKind.income.totalMinor)}
      netExpense={BigInt(flow.summary.netExpenseMinor)} difference={BigInt(flow.summary.netRecordedIncomeMinor)}/>
     {flow.incomeEntries.length>0&&<FlowSources label={`查看收入来源 · ${flow.incomeEntries.length} 笔`}
      entries={flow.incomeEntries} locked={locked} onOpen={onOpen}/>}
     {flow.netExpenseEntries.length>0&&<FlowSources label={`查看净支出来源 · ${flow.netExpenseEntries.length} 笔`}
      entries={flow.netExpenseEntries} locked={locked} onOpen={onOpen}/>}
    </>:<p className={s.muted}>所选条件下暂无收入、支出或退款。</p>}
   </>}
  </>}
  <section aria-label="账户间转账">
   <h4>账户间转账</h4>
   {snapshot.total===0?<p className={s.muted}>已读取流水中暂无账户间转账。</p>:!invalid&&<>
    {flow.count===0?<p className={s.muted}>{accountRef===undefined?'所选日期内暂无账户间转账。':'所选条件下暂无账户间转账。'}</p>:<>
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
  </section>
 </section>;
}
