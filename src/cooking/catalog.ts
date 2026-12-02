import catalogData from './catalog-data.json' with {type: 'json'};
import worldCatalogData from './world-catalog-data.json' with {type: 'json'};
import worldProvenance from '../../third-party/wikibooks/provenance.json' with {type: 'json'};
import {parseCookingRecipeSource} from './recipe-source.ts';

export type RecipeSummary = {
  id: string;
  name: string;
  category: string;
  difficulty: number;
  ingredients: string[];
  originalName?: string;
  cuisine?: string;
};

export type Recipe = RecipeSummary & {
  sourceUrl: string;
  sections: {title: string; lines: string[]}[];
  referenceOnly?: boolean;
  attribution?: {
    label: string;
    license: string;
    licenseUrl: string;
    authorsUrl: string;
    changes: string;
  };
};

export const categories: {id: string; label: string}[] = [
  {id: 'vegetable_dish', label: '素菜'},
  {id: 'meat_dish', label: '荤菜'},
  {id: 'aquatic', label: '水产'},
  {id: 'staple', label: '主食'},
  {id: 'breakfast', label: '早餐'},
  {id: 'soup', label: '汤品'},
  {id: 'dessert', label: '甜品'},
  {id: 'drink', label: '饮品'},
  {id: 'condiment', label: '调料'},
  {id: 'semi-finished', label: '半成品'},
];

const recipes: Recipe[] = [...catalogData, ...worldCatalogData];
const byId = new Map(recipes.map(recipe => [recipe.id, recipe]));

export function listRecipes(): RecipeSummary[] {
  return recipes.map(({id, name, category, difficulty, ingredients, originalName, cuisine}) => ({
    id,
    name,
    category,
    difficulty,
    ingredients,
    ...(originalName ? {originalName} : {}),
    ...(cuisine ? {cuisine} : {}),
  }));
}

export function getRecipe(id: string): Recipe | undefined {
  return byId.get(id);
}

/** The world catalog's original browse-only marker is preserved in the source
 * data. A current association requires the separately pinned provenance. */
export function getRecordableRecipe(id: string): Recipe | undefined {
  const recipe = getRecipe(id);
  if (!recipe) return;
  const source = parseCookingRecipeSource(recipe.sourceUrl);
  if (!source) return;
  if (source.provider === 'howtocook') return recipe.referenceOnly ? undefined : recipe;
  const attribution = recipe.attribution;
  const page = worldProvenance.pages.find(entry => entry.id === id && entry.sourceUrl === recipe.sourceUrl);
  if (page?.title !== source.title || String(page.revision) !== source.revision || page.authorsUrl !== source.authorsUrl ||
    attribution?.authorsUrl !== source.authorsUrl || worldProvenance.license !== 'CC BY-SA 4.0' ||
    attribution.license !== worldProvenance.license || worldProvenance.licenseUrl !== 'https://creativecommons.org/licenses/by-sa/4.0/' ||
    attribution.licenseUrl !== worldProvenance.licenseUrl) return;
  return recipe;
}
