import type {FinanceSnapshot,PersonalFinanceEntry} from './contracts.ts';

export type TransferEdge={
 from:string;
 to:string;
 amountMinor:bigint;
 entries:PersonalFinanceEntry[];
};

export function projectAccountFlow(snapshot:FinanceSnapshot,start:string,end:string){
 const currency=snapshot.summary.currency;
 const known=new Set(snapshot.accounts.map(account=>account.reference));
 const accounts=new Set<string>(),connected=new Set<string>();
 const edges=new Map<string,TransferEdge>();
 let totalMinor=0n,count=0;
 for(const entry of snapshot.entries){
  const {occurredOn,currency:entryCurrency,kind,fromAccountRef:from,toAccountRef:to,amountMinor}=entry.fields;
  if(!start||!end||occurredOn<start||occurredOn>end||entryCurrency!==currency)continue;
  if(from&&known.has(from))accounts.add(from);
  if(to&&known.has(to))accounts.add(to);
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
 return {currency,edges:[...edges.values()],totalMinor,count,
  isolatedAccounts:[...accounts].filter(account=>!connected.has(account)).sort()};
}
