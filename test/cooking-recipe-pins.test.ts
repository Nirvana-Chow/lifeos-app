import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {getRecordableRecipe, getRecipe, listRecipes} from '../src/cooking/catalog.ts';
import {validateCookingPersonal} from '../src/cooking/log-domain.ts';
import {parseCookingRecipeSource} from '../src/cooking/recipe-source.ts';
import {validateLocalArguments} from '../src/mcp-candidate/client.ts';

const asPersonal = (id:string,sourceUrl:string) => ({type:'cooking',schemaVersion:1,recipe:{id,sourceUrl}});
const args = (personal:ReturnType<typeof asPersonal>) => ({
  fields:{title:'合成菜名',text:'',occurredOn:'2030-01-02',personal}, idempotencyKey:'synthetic-cooking-pin',
});

test('all original and world catalog pins preserve their stable source identities across native and scoped input', () => {
  for (const row of listRecipes()) {
    const recipe = getRecordableRecipe(row.id);
    assert.ok(recipe, row.name);
    const source = parseCookingRecipeSource(recipe.sourceUrl);
    assert.ok(source, row.name);
    assert.equal(createHash('sha256').update(source.hashInput).digest('hex').slice(0,16),row.id);
    const personal = asPersonal(row.id,recipe.sourceUrl);
    assert.deepEqual(validateCookingPersonal(personal),personal);
    assert.deepEqual(validateLocalArguments('createCooking',args(personal)).parsed.body,{fields:args(personal).fields});
  }
});

test('fixed world source syntax rejects lookalikes and unsafe variations in both input paths', () => {
  const {id,sourceUrl} = getRecipe('535b8bd183a1277c')!;
  for (const url of [sourceUrl+'#detail',sourceUrl+'\n',sourceUrl+'&oldid=1',sourceUrl+'&other=1',
    sourceUrl.replace(/&oldid=\d+$/,''), sourceUrl.replace(/&oldid=\d+$/,'&oldid=0001'),
    sourceUrl.replace('https://','http://'),sourceUrl.replace('en.wikibooks.org','en.wikibooks.org.evil.invalid'),
    sourceUrl.replace('en.wikibooks.org','user@en.wikibooks.org'),sourceUrl.replace('en.wikibooks.org','en.wikibooks.org:443'),
    sourceUrl.replace('%3A','%3a'),sourceUrl.replace('%3A','%3A%00'),sourceUrl.replace('%3A','%3A%FF'),
  ]) {
    const personal = asPersonal(id,url);
    assert.throws(()=>validateCookingPersonal(personal),url);
    assert.throws(()=>validateLocalArguments('createCooking',args(personal)),url);
  }
});
