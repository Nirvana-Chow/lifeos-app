import {validateCalendarDate} from '../calendar-candidate/domain.ts';
import type {JournalReference} from './history.ts';

type Topic = {id:string;title:string};
type SourceReference = JournalReference & {source:'diary'|'memos';href:string;title:string};
export type SimilarDayRecord = SourceReference & {date:string;topics:Topic[]};
export type SimilarDayInput =
 | {state:'ready';asOf:string;records:SimilarDayRecord[];uncheckedDates:ReadonlySet<string>}
 | {state:'unauthorized'|'unknown'};

type Reason = Topic & {references:SourceReference[]};

/** Compare only the explicit topic identities resolved by the authorized reader. */
export function projectSimilarDays(input:SimilarDayInput,date:string){
 if(input.state!=='ready')return input;
 validateCalendarDate(date);
 if(date>input.asOf)return {state:'future'} as const;
 const selectedTopics=new Set(input.records.filter(row=>row.date===date).flatMap(row=>row.topics.map(topic=>topic.id)));
 if(!selectedTopics.size)return {state:'no-topics',incomplete:input.uncheckedDates.has(date)} as const;

 const byDay=new Map<string,Map<string,Reason>>();
 for(const {date:occurredOn,topics,...reference} of input.records){
  if(occurredOn>=date)continue;
  for(const topic of topics){
   if(!selectedTopics.has(topic.id))continue;
   let reasons=byDay.get(occurredOn);
   if(!reasons)byDay.set(occurredOn,reasons=new Map());
   let reason=reasons.get(topic.id);
   if(!reason)reasons.set(topic.id,reason={...topic,references:[]});
   reason.references.push(reference);
  }
 }
 const days=Array.from(byDay,([date,reasons])=>({
  date,reasons:Array.from(reasons.values()).sort((a,b)=>a.id.localeCompare(b.id)),
 })).sort((a,b)=>b.reasons.length-a.reasons.length||b.date.localeCompare(a.date));
 return {state:'ready',days,incomplete:Array.from(input.uncheckedDates).some(unchecked=>unchecked<=date)} as const;
}
