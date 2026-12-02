import type {SqlClient,SqlPool} from '../platform/postgres.ts';
import {namedTodoTopicDependencies,namedTodoTopicScopes,type NamedTodoTopicAuthority} from './named-todo-topics.ts';

const verifierRole='lifeos_agent_verifier';
const runtimeRole='lifeos_platform_candidate_runtime';
type ApprovalRole=typeof verifierRole|typeof runtimeRole;
const functions=[
 ['lifeos_agent.read_named_todo_topic_approval(text,text,text,text)',verifierRole,'s','a5c79a89b9e9fa1ea37404abec6172181b7591b8553431f3aa1e46aa0f98cf43'],
 ['lifeos_agent.assert_named_todo_topic_approval(text,text,text,text,integer,text[],text[])',runtimeRole,'v','116d20f59e06281437a0720989a7000e7fa3a88ec92a35068ec270737685f675'],
] as const;

async function qualified(client:SqlClient,role:ApprovalRole,databaseName:string):Promise<boolean>{
 const {rows}=await client.query(`WITH expected AS (
  SELECT f->>0 AS signature,f->>1 AS grantee,f->>2 AS volatility,f->>3 AS digest FROM jsonb_array_elements($2::jsonb) f
 ), migration_owner AS (
  SELECT relowner FROM pg_class WHERE oid=to_regclass('lifeos_agent.apikey')
 )
 SELECT current_user=$1 AND current_database()=$3 AND
  EXISTS(SELECT 1 FROM pg_roles r WHERE r.rolname=current_user AND NOT(r.rolsuper OR r.rolcreatedb OR r.rolcreaterole
   OR r.rolinherit OR r.rolbypassrls OR r.rolreplication) AND NOT EXISTS(SELECT 1 FROM pg_auth_members a WHERE a.member=r.oid)) AND
  NOT has_schema_privilege(current_user,'lifeos_agent','CREATE') AND
  COALESCE((SELECT count(*)=2 AND bool_and(p.oid IS NOT NULL AND p.proowner=m.relowner AND p.prosecdef
   AND p.provolatile::text=e.volatility AND p.proconfig=ARRAY['search_path=pg_catalog, pg_temp']::text[]
   AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')=e.digest AND has_function_privilege(e.grantee,p.oid,'EXECUTE')
   AND NOT EXISTS(SELECT 1 FROM aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) a
     WHERE a.privilege_type='EXECUTE' AND a.grantee<>p.proowner
     AND (a.is_grantable OR a.grantee<>(SELECT oid FROM pg_roles WHERE rolname=e.grantee))))
   FROM expected e LEFT JOIN pg_proc p ON p.oid=to_regprocedure(e.signature) CROSS JOIN migration_owner m),false) AND
  EXISTS(SELECT 1 FROM pg_class t CROSS JOIN migration_owner m WHERE t.oid=to_regclass('lifeos_agent.named_todo_topic_approval')
   AND t.relkind='r' AND t.relowner=m.relowner AND NOT EXISTS(
    SELECT 1 FROM aclexplode(COALESCE(t.relacl,acldefault('r',t.relowner))) a WHERE a.grantee<>t.relowner)
   AND NOT EXISTS(SELECT 1 FROM pg_attribute c CROSS JOIN LATERAL aclexplode(c.attacl) a
    WHERE c.attrelid=t.oid AND NOT c.attisdropped AND a.grantee<>t.relowner)
   AND EXISTS(SELECT 1 FROM pg_constraint c WHERE c.conrelid=t.oid AND c.contype='p'
    AND pg_get_constraintdef(c.oid)='PRIMARY KEY (grant_id, owner_id, space_id, operation_id)')) AS qualified`,[role,JSON.stringify(functions),databaseName]);
 return rows.length===1&&rows[0]?.qualified===true;
}

/** Construct only for a separately qualified host. Reading an approval never locks or changes it. */
export function createNamedTodoTopicApprovalReader(verifier:SqlPool,runtime:SqlPool,databaseName:string):NamedTodoTopicAuthority{
 const verify=async(pool:SqlPool,role:ApprovalRole)=>{
  const client=await pool.connect();
  try{return await qualified(client,role,databaseName);}finally{client.release();}
 };
 return {
  async ready(){
   const [reader,writer]=await Promise.all([verify(verifier,verifierRole),verify(runtime,runtimeRole)]);
   return reader&&writer;
  },
  async readApproval(binding){
   const requiredOperations=namedTodoTopicDependencies[binding.operationId];
   if(!requiredOperations)return null;
   const client=await verifier.connect();
   try{
    if(!await qualified(client,verifierRole,databaseName))return null;
    const {rows}=await client.query('SELECT lifeos_agent.read_named_todo_topic_approval($1,$2,$3,$4) AS revision',
     [binding.grantId,binding.ownerId,binding.spaceId,binding.operationId]);
    const revision=rows[0]?.revision;
    return rows.length===1&&typeof revision==='number'&&Number.isInteger(revision)&&revision>0?
     {...binding,requiredScopes:namedTodoTopicScopes,requiredOperations,revision}:null;
   }finally{client.release();}
  },
 };
}
