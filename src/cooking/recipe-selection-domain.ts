import {z} from 'zod';
import {PlatformError} from '../platform/domain.ts';
import {parseCookingRecipeSource} from './recipe-source.ts';

export const recipeSelectionMarker='personal-recipe-selection-v1';
export const recipeSelectionPath='/api/platform/personal/cooking/recipes';
export const recipeSelectionKeyPattern=/^[a-f0-9]{16}$/;
export const recipeSelectionKey=z.string().regex(recipeSelectionKeyPattern);
export function howToCookRevision(sourceUrl:string) {return new URL(sourceUrl).pathname.split('/')[4]!;}
export const recipeSelectionSource=z.strictObject({
  id:recipeSelectionKey,
  title:z.string().min(1).max(240),
  platform:z.enum(['HowToCook','Wikibooks Cookbook']),
  sourceUrl:z.string().max(2048),
  version:z.string().max(40),
  authorsUrl:z.string().max(2048).nullable(),
}).refine(source=>{
  const parsed=parseCookingRecipeSource(source.sourceUrl);
  if(!parsed)return false;
  if(parsed.provider==='howtocook')return source.platform==='HowToCook'&&source.version===howToCookRevision(source.sourceUrl)&&source.authorsUrl===null;
  return source.platform==='Wikibooks Cookbook'&&source.version===parsed.revision&&source.authorsUrl===parsed.authorsUrl;
});
export const recipeSelectionDetail=z.strictObject({
  id:z.uuid(),sourceId:z.uuid(),recipe:recipeSelectionSource,selected:z.boolean(),
  revision:z.number().int().min(1).max(2147483647),updatedAt:z.iso.datetime(),
});
export const recipeSelectionCommand=z.strictObject({selected:z.boolean(),expectedRevision:z.number().int().min(1).max(2147483647).nullable()});
export const recipeSelectionOwnerCommand=recipeSelectionCommand.extend({
  expectedOwnerId:z.string().regex(/^[A-Za-z0-9_-]{6,80}$/),
  expectedSpaceId:z.string().regex(/^[A-Za-z0-9_-]{8,80}$/),
});
export type RecipeSelectionOwnerCommand=Readonly<z.infer<typeof recipeSelectionOwnerCommand>>;
export type RecipeSelection=z.infer<typeof recipeSelectionDetail>;
export type RecipeSelectionSource=z.infer<typeof recipeSelectionSource>;
export type RecipeSelectionCommand=z.infer<typeof recipeSelectionCommand>;

export function requireRecipeSelectionKey(value:unknown):string {
  const parsed=recipeSelectionKey.safeParse(value);
  if(!parsed.success)throw new PlatformError(400,'INVALID_RECIPE_ID','需要有效的菜谱标识。');
  return parsed.data;
}

function object(value:unknown):Record<string,unknown>|undefined {
  return value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:undefined;
}
/** Reject even malformed collection-tagged rows in generic inbox projections. */
export function isRecipeSelectionEntry(value:unknown):boolean {
  const entry=object(value),original=object(object(entry?.source)?.original),draft=object(entry?.draft);
  return original?.marker===recipeSelectionMarker||!!draft&&Object.hasOwn(draft,'recipeSelection');
}
