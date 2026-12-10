import {recipeSelectionMarker} from '../cooking/recipe-selection-domain.ts';
import {queryRecentMemos} from '../personal-journal/recent-memos-postgres.ts';
import {assertPostgresExecutionLease} from '../requirement-events/transaction.ts';
import {projectPostgresExecution,admitPostgresExecution} from '../requirement-events/admission-postgres.ts';
import {readExecutionCommand} from '../requirement-events/command-postgres.ts';
import type {TaskWorkspaceType} from '../personal-candidate/task-workspace-read.ts';
import {classificationQueries,classificationCommandKey,classificationUnavailable,verifyClassificationClient} from '../personal-candidate/classification-postgres.ts';
import type {AgentModules} from '../agent-api/config.ts';
import {requiresExplicitArticlePermission,requiresExplicitRecipeSelectionPermission,type OperationScope} from '../agent-api/personal-operation-registry.ts';
import type {AgentGrantBinding} from '../agent-api/grant-fence.ts';
import type {NamedTodoTopicApproval} from '../agent-api/named-todo-topics.ts';
import type {WindowMode,WindowPosition,WindowRow} from './window-contracts.ts';
import {windowKey} from './window-domain.ts';
import {ownerMaintenanceKey} from '../deployment-candidate/owner-maintenance-key.ts';
import {filePermissionSchema} from '../file-handoff/authorization.ts';
import type{ClassificationRepository,ClassificationTransaction,CurrentSnapshotSource,Kind,StoredEntry,Receipt,Transaction}from'./contracts.ts';import{PlatformError}from'./domain.ts';
export interface SqlClient{query(sql:string,values?:unknown[]):Promise<{rows:Record<string,unknown>[];rowCount:number|null}>;release():void}
export interface SqlPool{connect():Promise<SqlClient>}
type Purpose='runtime'|'synthetic-bootstrap';
export function assertRestrictedMetadata(m:Record<string,unknown>,purpose:Purpose='runtime'):void{
 if(purpose!=='runtime'&&purpose!=='synthetic-bootstrap')throw Error('Restricted isolated PostgreSQL target required');
 const role=purpose==='runtime'?'lifeos_platform_candidate_runtime':'lifeos_platform_candidate_bootstrap';
 if(m.role!==role||m.superuser!==false||m.create_db!==false||m.create_role!==false||m.bypass_rls!==false||m.memberships!==0||m.owns_objects!==0||m.can_create_schema!==false||m.can_create_database!==false||m.rls_tables!==4||m.forced_tables!==4||m.version!==2)throw Error('Restricted isolated PostgreSQL target required');
}
export async function verifyRestrictedPool(pool:SqlPool,purpose:Purpose='runtime'):Promise<void>{
 const client=await pool.connect();try{
  const result=await client.query(`SELECT current_user AS role, r.rolsuper AS superuser, r.rolcreatedb AS create_db, r.rolcreaterole AS create_role, r.rolbypassrls AS bypass_rls,
   (SELECT count(*)::int FROM pg_auth_members WHERE member=r.oid) AS memberships,
   ((SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='lifeos_platform' AND c.relowner=r.oid)+(SELECT count(*) FROM pg_namespace WHERE nspname='lifeos_platform' AND nspowner=r.oid)+(SELECT count(*) FROM pg_database WHERE datname=current_database() AND datdba=r.oid))::int AS owns_objects,
   EXISTS(SELECT 1 FROM pg_namespace n WHERE n.nspname !~ '^pg_temp_' AND n.nspname !~ '^pg_toast_temp_' AND has_schema_privilege(current_user,n.oid,'CREATE')) AS can_create_schema,
   has_database_privilege(current_user,current_database(),'CREATE') AS can_create_database,
   (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='lifeos_platform' AND c.relname IN ('platform_source','platform_record','platform_history','platform_command') AND c.relrowsecurity) AS rls_tables,
   (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='lifeos_platform' AND c.relname IN ('platform_source','platform_record','platform_history','platform_command') AND c.relforcerowsecurity) AS forced_tables,
   (SELECT version FROM lifeos_platform.platform_meta) AS version FROM pg_roles r WHERE r.rolname=current_user`);
  if(result.rows.length!==1)throw Error('Restricted isolated PostgreSQL target required');assertRestrictedMetadata(result.rows[0],purpose);
  if(purpose==='synthetic-bootstrap'){
   const grants=await client.query(`SELECT
    has_table_privilege(current_user,'lifeos_platform.platform_user','SELECT') AND has_table_privilege(current_user,'lifeos_platform.platform_user','INSERT') AND
    has_table_privilege(current_user,'lifeos_platform.platform_account','SELECT') AND has_table_privilege(current_user,'lifeos_platform.platform_account','INSERT') AND has_table_privilege(current_user,'lifeos_platform.platform_meta','SELECT') AS required,
    EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='lifeos_platform' AND c.relkind IN ('r','p') AND
     CASE WHEN c.relname IN ('platform_user','platform_account') THEN has_table_privilege(current_user,c.oid,'UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR has_any_column_privilege(current_user,c.oid,'UPDATE,REFERENCES')
      WHEN c.relname='platform_meta' THEN has_table_privilege(current_user,c.oid,'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR has_any_column_privilege(current_user,c.oid,'INSERT,UPDATE,REFERENCES')
      ELSE has_table_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR has_any_column_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,REFERENCES') END) AS excessive`);
   if(grants.rows.length!==1||grants.rows[0].required!==true||grants.rows[0].excessive!==false)throw Error('Restricted synthetic bootstrap grants required');
  }
 }finally{client.release();}
}
const select=`SELECT r.id::text,r.owner_id,r.kind,r.inbox_id,r.draft,r.revision,r.created_at,r.updated_at,s.id::text AS source_id,s.external_id,s.version AS source_version,s.as_of,s.original
 FROM lifeos_platform.platform_record r JOIN lifeos_platform.platform_source s ON s.owner_id=r.owner_id AND s.id=r.source_id`;
