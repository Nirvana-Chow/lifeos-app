import type {FinanceSnapshot,PersonalFinanceEntry} from './contracts.ts';
import {summarizeFinance} from './domain.ts';

export type TransferEdge={
 from:string;
 to:string;
 amountMinor:bigint;
 entries:PersonalFinanceEntry[];
};

function cashAccount(entry:PersonalFinanceEntry,byId:ReadonlyMap<string,PersonalFinanceEntry>){
 const {kind,currency,toAccountRef,fromAccountRef,originalEntryId}=entry.fields;
 if(kind==='income')return toAccountRef;
 if(kind==='expense')return fromAccountRef;
 const original=originalEntryId?byId.get(originalEntryId):undefined;
 if(original?.fields.kind!=='expense'||original.fields.currency!==currency)return null;
 const payer=original.fields.fromAccountRef;
 // The linked expense determines the offset. A different recorded destination is ambiguous for an account subtotal.
 return !toAccountRef||toAccountRef===payer?payer:null;
}

export function projectAccountFlow(snapshot:FinanceSnapshot,start:string,end:string,accountRef?:string|null){
 const currency=snapshot.summary.currency;
 const known=new Set(snapshot.accounts.map(account=>account.reference));
 const byId=new Map(snapshot.entries.map(entry=>[entry.id,entry]));
 const accounts=new Set<string>(),connected=new Set<string>();
 const edges=new Map<string,TransferEdge>();
 const incomeEntries:PersonalFinanceEntry[]=[],netExpenseEntries:PersonalFinanceEntry[]=[];
 let totalMinor=0n,count=0,unassignedCount=0;
 for(const entry of snapshot.entries){
  const {occurredOn,currency:entryCurrency,kind,fromAccountRef:from,toAccountRef:to,amountMinor}=entry.fields;
  if(!start||!end||occurredOn<start||occurredOn>end||entryCurrency!==currency)continue;
  if(kind==='income'||kind==='expense'||kind==='refund'){
   const ref=cashAccount(entry,byId);
   const assigned=ref&&known.has(ref)?ref:null;
   if(!assigned)unassignedCount++;
   if(accountRef===undefined||accountRef===assigned){
    (kind==='income'?incomeEntries:netExpenseEntries).push(entry);
    if(assigned)accounts.add(assigned);
   }
  }
  if(accountRef===null||accountRef!==undefined&&from!==accountRef&&to!==accountRef)continue;
  if(from&&known.has(from)&&(accountRef===undefined||from===accountRef))accounts.add(from);
  if(to&&known.has(to)&&(accountRef===undefined||to===accountRef))accounts.add(to);
  if(kind!=='transfer'||!from||!to||from===to||!known.has(from)||!known.has(to))continue;
  const key=JSON.stringify([from,to]);
  let edge=edges.get(key);
  if(!edge){
   edge={from,to,amountMinor:0n,entries:[]};
   edges.set(key,edge);
  }
  const amount=BigInt(amountMinor);
  edge.entries.push(entry);
  edge.amountMinor+=amount;
  totalMinor+=amount;
  count++;
  connected.add(from);
  connected.add(to);
 }
 return {currency,edges:[...edges.values()],totalMinor,count,incomeEntries,netExpenseEntries,unassignedCount,
  summary:summarizeFinance([...incomeEntries,...netExpenseEntries]),
  isolatedAccounts:[...accounts].filter(account=>!connected.has(account)).sort()};
}
