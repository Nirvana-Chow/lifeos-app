import {PlatformError} from '../platform/domain.ts';
import type {SqlClient,SqlPool} from '../platform/postgres.ts';
import {fileNativeSessionFingerprint as legacyManagementSessionDigest} from '../file-handoff/sql-fingerprints.ts';
import {reviewedSessionBodyDigests} from './session-freshness-sql-digests.ts';
import {matchesNamedTopicApprovalCommand,readNamedTopicApprovalResult,
 type NamedTopicApprovalRead,type NamedTopicApprovalChange,type NamedTopicApprovalResult} from './named-todo-topic-management-contract.ts';
export {namedTopicApprovalReadSchema,namedTopicApprovalChangeBodySchema,namedTopicApprovalChangeSchema,namedTodoTopicManagementVersion,
 type NamedTopicApprovalRead,type NamedTopicApprovalChange,type NamedTopicApprovalResult} from './named-todo-topic-management-contract.ts';

export type NamedTopicApprovalManagement=Readonly<{
 ready:()=>Promise<boolean>;
 read:(input:NamedTopicApprovalRead,cookie:string)=>Promise<unknown>;
 change:(input:NamedTopicApprovalChange,cookie:string)=>Promise<unknown>;
}>;

export function verifiedNamedTopicApprovalResult(input:NamedTopicApprovalRead|NamedTopicApprovalChange,value:unknown):NamedTopicApprovalResult{
 const parsed=readNamedTopicApprovalResult(input,value);
 if(!parsed||'expectedGrantDigest'in input&&!matchesNamedTopicApprovalCommand(input,parsed.receipt))
  throw new PlatformError(503,'KEY_MANAGEMENT_UNAVAILABLE','待核对标签批准结果。');
 return parsed;
}

const manager='lifeos_agent_key_manager';
const functions=[
 ['lifeos_agent.read_managed_named_todo_topic_approval(text,text,text,text,text,text,uuid)',['817ffc5842254fccd3cc6d1ceed6207cc86ba6ad33e7085bcafd6aa22091882b']],
 ['lifeos_agent.set_managed_named_todo_topic_approval(text,text,text,text,text,text,text,integer,boolean,uuid)',['2f3176a05271163a44d9fa7fbdb5f6b928fb73e8256474cf873daf9d6f6f6f9e']],
 ['lifeos_agent.verify_management_session(text,text,text)',reviewedSessionBodyDigests('verify_management_session',legacyManagementSessionDigest)],
] as const;
type ApprovalTarget={databaseName:string;ownerId:string;ownerEmail:string;spaceId:string};

async function qualified(client:SqlClient,target:ApprovalTarget):Promise<boolean>{
 const {rows}=await client.query(`WITH expected AS (
  SELECT f->>0 AS signature,f->1 AS digests FROM jsonb_array_elements($1::jsonb) f
 ), migration_owner AS (SELECT relowner FROM pg_class WHERE oid=to_regclass('lifeos_agent.apikey'))
 SELECT current_user=$2 AND current_database()=$3 AND lifeos_agent.key_management_binding_matches($4,$5) AND
  NOT has_schema_privilege(current_user,'lifeos_platform','USAGE') AND NOT has_schema_privilege(current_user,'lifeos_agent','CREATE') AND
  EXISTS(SELECT 1 FROM pg_roles r WHERE r.rolname=current_user AND NOT(r.rolsuper OR r.rolcreatedb OR r.rolcreaterole
   OR r.rolinherit OR r.rolbypassrls OR r.rolreplication) AND NOT EXISTS(SELECT 1 FROM pg_auth_members a WHERE a.member=r.oid)) AND
  COALESCE((SELECT count(*)=3 AND bool_and(p.oid IS NOT NULL AND p.proowner=m.relowner AND p.prosecdef
   AND p.proconfig=ARRAY['search_path=pg_catalog, pg_temp']::text[]
   AND e.digests ? encode(sha256(convert_to(p.prosrc,'UTF8')),'hex') AND has_function_privilege(current_user,p.oid,'EXECUTE')
   AND NOT EXISTS(SELECT 1 FROM aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) a
    WHERE a.privilege_type='EXECUTE' AND a.grantee<>p.proowner
    AND (a.is_grantable OR a.grantee<>(SELECT oid FROM pg_roles WHERE rolname=current_user))))
   FROM expected e LEFT JOIN pg_proc p ON p.oid=to_regprocedure(e.signature) CROSS JOIN migration_owner m),false) AND
  COALESCE((SELECT count(*)=2 AND bool_and(t.relkind='r' AND t.relowner=m.relowner AND NOT EXISTS(
   SELECT 1 FROM aclexplode(COALESCE(t.relacl,acldefault('r',t.relowner))) a WHERE a.grantee<>t.relowner) AND NOT EXISTS(
   SELECT 1 FROM pg_attribute c CROSS JOIN LATERAL aclexplode(c.attacl) a
   WHERE c.attrelid=t.oid AND NOT c.attisdropped AND a.grantee<>t.relowner))
   FROM pg_class t CROSS JOIN migration_owner m WHERE t.oid IN (to_regclass('lifeos_agent.named_todo_topic_approval'),
    to_regclass('lifeos_agent.named_todo_topic_approval_command'))),false) AS qualified`,
 [JSON.stringify(functions),manager,target.databaseName,target.ownerId,target.spaceId]);
 return rows.length===1&&rows[0]?.qualified===true;
}

/** Reuse the original owner's restricted issuer. The business runtime never receives these ports. */
export function createNamedTopicApprovalManagement(pool:SqlPool,target:ApprovalTarget,
 signedSession:(cookie:string)=>string|null):NamedTopicApprovalManagement{
 const execute=async(input:NamedTopicApprovalRead|NamedTopicApprovalChange,cookie:string)=>{
  const token=signedSession(cookie);
  if(!token)throw new PlatformError(401,'AUTH_REQUIRED','需要当前本人 MFA 会话。');
  const client=await pool.connect();
  try{
   if(!await qualified(client,target))throw new PlatformError(503,'KEY_MANAGEMENT_UNAVAILABLE','标签批准暂不可用。');
   const identity=[token,input.id,target.ownerId,target.ownerEmail,target.spaceId,input.operationId];
   const result='expectedGrantDigest'in input?
    await client.query('SELECT lifeos_agent.set_managed_named_todo_topic_approval($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::uuid) AS value',
     [...identity,input.expectedGrantDigest,input.expectedApprovalRevision,input.approved,input.commandId]):
    await client.query('SELECT lifeos_agent.read_managed_named_todo_topic_approval($1,$2,$3,$4,$5,$6,$7::uuid) AS value',
     [...identity,input.commandId??null]);
   return result.rows.length===1?result.rows[0]?.value:null;
  }catch(error){
   const code=(error as {code?:string}).code;
   if(code==='LG401')throw new PlatformError(401,'AUTH_REQUIRED','需要当前本人 MFA 会话。');
   if(code==='LG403')throw new PlatformError(403,'ACCESS_DENIED','原业务权限不可用。');
   if(code==='LG404')throw new PlatformError(404,'NOT_FOUND','没有可访问的凭据。');
   if(code==='LG409')throw new PlatformError(409,'KEY_CONFLICT','标签批准或凭据已变化。');
   if(code==='LG400')throw new PlatformError(400,'INVALID_REQUEST','标签批准请求无效。');
   throw error;
  }finally{client.release();}
 };
 return {read:execute,change:execute,ready:async()=>{
  const client=await pool.connect();try{return await qualified(client,target);}finally{client.release();}
 }};
}
