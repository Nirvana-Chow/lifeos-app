import {PlatformError} from '../platform/domain.ts';
import type {PersonalReference} from './business.ts';

export const todoTopicNamesVersion='personal-todo-topic-names-v1';
export type TodoTopicNamesReceipt={version:typeof todoTopicNamesVersion;labels:{name:string;reference:PersonalReference}[]};

const compactTopicName=(title:string)=>title.trim().replace(/\s+/g,' ');
export const topicNameKey=(title:string)=>compactTopicName(title).toLowerCase();

export function confirmedTopicNames(input:unknown):ReadonlyMap<string,string>{
 if(!Array.isArray(input)||input.length<1||input.length>20)
  throw new PlatformError(400,'INVALID_TOPIC_NAMES','请确认一至二十个标签名称。');
 const names=new Map<string,string>();
 for(const value of input){
  const title=typeof value==='string'?compactTopicName(value):'';
  if(!title||title.length>240||/[\u0000-\u001f\u007f]/.test(title))
   throw new PlatformError(400,'INVALID_TOPIC_NAMES','标签名称无效。');
  const key=topicNameKey(title);
  if(!names.has(key))names.set(key,title);
 }
 return names;
}
