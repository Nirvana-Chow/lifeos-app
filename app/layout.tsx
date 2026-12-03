import type { ReactNode } from 'react';
import {connection} from 'next/server';
import {readDeploymentProfile} from '../src/platform/deployment-profile';
import {themeInitializationScript} from '../src/workbench/theme';
import {ThemeRuntime} from '../src/workbench/theme-runtime';
import './theme.css';
import './globals.css';
export default async function Layout({children}:{children:ReactNode}){
  // The same public image receives its optional filing only at protected startup.
  // Always exclude this layout (including not-found) from build-time HTML caching.
  await connection();
  const filingNumber=readDeploymentProfile(process.env)?.filingNumber;
  return <html lang="zh-CN" suppressHydrationWarning><head><script dangerouslySetInnerHTML={{__html:themeInitializationScript}}/></head><body className="lifeos-page-body"><ThemeRuntime/>{children}{filingNumber&&<footer className="lifeos-filing-footer"><a href="https://beian.miit.gov.cn/" target="_blank" rel="noopener noreferrer">{filingNumber}</a></footer>}</body></html>;
}
