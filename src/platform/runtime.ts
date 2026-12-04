import{PostgresLearningRepository,verifyLearningPostgres}from'../personal-learning/postgres.ts';
import{LearningService}from'../personal-learning/service.ts';
import type{LearningRuntime}from'../personal-learning/http.ts';
import{PlatformError}from'./domain.ts';
import {verifySessionDurationPool} from '../session-duration/readiness.ts';
import {ownerDeviceSessions} from '../session-duration/owner-access.ts';
import {readBusinessOAuthConfig,type BusinessOAuthConfig} from '../business-mcp-oauth/boundary.ts';
import {readFileHandoffConfig} from '../file-handoff/config.ts';
import {createFileHandoffRuntime,type FileHandoffRuntime} from '../file-handoff/runtime.ts';
import {BusinessOAuthLedger} from '../business-mcp-oauth/ledger.ts';
import {verifyBusinessOAuthPool} from '../business-mcp-oauth/readiness.ts';
import {handleBusinessOAuthRequest} from '../business-mcp-oauth/runtime.ts';
import {isBusinessOAuthRoute} from '../business-mcp-oauth/http.ts';
import {readAgentBusinessModules} from '../agent-api/config.ts';
import {getAgentGrantReader,verifyAgentBusinessReadiness} from '../agent-api/runtime.ts';
import {ClassificationService,classificationPolicyRevision} from '../personal-candidate/classification-service.ts';
import {verifyClassificationPool} from '../personal-candidate/classification-postgres.ts';
import{createOwnerAuthority}from'../agent-authority/owner-adapter.ts';
import{verifyOwnerMfaPool}from'../personal-candidate/owner-mfa.ts';
import{ownerRecoveryLock,ownerRecoveryRateLimit}from'../personal-candidate/owner-recovery-lock.ts';
import{ownerRecoveryAccess,ownerRecoveryUnavailable}from'../personal-candidate/owner-recovery-access.ts';
import{readRecoveryCapability}from'../personal-candidate/owner-recovery-capability.ts';
import{ownerAccountAccess,readOwnerAccountAccess}from'../personal-candidate/account-access.ts';
import{personalAuthPolicy}from'../personal-candidate/auth-policy.ts';
import{readPersonalConfig,type PersonalConfig}from'../personal-candidate/config.ts';
import{createPersonalPlatformHandler,requirePersonalBusinessWrite,requirePersonalWritePermit}from'../personal-candidate/runtime-http.ts';
import{cookingPlansEnabled}from'../cooking/plan-config.ts';
import{createCookingPlanHandler}from'../cooking/plan-http.ts';
import{readPostgresCookingPlanEvidence}from'../cooking/plan-postgres.ts';
import{CookingPlanService}from'../cooking/plan-service.ts';
import{initializeCaptureRuns}from'../capture-runs-candidate/runtime.ts';
import{readChatCandidateFlag}from'../chat-candidate/config.ts';import{ChatService,closedChatProviderSelector}from'../chat-candidate/service.ts';import{PostgresChatRepository,verifyChatPool}from'../chat-candidate/postgres.ts';
import{readPlatformConfig,type PlatformConfig}from'./config.ts';import{createPlatformAuth,readOwnerDataSession,readOwnerPrincipal,readVerifiedOwnerSession,readOwnerMfaState,type OwnerMfaState,authRequest}from'./auth.ts';import{PostgresPlatformRepository,verifyRestrictedPool,type SqlPool}from'./postgres.ts';import{createPlatformHandler}from'./http.ts';
import{readAISettingsRuntimeConfig}from'./ai-settings-config.ts';import{verifyAISettingsPool,PostgresAISettingsRepository}from'./ai-settings-postgres.ts';import{loadAISecretVault}from'./ai-secret-vault.ts';import{AISettingsService}from'./ai-settings-service.ts';
import{readCalendarCandidateFlag}from'./calendar-config.ts';import{CalendarService}from'../calendar-candidate/service.ts';import{PostgresCalendarRepository,verifyCalendarPool}from'../calendar-candidate/postgres.ts';
type Runtime={learning?:LearningRuntime;businessOAuth?:{config:BusinessOAuthConfig;ledger:BusinessOAuthLedger};pool:SqlPool;ownerReadPool?:SqlPool;recovery?:ReturnType<typeof ownerRecoveryAccess>;passwordChangeAllowed?:boolean;personal?:PersonalConfig;readAuth?:ReturnType<typeof createPlatformAuth>;ownerAuthority?:ReturnType<typeof createOwnerAuthority>;config:PlatformConfig;auth:ReturnType<typeof createPlatformAuth>;handler:ReturnType<typeof createPlatformHandler>};
let pending:Promise<Runtime>|undefined;
async function buildRuntime(config:PlatformConfig):Promise<Runtime>{
 const{Pool}=await import('pg');const pool=new Pool({connectionString:config.databaseURL,max:3,connectionTimeoutMillis:2000,statement_timeout:5000,idle_in_transaction_session_timeout:5000,lock_timeout:2000,allowExitOnIdle:true,options:'-c search_path=pg_catalog,lifeos_platform'});let ownerReadPool:typeof pool|undefined,learningReadPool:typeof pool|undefined;
 try{await verifyRestrictedPool(pool as SqlPool);const personal=readPersonalConfig(process.env,config);if(personal)await verifyOwnerMfaPool(pool as SqlPool);if(personal&&config.sessionDuration)await verifySessionDurationPool(pool as SqlPool);let businessOAuth:Runtime['businessOAuth'];if(personal)try{const oauth=readBusinessOAuthConfig(process.env,config.baseURL);if(oauth){await verifyBusinessOAuthPool(pool as SqlPool,oauth,{ownerId:personal.ownerId,ownerEmail:config.ownerEmail,spaceId:personal.spaceId});businessOAuth={config:oauth,ledger:new BusinessOAuthLedger(pool as SqlPool,oauth,personal.ownerId,personal.spaceId)};}}catch{/* Optional OAuth qualification never closes the original owner/API key entrypoints. */}const auth=createPlatformAuth(config,pool,personal?{...(businessOAuth?{businessOAuth:businessOAuth.config}:{}),sessionDuration:!!config.sessionDuration,requireMfa:true,forceSecureCookies:true,disableSessionRefresh:true,assertSessionWrite:personalAuthPolicy(process.env,async()=>requirePersonalWritePermit(personal,process.env.LIFEOS_REVIEW_GIT_SHA??'')).assertSessionWrite}:{}),repository=new PostgresPlatformRepository(pool as SqlPool,!!personal,false,undefined,false,personal?.recipeSelectionEnabled===true);let aiSettings:AISettingsService|undefined,aiSettingsUnavailableReason:string|undefined;
  if(personal){const modules=readAgentBusinessModules(process.env,personal);const learningEnabled=personal.learningEnabled===true;
   const cookingPlanEnabled=personal.calendarEnabled===true&&cookingPlansEnabled(process.env.LIFEOS_PERSONAL_COOKING_PLANS);
   // Collection writes recheck the owner inside a transaction, like classification.
   if(modules.classification||personal.recipeSelectionEnabled===true){ownerReadPool=new Pool({connectionString:config.databaseURL,max:2,connectionTimeoutMillis:2000,statement_timeout:5000,idle_in_transaction_session_timeout:5000,lock_timeout:2000,allowExitOnIdle:true,options:'-c search_path=pg_catalog,lifeos_platform'});await verifyRestrictedPool(ownerReadPool as SqlPool);await verifyOwnerMfaPool(ownerReadPool as SqlPool);}
   if(cookingPlanEnabled&&!ownerReadPool){
    const reads=new Pool({connectionString:config.databaseURL,max:2,connectionTimeoutMillis:2000,statement_timeout:5000,
     idle_in_transaction_session_timeout:5000,lock_timeout:2000,allowExitOnIdle:true,options:'-c search_path=pg_catalog,lifeos_platform'});
    try{await verifyRestrictedPool(reads as SqlPool);await verifyOwnerMfaPool(reads as SqlPool);ownerReadPool=reads;}
    catch{await reads.end().catch(()=>undefined);}
   }
   const readAuth=createPlatformAuth(config,ownerReadPool??pool,{requireMfa:true,forceSecureCookies:true,disableSessionRefresh:true,readOnlySessions:true,sessionDuration:!!config.sessionDuration});let passwordChangeAllowed=false;if(readOwnerAccountAccess(process.env)){try{const grants=await pool.query(`SELECT has_column_privilege(current_user,'lifeos_platform.platform_account','password','UPDATE') AND has_column_privilege(current_user,'lifeos_platform.platform_account','updatedAt','UPDATE') AND has_table_privilege(current_user,'lifeos_platform.platform_session','DELETE') AS allowed`);passwordChangeAllowed=grants.rows[0]?.allowed===true;}catch{}}
   const account=ownerAccountAccess(config,auth,{enabled:passwordChangeAllowed,withOwnerLock:ownerRecoveryLock(pool as SqlPool,config.ownerId),readOwner:async headers=>config.sessionDuration?(await readVerifiedOwnerSession(readAuth,config,headers))?.principal.userId??null:(await readOwnerPrincipal(readAuth,config,headers))?.userId??null});const recovery=ownerRecoveryAccess(config,pool,{capability:()=>readRecoveryCapability(pool,personal),withOwnerLock:ownerRecoveryLock(pool as SqlPool,config.ownerId),limit:ownerRecoveryRateLimit(pool as SqlPool,config.ownerId)});
   const ownerAuthority=createOwnerAuthority(readAuth,config,personal,modules.classification?async id=>{const reader=await getAgentGrantReader();return reader?reader(id):null;}:undefined);
   const classification=modules.classification?{authority:ownerAuthority,service:new ClassificationService(new PostgresPlatformRepository(pool as SqlPool,true,true,modules),personal,{authority:ownerAuthority,assertReady:async()=>{if(!['todo','project','domain','topic'].every(type=>personal.allowedTypes.includes(type as typeof personal.allowedTypes[number])))throw Error('Classification types unavailable');await verifyAgentBusinessReadiness(pool);await verifyClassificationPool(pool as SqlPool);},assertWritable:async()=>requirePersonalBusinessWrite(personal,process.env.LIFEOS_REVIEW_GIT_SHA??''),policyRevision:()=>classificationPolicyRevision(personal)})}:undefined;
   let fileHandoff:FileHandoffRuntime|undefined;
   if(modules.fileHandoff)try{const files=readFileHandoffConfig(process.env);if(files)fileHandoff=await createFileHandoffRuntime(pool as SqlPool,personal,files,modules.businessDataPolicy,async()=>requirePersonalBusinessWrite(personal,process.env.LIFEOS_REVIEW_GIT_SHA??''));}catch{/* Keep the optional input closed without closing unrelated native records. */}
   let learning:LearningRuntime|undefined;
   if(learningEnabled)try{
    await verifyLearningPostgres(pool as SqlPool);
    // Authorization inside the serialized vocabulary write never consumes its held writer pool.
    let learningAuth=readAuth;
    if(!ownerReadPool){
     learningReadPool=new Pool({connectionString:config.databaseURL,max:2,connectionTimeoutMillis:2000,statement_timeout:5000,
      idle_in_transaction_session_timeout:5000,lock_timeout:2000,allowExitOnIdle:true,options:'-c search_path=pg_catalog,lifeos_platform'});
     await verifyRestrictedPool(learningReadPool as SqlPool);
     await verifyOwnerMfaPool(learningReadPool as SqlPool);
     learningAuth=createPlatformAuth(config,learningReadPool,{requireMfa:true,forceSecureCookies:true,disableSessionRefresh:true,readOnlySessions:true,sessionDuration:!!config.sessionDuration});
    }
    learning={baseURL:config.baseURL,service:new LearningService(new PostgresLearningRepository(pool as SqlPool)),
     authorize:async(request,write)=>{
      if(!await readOwnerPrincipal(learningAuth,config,request.headers))throw new PlatformError(403,'LEARNING_ACCESS_DENIED','学习权限不可用。');
      let writable=false;
      try{requirePersonalBusinessWrite(personal,process.env.LIFEOS_REVIEW_GIT_SHA??'');writable=true;}catch{}
      if(write&&!writable)throw new PlatformError(403,'LEARNING_ACCESS_DENIED','学习写入未启用。');
      return {binding:{ownerId:personal.ownerId,spaceId:personal.spaceId},writable};
     }};
   }catch{await learningReadPool?.end().catch(()=>undefined);learningReadPool=undefined;}
   const records=createPersonalPlatformHandler({repository,classification,...(fileHandoff?{fileHandoff:{runtime:fileHandoff,authority:ownerAuthority}}:{}),config:personal,storageVerified:true,fileIndexManifest:process.env.LIFEOS_PERSONAL_FILE_INDEX_MANIFEST,sessions:{read:headers=>readPersonalOwnerPrincipal(readAuth,config,headers)},taskSnapshotValidation:{key:config.secret,readSession:headers=>readOwnerDataSession(readAuth,config,headers)},assertWritable:async()=>requirePersonalBusinessWrite(personal,process.env.LIFEOS_REVIEW_GIT_SHA??'')});
   const resolvePlanOwner=async(request:Request)=>(await readPersonalOwnerPrincipal(readAuth,config,request.headers))?.userId??null;
   const plans=createCookingPlanHandler({baseURL:config.baseURL,
    service:cookingPlanEnabled&&ownerReadPool?new CookingPlanService(repository,personal,readPostgresCookingPlanEvidence(ownerReadPool as SqlPool)):undefined,
    resolveOwner:resolvePlanOwner,assertOwner:async(owner,request)=>{
     if(owner!==personal.ownerId||await resolvePlanOwner(request)!==owner)throw new PlatformError(403,'OWNER_ONLY','需要当前本人会话。');
    },
    assertWritable:async()=>requirePersonalBusinessWrite(personal,process.env.LIFEOS_REVIEW_GIT_SHA??''),
   });
   return{...(learning?{learning}:{}),...(businessOAuth?{businessOAuth}:{}),pool:pool as SqlPool,...(ownerReadPool?{ownerReadPool:ownerReadPool as SqlPool}:{}),config,personal,auth,readAuth,ownerAuthority,passwordChangeAllowed,recovery,handler:async request=>new URL(request.url).pathname==='/api/platform/personal/password'?account(request):await plans(request)??records(request)};}
  try{const ai=readAISettingsRuntimeConfig(process.env,config.baseURL);if(ai){await verifyAISettingsPool(pool as SqlPool);aiSettings=new AISettingsService(new PostgresAISettingsRepository(pool as SqlPool),ai.masterKeyFile?loadAISecretVault(ai.masterKeyFile):null,{baseURL:config.baseURL,...ai});}}catch{aiSettingsUnavailableReason='AI 配置存储初始化未通过，其他记录服务不受此项影响。';}
  let calendar:CalendarService|undefined;try{if(readCalendarCandidateFlag(process.env)){await verifyCalendarPool(pool as SqlPool);calendar=new CalendarService(new PostgresCalendarRepository(pool as SqlPool));}}catch{/* The optional calendar remains unavailable; core records keep their verified adapter. */}
  let chat:ChatService|undefined;try{if(readChatCandidateFlag(process.env)){await verifyChatPool(pool as SqlPool);chat=new ChatService(new PostgresChatRepository(pool as SqlPool),aiSettings??closedChatProviderSelector);}}catch{/* Optional chat remains unavailable; independent records and settings stay usable. */}
  const captureRuns=(await initializeCaptureRuns(process.env,pool as SqlPool)).repository;
  return{pool:pool as SqlPool,config,auth,handler:createPlatformHandler({repository,sessions:{read:headers=>readOwnerPrincipal(auth,config,headers)},baseURL:config.baseURL,storageVerified:true,aiSettings,aiSettingsUnavailableReason,calendar,chat,captureRuns,owner:{id:config.ownerId,email:config.ownerEmail}})};}catch(error){await Promise.allSettled([pool.end(),ownerReadPool?.end(),learningReadPool?.end()]);throw error;}
}
async function runtime():Promise<Runtime|null>{const config=readPlatformConfig(process.env);if(!config)return null;if(!pending)pending=buildRuntime(config).catch(error=>{pending=undefined;throw error;});return pending;}
export async function getPlatformLearningRuntime(){
 try{
  const config=readPlatformConfig(process.env);
  if(!config||readPersonalConfig(process.env,config)?.learningEnabled!==true)return null;
  return (await runtime())?.learning??null;
 }catch{return null;}
}
export async function readPlatformRecipeSelectionCapability(){
 try{const personal=(await runtime())?.personal;return personal?.cookingEnabled===true&&personal.recipeSelectionEnabled===true;}catch{return false;}
}
export async function getPlatformOwnerAuthority(){try{return (await runtime())?.ownerAuthority??null;}catch{return null;}}
async function readPersonalOwnerPrincipal(auth:ReturnType<typeof createPlatformAuth>,config:PlatformConfig,headers:Headers){
 const state=await readOwnerMfaState(auth,config,headers);
 if(state.kind==='unavailable')throw new Error('OWNER_AUTH_UNAVAILABLE');
 return state.kind==='ready'?state.principal:null;
}
export async function readPlatformPagePrincipal(headers:Headers,{distinguishUnavailable=false}={}){
 const value=await runtime();
 if(!value)return null;
 const auth=value.readAuth??value.auth;
 return value.personal&&distinguishUnavailable
  ?readPersonalOwnerPrincipal(auth,value.config,headers)
  :readOwnerPrincipal(auth,value.config,headers);
}
const unavailable=()=>Response.json({error:{code:'PLATFORM_UNAVAILABLE',message:'此隔离候选尚未配置可用的身份与 PostgreSQL 服务。'}},{status:503,headers:{'Cache-Control':'private, no-store','Vary':'Cookie'}});
export async function handlePlatformRequest(request:Request):Promise<Response>{const recoveryPath=new URL(request.url).pathname==='/api/platform/personal/recover-password';try{const value=await runtime();if(recoveryPath)return value?.recovery?value.recovery.handle(request):ownerRecoveryUnavailable();return value?value.handler(request):unavailable();}catch{return recoveryPath?ownerRecoveryUnavailable():unavailable();}}
export async function readPlatformRecoveryCapability(){try{const value=await runtime();return value?.recovery?await value.recovery.capability():{enabled:false};}catch{return{enabled:false};}}
export async function handlePlatformAuthRequest(request:Request):Promise<Response>{
 if(isBusinessOAuthRoute(new URL(request.url).pathname))return handleBusinessOAuthRequest(request);
 try{const value=await runtime();if(!value)return unavailable();if(value.personal&&value.config.sessionDuration&&new URL(request.url).pathname==='/api/platform/auth/device-sessions')return ownerDeviceSessions({auth:value.auth,readAuth:value.readAuth!,config:value.config,withOwnerLock:ownerRecoveryLock(value.pool,value.config.ownerId)})(request);return authRequest(request,value.config,r=>(request.method==='GET'?value.readAuth??value.auth:value.auth).handler(r),value.personal?{sessionDuration:!!value.config.sessionDuration,requireMfa:true,readMfaState:headers=>readOwnerMfaState(value.readAuth!,value.config,headers),withOwnerLock:ownerRecoveryLock(value.pool,value.config.ownerId),trustedDeviceCookieNames:await nativeCookieNames(value.auth,'trust_device'),sessionCookieNames:[(await value.auth.$context).authCookies.sessionToken.name],twoFactorCookieNames:[(await value.auth.$context).createAuthCookie('two_factor').name],ownerLoginAlias:readOwnerAccountAccess(process.env)?(value.personal.ownerAlias??'owner'):undefined,assertWrite:personalAuthPolicy(process.env,async()=>requirePersonalWritePermit(value.personal!,process.env.LIFEOS_REVIEW_GIT_SHA??'')).assertSessionWrite}:{});}catch{return unavailable();}
}
export async function readPlatformLoginCapability(){const {loginCapability}=await import('./page-access.ts');try{const value=await runtime();if(!value)return loginCapability(null,false,false);let writable=false;if(value.personal)try{requirePersonalBusinessWrite(value.personal,process.env.LIFEOS_REVIEW_GIT_SHA??'');writable=true;}catch{}const capability=loginCapability(value.config,!!value.personal,value.personal?personalAuthPolicy(process.env,async()=>{}).loginAllowed(writable):writable,value.personal?.transport==='ssh-loopback');return{...capability,...(value.personal&&value.config.sessionDuration?{sessionDuration:true}:{}),...(value.personal&&readOwnerAccountAccess(process.env)?{ownerAlias:value.personal.ownerAlias??'owner'}:{})};}catch{return loginCapability(null,false,false);}}

export async function readPlatformPasswordCapability(){try{return(await runtime())?.passwordChangeAllowed===true;}catch{return false;}}

async function nativeCookieNames(auth:ReturnType<typeof createPlatformAuth>,kind:string){const name=(await auth.$context).createAuthCookie(kind).name,base=name.replace(/^__Secure-/,'');return[...new Set([name,base,'__Secure-'+base])];}
export async function readPlatformMfaState(headers:Headers):Promise<OwnerMfaState>{try{const value=await runtime();return value?.personal?readOwnerMfaState(value.readAuth!,value.config,headers):{kind:'unavailable'};}catch{return{kind:'unavailable'};}}

/** Internal server-only context, reusing the same owner authentication instance. */
export async function getPlatformBusinessOAuthContext(){const value=await runtime();return value?.businessOAuth&&value.personal?{...value.businessOAuth,auth:value.auth,platform:value.config,pool:value.pool,personal:value.personal,readAuth:value.readAuth??value.auth}:null;}
