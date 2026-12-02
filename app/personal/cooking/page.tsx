import {headers} from 'next/headers';
import {notFound,redirect} from 'next/navigation';
import {categories,listRecipes} from '../../../src/cooking/catalog';
import {CookingWorkspace} from '../../../src/cooking/workspace';
import {CookingFrame} from '../../../src/cooking/frame';
import {readPlatformPagePrincipal,readPlatformRecipeSelectionCapability} from '../../../src/platform/runtime';

export const dynamic='force-dynamic';
export const metadata={title:'LifeOS · 做饭',robots:{index:false,follow:false}};

export default async function Page(){
 const principal=await readPlatformPagePrincipal(await headers()).catch(()=>null);
 if(!principal)redirect('/login');
 return <CookingFrame title="做饭" showWorkspaceReturn><CookingWorkspace recipes={listRecipes()} categories={categories} recipeSelectionEnabled={await readPlatformRecipeSelectionCapability()}/></CookingFrame>;
}
