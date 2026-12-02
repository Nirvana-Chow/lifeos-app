// Browser-safe source identity rules. Hashing and current-catalog eligibility
// remain server checks; a syntactically valid URL does not authorize a new pin.
const howToCook = /^https:\/\/github\.com\/Anduin2017\/HowToCook\/blob\/[0-9a-f]{40}\/(dishes\/[a-z0-9_-]+\/(?:[A-Za-z0-9._~-]|%[0-9A-F]{2}|\/)+\.md)$/;
const wikibooks = /^https:\/\/en\.wikibooks\.org\/w\/index\.php\?title=(Cookbook%3A(?:[A-Za-z0-9._~-]|%[0-9A-F]{2})+)&oldid=([1-9][0-9]{0,15})$/;
export const cookingRecipeSourcePattern = new RegExp(`(?:${howToCook.source}|${wikibooks.source})`);

type RecipeSource = {provider:'howtocook'; hashInput:string} | {
  provider:'wikibooks'; hashInput:string; title:string; revision:string; authorsUrl:string;
};

export function parseCookingRecipeSource(value:unknown):RecipeSource|null {
  if (typeof value !== 'string' || value.length > 2048 || value !== value.trim()) return null;
  try {
    const original = howToCook.exec(value);
    if (original) {
      const parts = original[1]!.split('/').map(decodeURIComponent);
      if (parts.some(part => !part || part === '.' || part === '..' || /[\\/\u0000-\u001f\u007f]/u.test(part))) return null;
      return {provider:'howtocook', hashInput:parts.join('/')};
    }
    const world = wikibooks.exec(value);
    if (!world) return null;
    const title = decodeURIComponent(world[1]!);
    const name = title.slice('Cookbook:'.length);
    if (!name || name !== name.trim() || /[\u0000-\u001f\u007f]/u.test(title)) return null;
    const encoded = encodeURIComponent(title).replace(/[!'()*]/g, character => '%' + character.charCodeAt(0).toString(16).toUpperCase());
    if (encoded !== world[1]) return null;
    return {provider:'wikibooks', hashInput:'wikibooks:' + title, title, revision:world[2]!,
      authorsUrl:'https://en.wikibooks.org/w/index.php?title=' + encoded + '&action=history'};
  } catch {
    return null;
  }
}
