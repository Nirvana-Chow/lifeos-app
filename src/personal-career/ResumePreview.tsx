'use client';
import {useRef,useState} from 'react';
import {printResumeArticle} from './print-resume';
import {careerKindLabels,careerSummary,projectResumeFacts,type CareerRecord} from './projection';
import s from './career.module.css';

function ResumeActions({material,onPrint}:{material:string;onPrint:()=>void}) {
 const [feedback,setFeedback]=useState<'copied'|'manual'|null>(null);
 async function copy() {
  try {
   await navigator.clipboard.writeText(material);
   setFeedback('copied');
  } catch {
   setFeedback('manual');
  }
 }
 return <div className={s.previewTools}>
  <p className={s.hint}>按此版本关联的原事实生成，保留原记录中的已填写信息。<span role="status" className={s.copyStatus}>
   {feedback==='copied'?'已复制简历素材。':feedback==='manual'?'请选取下方的简历素材并手动复制。':null}
  </span></p>
  <button data-slot="personal-record-action" type="button" onClick={onPrint}>打印此简历</button>
  {material&&<button data-slot="personal-record-action" type="button" onClick={()=>void copy()}>复制简历素材</button>}
  {feedback==='manual'&&<textarea className={s.copyMaterial} aria-label="简历素材" readOnly rows={5} value={material}/>}
 </div>;
}

/** Plain text only. No HTML injection, generated qualifications or unpinned fact fallback. */
export function ResumePreview({records,selected}:{records:readonly CareerRecord[];selected?:CareerRecord|null}){
 const printTarget=useRef<HTMLElement>(null);
 const resume=selected===undefined?records.find(row=>row.fields.personal.careerKind==='resume')??null:selected;
 if(!resume||resume.fields.personal.careerKind!=='resume')return <section className={s.preview} aria-label="简历预览"><h2>简历预览</h2><p>暂无简历版本。先保存经历事实，再建立简历版本并选择使用的事实。</p></section>;
 const result=projectResumeFacts(resume,records),p=resume.fields.personal;
 const revisionKey=[resume,...result.facts].map(({id,revision})=>`${id}:${revision}`).join('/');
 return <section className={s.preview} aria-label="简历预览"><ResumeActions key={revisionKey} material={result.material} onPrint={()=>{if(printTarget.current)printResumeArticle(printTarget.current,resume.fields.title);}}/><article ref={printTarget} className={s.resume} data-career-print="true"><header><h1>{resume.fields.title}</h1>{p.targetRole?<p>{p.targetRole}</p>:null}</header>{resume.fields.text?<p className={s.prose}>{resume.fields.text}</p>:null}{result.unavailable.length?<p className={s.unavailable} role="status">{result.unavailable.length} 条事实引用已变更或未读到，预览已排除。请回到简历编辑核对引用。</p>:null}{result.facts.length?result.facts.map(fact=>{
 const meta=fact.fields.personal;if(!('highlights'in meta))return null;
 return <section className={s.resumeFact} key={fact.id}><h2>{fact.fields.title}</h2><p className={s.factType}>{careerKindLabels[meta.careerKind]} · {careerSummary(meta).join(' · ')}</p>{fact.fields.text?<p className={s.prose}>{fact.fields.text}</p>:null}{meta.highlights.length?<ul>{meta.highlights.map((line,index)=><li key={index}>{line}</li>)}</ul>:null}{meta.evidence.length?<ul className={s.evidence}>{meta.evidence.map((e,index)=><li key={index}>{e.url?<a href={e.url} rel="noreferrer" target="_blank">{e.label}</a>:e.label}{e.reference?<small>关联记录版本 {e.reference.link.revision}</small>:null}</li>)}</ul>:null}</section>;
 }):<p>尚未关联可用于此版本的原事实。</p>}</article></section>;
}
