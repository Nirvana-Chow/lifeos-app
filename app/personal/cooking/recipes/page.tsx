import {headers} from 'next/headers';
import {redirect} from 'next/navigation';
import {CookingFrame} from '../../../../src/cooking/frame';
import {RecipeSelections} from '../../../../src/cooking/recipe-selection-workbench';
import {readPlatformPagePrincipal} from '../../../../src/platform/runtime';

export const dynamic='force-dynamic';
export const metadata={title:'LifeOS · 我的菜谱收藏',robots:{index:false,follow:false}};

export default async function Page(){
  const principal=await readPlatformPagePrincipal(await headers()).catch(()=>null);
  if(!principal)redirect('/login');
  return <CookingFrame title="我的菜谱收藏"><RecipeSelections/></CookingFrame>;
}
