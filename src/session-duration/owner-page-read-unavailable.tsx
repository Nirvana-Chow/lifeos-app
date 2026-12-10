'use client';

import s from './session.module.css';

export function OwnerPageReadUnavailable(){
 return <main data-lifeos-surface="auth" className={s.lock}><section>
  <h1>私人页面暂时无法打开</h1>
  <button type="button" onClick={()=>location.reload()}>重新加载页面</button>
 </section></main>;
}