function decode(row:Record<string,unknown>):StoredEntry{
 const iso=(value:unknown)=>new Date(value as string).toISOString();
 return{id:row.id as string,ownerId:row.owner_id as string,kind:row.kind as Kind,...(row.inbox_id?{inboxId:row.inbox_id as string}:{}),draft:row.draft as StoredEntry['draft'],source:{id:row.source_id as string,system:'website',externalId:row.external_id as string,version:row.source_version as number,asOf:iso(row.as_of),original:row.original},revision:row.revision as number,createdAt:iso(row.created_at),updatedAt:iso(row.updated_at),syncState:'draft',externalStatus:null};
}
/** Reuse the native decoder and original transaction client; no nested pool. */
export async function readPlatformEntryOnClient(client:SqlClient,owner:string,kind:Kind,id:string,lock=false):Promise<StoredEntry|null>{
 const result=await client.query(select+' WHERE r.owner_id=$1 AND r.kind=$2 AND r.id=$3'+(lock?' FOR UPDATE OF r':''),[owner,kind,id]);return result.rows[0]?decode(result.rows[0]):null;
}
export async function lockCurrentAgentGrant(client:SqlClient,owner:string,grant:AgentGrantBinding,requiredScopes:readonly OperationScope[],policyEnabled=false,articleEnabled=false):Promise<boolean>{
 if(grant.ownerId!==owner||grant.businessDataPolicy&&!policyEnabled)return false;
 if(requiresExplicitArticlePermission(grant.operationId,requiredScopes)){
  if(!articleEnabled||grant.businessDataPolicy||grant.oauthFence||grant.fileHandoff)return false;
  const article=await client.query('SELECT lifeos_agent.assert_article_grant($1,$2,$3,$4::text[],$5::text) AS allowed',[grant.grantId,owner,grant.spaceId,requiredScopes,grant.operationId??null]);
  return article.rows[0]?.allowed===true;
 }
 if(grant.oauthFence){
  if(grant.oauthFence.policy!==undefined&&(grant.oauthFence.policy!=='all-personal-business-v1'||grant.businessDataPolicy!=='all-personal-business-v1'))return false;
  const fn=grant.oauthFence.policy==='all-personal-business-v1'?'assert_policy_oauth_business_grant':'assert_oauth_business_grant';
  const oauth=await client.query(`SELECT lifeos_agent.${fn}($1,$2,$3,$4::jsonb,$5::text[],$6::text) AS allowed`,[grant.grantId,owner,grant.spaceId,JSON.stringify(grant.oauthFence),requiredScopes,grant.operationId??null]);if(oauth.rows[0]?.allowed!==true)return false;
 }
 if(requiredScopes.some(scope=>scope.startsWith('file-handoff:'))){
  const file=filePermissionSchema.safeParse(grant.fileHandoff);if(!file.success||!requiredScopes.every(scope=>file.data.scopes.includes(scope as never)))return false;
  const result=await client.query('SELECT lifeos_agent.assert_file_handoff_permission($1,$2,$3,$4,$5::text[],$6,$7) AS allowed',[grant.grantId,owner,grant.spaceId,file.data.revision,requiredScopes,grant.operationId??null,grant.oauthFence?null:file.data.consumer]);return result.rows[0]?.allowed===true;
 }
 const result=await client.query(policyEnabled?'SELECT lifeos_agent.assert_current_business_grant($1,$2,$3,$4::text[],$5::text,$6::text) AS allowed':'SELECT lifeos_agent.assert_business_grant($1,$2,$3,$4::text[]) AS allowed',[grant.grantId,grant.ownerId,grant.spaceId,requiredScopes,...(policyEnabled?[grant.businessDataPolicy??null,grant.operationId??null]:[])]);return result.rows[0]?.allowed===true;
}
export class PostgresPlatformRepository implements ClassificationRepository{
 private pool:SqlPool;private personalOwnerGate:boolean;private readonly agentWriteFenceEnabled:boolean;private readonly businessFeatures?:AgentModules;private readonly requirementEventsEnabled:boolean;
 private readonly recipeSelectionEnabled:boolean;private readonly namedTodoTopicApprovalEnabled:boolean;
 constructor(pool:SqlPool,personalOwnerGate=false,agentWriteFenceEnabled=false,businessFeatures?:AgentModules,requirementEventsEnabled=false,recipeSelectionEnabled=false,namedTodoTopicApprovalEnabled=false){this.namedTodoTopicApprovalEnabled=namedTodoTopicApprovalEnabled;this.recipeSelectionEnabled=recipeSelectionEnabled;this.requirementEventsEnabled=requirementEventsEnabled;this.businessFeatures=businessFeatures;this.pool=pool;this.personalOwnerGate=personalOwnerGate;this.agentWriteFenceEnabled=agentWriteFenceEnabled;}
 private async scoped<T>(owner:string,fn:(client:SqlClient)=>Promise<T>,consistentRead=false):Promise<T>{
  const client=await this.pool.connect();try{await client.query(consistentRead?'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY':'BEGIN ISOLATION LEVEL READ COMMITTED');await client.query("SELECT set_config('lifeos.owner_id',$1,true)",[owner]);const result=await fn(client);await client.query('COMMIT');return result;}catch(error){await client.query('ROLLBACK').catch(()=>undefined);throw error;}finally{client.release();}
 }
 async readWindow(owner:string,mode:WindowMode,position:WindowPosition,limit:number):Promise<WindowRow[]>{
  if(!['current','history'].includes(mode)||!Number.isInteger(limit)||limit<1||limit>101)throw new PlatformError(400,'INVALID_WINDOW_QUERY','分页范围无效。');
  const {anchor,after}=position;if(anchor)windowKey(anchor.at,anchor.id,anchor.revision,mode);if(after)windowKey(after.at,after.id,after.revision,mode);
  return this.scoped(owner,async c=>{
   if(mode==='history'){
    const rows=(await c.query(`SELECT h.snapshot,r.revision AS current_revision,r.kind AS current_kind,r.source_id::text AS current_source_id,to_char(h.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS key_at,h.record_id::text AS key_id,h.revision AS key_revision FROM lifeos_platform.platform_history h JOIN lifeos_platform.platform_record r ON r.owner_id=h.owner_id AND r.id=h.record_id WHERE h.owner_id=$1 AND r.owner_id=$1 AND ($3::timestamptz IS NULL OR (h.created_at,h.record_id,h.revision)<=($3::timestamptz,$4::uuid,$5::integer)) AND ($6::timestamptz IS NULL OR (h.created_at,h.record_id,h.revision)<($6::timestamptz,$7::uuid,$8::integer)) ORDER BY h.created_at DESC,h.record_id DESC,h.revision DESC LIMIT $2`,[owner,limit,anchor?.at??null,anchor?.id??null,anchor?.revision??null,after?.at??null,after?.id??null,after?.revision??null])).rows;
    return rows.map(row=>({entry:row.snapshot as StoredEntry,currentRevision:Number(row.current_revision),currentKind:row.current_kind as Kind,currentSourceId:row.current_source_id as string,key:windowKey(row.key_at,row.key_id,row.key_revision,mode)}));
   }
   const precise=select.replace('r.created_at,r.updated_at',`to_char(r.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at,to_char(r.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at`);
   const rows=(await c.query(precise+' WHERE r.owner_id=$1 AND ($3::timestamptz IS NULL OR (r.created_at,r.id)<=($3::timestamptz,$4::uuid)) AND ($5::timestamptz IS NULL OR (r.created_at,r.id)<($5::timestamptz,$6::uuid)) ORDER BY r.created_at DESC,r.id DESC LIMIT $2',[owner,limit,anchor?.at??null,anchor?.id??null,after?.at??null,after?.id??null])).rows;
   return rows.map(row=>{const entry=decode(row);entry.createdAt=String(row.created_at);entry.updatedAt=String(row.updated_at);return{entry,currentRevision:entry.revision,currentKind:entry.kind,currentSourceId:entry.source.id,key:windowKey(entry.createdAt,entry.id,0,mode)};});
  },true);
 }
 async readCurrentSnapshot(owner:string):Promise<StoredEntry[]>{return this.scoped(owner,async c=>(await c.query(select+' WHERE r.owner_id=$1 ORDER BY r.id LIMIT 10001',[owner])).rows.map(decode),true);}
 async readCurrentSnapshotBySource(owner:string,source:CurrentSnapshotSource):Promise<StoredEntry[]>{
  return this.scoped(owner,async client=>{
   const {rows}=await client.query(select+`
    WHERE r.owner_id=$1 AND s.original->>'spaceId'=$2 AND s.original->>'marker'=$3
    ORDER BY r.id LIMIT 10001`,[owner,source.spaceId,source.marker]);
   return rows.map(decode);
  },true);
 }
 async readRecipeSelectionSnapshot(owner:string,spaceId:string):Promise<StoredEntry[]>{
  if(!this.personalOwnerGate||!this.recipeSelectionEnabled)throw new PlatformError(503,'RECIPE_SELECTION_UNAVAILABLE','暂时无法核对个人菜谱。');
  return this.scoped(owner,async client=>(await client.query(select+`
   WHERE r.owner_id=$1 AND r.kind='inbox' AND s.original->>'spaceId'=$2
   AND (s.original->>'marker'=$3 OR r.draft ? 'recipeSelection')
   ORDER BY r.id LIMIT 10001`,[owner,spaceId,recipeSelectionMarker])).rows.map(decode),true);
 }
 async readRecentMemos(owner:string,space:string,canReadTopics:boolean){return this.scoped(owner,client=>queryRecentMemos(client,owner,space,canReadTopics),true);}
 async readTaskWorkspaceSnapshot(owner:string,spaceId:string,types:readonly TaskWorkspaceType[]):Promise<StoredEntry[]>{
  return this.scoped(owner,async client=>(await client.query(select+`
   WHERE r.owner_id=$1 AND s.original->>'spaceId'=$2 AND s.original->>'type'=ANY($3::text[])
   AND (
    (s.original->>'marker'='personal-manual-v1' AND r.kind=CASE WHEN s.original->>'type'='todo' THEN 'todo' ELSE 'inbox' END)
    OR (s.original->>'marker'='personal-apple-reminders-v1' AND s.original->>'type'='todo' AND r.kind='todo')
   )
   ORDER BY r.id LIMIT 10001`,[owner,spaceId,types])).rows.map(decode),true);
 }
 async list(owner:string,kind:Kind):Promise<StoredEntry[]>{return this.scoped(owner,async c=>(await c.query(select+' WHERE r.owner_id=$1 AND r.kind=$2 ORDER BY r.created_at DESC,r.id',[owner,kind])).rows.map(decode));}
 async exportSnapshot(owner:string):Promise<{entries:StoredEntry[];history:StoredEntry[]}>{return this.scoped(owner,async client=>({entries:(await client.query(select+' WHERE r.owner_id=$1 ORDER BY r.id',[owner])).rows.map(decode),history:(await client.query('SELECT snapshot FROM lifeos_platform.platform_history WHERE owner_id=$1 ORDER BY record_id,revision',[owner])).rows.map(row=>row.snapshot as StoredEntry)}),true);}
 async history(owner:string,kind:Kind,id:string):Promise<StoredEntry[]>{return this.scoped(owner,async client=>(await client.query('SELECT h.snapshot FROM lifeos_platform.platform_history h JOIN lifeos_platform.platform_record r ON r.owner_id=h.owner_id AND r.id=h.record_id WHERE h.owner_id=$1 AND r.kind=$2 AND h.record_id=$3 ORDER BY h.revision DESC LIMIT 100',[owner,kind,id])).rows.map(row=>row.snapshot as StoredEntry));}
 async readRecordRevision(owner:string,kind:Kind,id:string,sourceId:string,revision:number):Promise<StoredEntry|null>{
  return this.scoped(owner,async client=>{
   const result=await client.query(`SELECT h.snapshot FROM lifeos_platform.platform_history h
    JOIN lifeos_platform.platform_record r ON r.owner_id=h.owner_id AND r.id=h.record_id
    WHERE h.owner_id=$1 AND r.kind=$2 AND h.record_id=$3 AND r.source_id=$4
      AND h.revision=$5 AND r.revision>=h.revision`,[owner,kind,id,sourceId,revision]);
   return (result.rows[0]?.snapshot as StoredEntry|undefined)??null;
  },true);
 }
 async readImportedJournalOriginal(owner:string,spaceId:string,id:string,sourceId:string):Promise<StoredEntry|null>{
  return this.scoped(owner,async client=>{
   const {rows}=await client.query(`
    SELECT h.snapshot FROM lifeos_platform.platform_history h
    JOIN lifeos_platform.platform_record r ON r.owner_id=h.owner_id AND r.id=h.record_id
    JOIN lifeos_platform.platform_source s ON s.owner_id=r.owner_id AND s.id=r.source_id
    WHERE h.owner_id=$1 AND h.record_id=$3 AND h.revision=1 AND r.kind='inbox' AND s.id=$4
     AND s.original->>'spaceId'=$2 AND s.original->>'type'='journal'
     AND s.original->>'marker'='personal-manual-v1'
     AND s.original ? 'historicalDiary'`,[owner,spaceId,id,sourceId]);
   return rows[0] ? rows[0].snapshot as StoredEntry : null;
  },true);
 }
 async get(owner:string,kind:Kind,id:string):Promise<StoredEntry|null>{return this.scoped(owner,async c=>{const result=await c.query(select+' WHERE r.owner_id=$1 AND r.kind=$2 AND r.id=$3',[owner,kind,id]);return result.rows[0]?decode(result.rows[0]):null;});}
 async transaction<T>(owner:string,key:string,fn:(tx:Transaction)=>Promise<T>):Promise<T>{return this.transactionImpl(owner,key,(tx)=>fn(tx));}
 async classificationTransaction<T>(owner:string,spaceId:string,key:string,fn:(tx:ClassificationTransaction)=>Promise<T>):Promise<T>{
  if(!this.businessFeatures?.classification||!this.businessFeatures.organization||!this.personalOwnerGate)throw classificationUnavailable();
  return this.transactionImpl(owner,key,async(tx,client)=>{await verifyClassificationClient(client);await client.query("SELECT set_config('lifeos.classification_space_id',$1,true)",[spaceId]);return fn({...tx,...classificationQueries(client,owner,spaceId,key)});},classificationCommandKey(owner,spaceId,key));
 }
 private async transactionImpl<T>(owner:string,key:string,fn:(tx:Transaction,client:SqlClient)=>Promise<T>,commandLock=JSON.stringify([owner,key])):Promise<T>{return this.scoped(owner,async client=>{
  if(this.personalOwnerGate)await client.query('SELECT pg_advisory_xact_lock_shared(hashtextextended($1,0))',[ownerMaintenanceKey(owner)]);
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[commandLock]);
  const ordinaryGrants=this.businessFeatures?.businessDataPolicy||this.businessFeatures?.organization||this.businessFeatures?.requirements;
  const lockGrant=(grant:AgentGrantBinding,requiredScopes:readonly OperationScope[])=>lockCurrentAgentGrant(client,owner,grant,requiredScopes,this.businessFeatures?.businessDataPolicy,this.businessFeatures?.article);
  const tx:Transaction={
   ...(this.requirementEventsEnabled?{
    assertRequirementExecutionLease:async(binding:import('../requirement-events/transaction.ts').LeaseWriteBinding)=>assertPostgresExecutionLease(client,owner,binding),
    readRequirementExecutionCommand:(binding:import('../requirement-events/admission.ts').ExecutionCommandBinding)=>readExecutionCommand(client,owner,binding),
    projectRequirementExecution:(binding:import('../requirement-events/admission.ts').ExecutionProjectionBinding)=>projectPostgresExecution(client,owner,binding),
    admitRequirementExecution:(binding:import('../requirement-events/admission.ts').ExecutionAdmissionBinding)=>admitPostgresExecution(client,owner,binding),
   }:{}),
   lockRecordIdentity:async(kind,id)=>{await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[JSON.stringify(['record-identity-v1',owner,kind,id])]);},
   lockPersonalTopicCatalog:async spaceId=>{
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[JSON.stringify(['personal-topic-catalog-v1',owner,spaceId])]);
   },
   readPersonalTopicCatalog:async spaceId=>(await client.query(select+` WHERE r.owner_id=$1 AND r.kind='inbox'
    AND s.original->>'spaceId'=$2 AND s.original->>'type'='topic' AND s.original->>'marker'='personal-manual-v1'
    ORDER BY r.id LIMIT 10001`,[owner,spaceId])).rows.map(decode),
   lockOAuthAgentGrant:(grant,scopes)=>grant.oauthFence?lockGrant(grant,scopes):Promise.resolve(false),
   ...(ordinaryGrants?{lockAgentGrant:lockGrant}:{}),
   ...(this.namedTodoTopicApprovalEnabled&&this.personalOwnerGate&&this.agentWriteFenceEnabled&&
     this.businessFeatures?.businessDataPolicy&&this.businessFeatures.organization?{
    lockNamedTodoTopicApproval:async(approval:NamedTodoTopicApproval)=>{
     if(approval.ownerId!==owner)return false;
     const checked=await client.query('SELECT lifeos_agent.assert_named_todo_topic_approval($1,$2,$3,$4,$5,$6::text[],$7::text[]) AS allowed',[
      approval.grantId,owner,approval.spaceId,approval.operationId,approval.revision,approval.requiredScopes,approval.requiredOperations,
     ]);
     return checked.rows.length===1&&checked.rows[0]?.allowed===true;
    },
   }:{}),
   ...(this.personalOwnerGate&&this.agentWriteFenceEnabled&&this.businessFeatures?.businessDataPolicy?{
    lockCookingPlanCalendarGrant:async(grant:Readonly<{grantId:string;ownerId:string;spaceId:string}>)=>{
     if(grant.ownerId!==owner)return false;
     const result=await client.query('SELECT lifeos_agent.assert_cooking_plan_calendar_grant($1,$2,$3) AS allowed',
      [grant.grantId,owner,grant.spaceId]);
     return result.rows.length===1&&result.rows[0]?.allowed===true;
    },
   }:{}),
   ...(this.recipeSelectionEnabled&&this.businessFeatures?.recipeSelection?{lockRecipeSelectionAgentGrant:async(grant:AgentGrantBinding,scopes:readonly OperationScope[])=>{
    if(grant.ownerId!==owner||grant.businessDataPolicy||grant.oauthFence||grant.fileHandoff||!requiresExplicitRecipeSelectionPermission(grant.operationId,scopes))return false;
    const checked=await client.query('SELECT lifeos_agent.assert_recipe_selection_grant($1,$2,$3,$4::text[],$5::text) AS allowed',[grant.grantId,owner,grant.spaceId,scopes,grant.operationId??null]);
    return checked.rows[0]?.allowed===true;
   }}:{}),
   ...(this.businessFeatures?.article?{lockArticleAgentGrant:(grant:AgentGrantBinding,scopes:readonly OperationScope[])=>requiresExplicitArticlePermission(grant.operationId,scopes)?lockGrant(grant,scopes):Promise.resolve(false)}:{}),
   ...(this.agentWriteFenceEnabled?{lockAgentTodoWriteGrant:async(grant:Readonly<{grantId:string;ownerId:string;spaceId:string}>)=>{
    if(grant.ownerId!==owner)return false;
    const result=await client.query('SELECT lifeos_agent.assert_todo_write_grant($1,$2,$3) AS allowed',[grant.grantId,grant.ownerId,grant.spaceId]);
    return result.rows[0]?.allowed===true;
   }}:{}),
   peek:async(kind,id)=>{const result=await client.query(select+' WHERE r.owner_id=$1 AND r.kind=$2 AND r.id=$3',[owner,kind,id]);return result.rows[0]?decode(result.rows[0]):null;},
   derivedTodo:async(id)=>{const result=await client.query(select+" WHERE r.owner_id=$1 AND r.kind='todo' AND r.inbox_id=$2",[owner,id]);return result.rows[0]?decode(result.rows[0]):null;},
   get:(kind,id)=>readPlatformEntryOnClient(client,owner,kind,id,true),
   refundsFor:async(id)=>(await client.query(select+" WHERE r.owner_id=$1 AND r.kind='finance' AND r.original_entry_id=$2",[owner,id])).rows.map(decode),
   receipt:async()=>{const result=await client.query('SELECT digest,response FROM lifeos_platform.platform_command WHERE owner_id=$1 AND command_key=$2',[owner,key]);return result.rows[0]?{digest:result.rows[0].digest,result:result.rows[0].response} as Receipt:null;},
   saveReceipt:async value=>{await client.query('INSERT INTO lifeos_platform.platform_command(owner_id,command_key,digest,response) VALUES($1,$2,$3,$4::jsonb)',[owner,key,value.digest,JSON.stringify(value.result)]);},
   write:async(entry,raw,create)=>{
    if(entry.ownerId!==owner)throw new PlatformError(404,'NOT_FOUND','没有可访问的记录。');
    const originalId='kind' in entry.draft?entry.draft.originalEntryId:null;
    if(create){
     await client.query('INSERT INTO lifeos_platform.platform_source(owner_id,id,system,external_id,version,as_of,original) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb)',[owner,entry.source.id,entry.source.system,entry.source.externalId,entry.source.version,entry.source.asOf,JSON.stringify(entry.source.original)]);
     await client.query('INSERT INTO lifeos_platform.platform_record(owner_id,id,kind,source_id,draft,revision,created_at,updated_at,original_entry_id,inbox_id) VALUES($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9,$10)',[owner,entry.id,entry.kind,entry.source.id,JSON.stringify(entry.draft),entry.revision,entry.createdAt,entry.updatedAt,originalId,entry.inboxId??null]);
    }else{
     const result=await client.query('UPDATE lifeos_platform.platform_record SET draft=$4::jsonb,revision=$5,updated_at=$6,original_entry_id=$7 WHERE owner_id=$1 AND id=$2 AND kind=$3 AND revision=$8',[owner,entry.id,entry.kind,JSON.stringify(entry.draft),entry.revision,entry.updatedAt,originalId,entry.revision-1]);
     if(result.rowCount!==1)throw new PlatformError(409,'REVISION_CONFLICT','记录已更新，请读取当前版本再核对。');
    }
    await client.query('INSERT INTO lifeos_platform.platform_history(owner_id,record_id,revision,raw,snapshot,created_at) VALUES($1,$2,$3,$4::jsonb,$5::jsonb,$6)',[owner,entry.id,entry.revision,JSON.stringify(raw),JSON.stringify(entry),entry.updatedAt]);
   },
  };return fn(tx,client);
 });}
}
