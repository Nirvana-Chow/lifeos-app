export const recipeSelectionGrantVersion = 'recipe-selection-v1';
export const recipeSelectionReadScope = 'recipe-selection:read';
export const recipeSelectionWriteScope = 'recipe-selection:write';

export function recipeSelectionGrantScopes(metadata:unknown,permissions:unknown):readonly (typeof recipeSelectionReadScope|typeof recipeSelectionWriteScope)[]|null {
 if(!metadata||typeof metadata!=='object'||Array.isArray(metadata)||Object.keys(metadata).sort().join(',')!=='recipeSelectionAccess,spaceId'||
    !('recipeSelectionAccess' in metadata)||metadata.recipeSelectionAccess!==recipeSelectionGrantVersion||
    !permissions||typeof permissions!=='object'||Array.isArray(permissions)||Object.keys(permissions).join(',')!=='recipe-selection'||
    !('recipe-selection' in permissions)||!Array.isArray(permissions['recipe-selection']))return null;
 const actions=permissions['recipe-selection'];
 if(actions.length===1&&actions[0]==='read')return [recipeSelectionReadScope];
 if(actions.length===2&&actions[0]==='read'&&actions[1]==='write')return [recipeSelectionReadScope,recipeSelectionWriteScope];
 return null;
}

/** Qualify the dedicated lock without enabling the general business catalog. */
export async function recipeSelectionFenceReady(pool:{query:(sql:string)=>Promise<{rows:{ready?:unknown}[]}>}):Promise<boolean>{
 const {rows}=await pool.query(`SELECT EXISTS(SELECT 1 FROM pg_proc p
   WHERE p.oid=to_regprocedure('lifeos_agent.assert_recipe_selection_grant(text,text,text,text[],text)')
     AND p.prosecdef AND p.proconfig=ARRAY['search_path=pg_catalog, pg_temp']
     AND p.proowner=(SELECT relowner FROM pg_class WHERE oid=to_regclass('lifeos_agent.apikey'))
     AND p.proacl IS NOT NULL AND has_function_privilege(current_user,p.oid,'EXECUTE')
     AND NOT EXISTS(SELECT 1 FROM aclexplode(p.proacl) a
       WHERE a.privilege_type='EXECUTE' AND a.grantee<>p.proowner
         AND (a.is_grantable OR a.grantee<>(SELECT oid FROM pg_roles WHERE rolname='lifeos_platform_candidate_runtime')))) AS ready`);
 return rows[0]?.ready===true;
}
