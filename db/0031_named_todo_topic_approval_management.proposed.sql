-- Source proposal. Existing keys, policy, approved operations and 0030 fences remain intact.
BEGIN;
SET LOCAL search_path=pg_catalog,pg_temp;
DO $$
BEGIN
 IF current_setting('lifeos.named_todo_topic_management_migration',true) IS DISTINCT FROM 'named-todo-topic-approval-v1'
 OR current_setting('lifeos.agent_expected_database',true) IS DISTINCT FROM current_database()
 OR current_setting('lifeos.agent_expected_owner',true) IS DISTINCT FROM (SELECT owner_id FROM lifeos_agent.key_management_binding)
 OR current_setting('lifeos.agent_expected_space',true) IS DISTINCT FROM (SELECT space_id FROM lifeos_agent.key_management_binding)
 OR (SELECT count(*) FROM lifeos_agent.key_management_binding)<>1
 OR current_user IN ('lifeos_platform_candidate_runtime','lifeos_platform_candidate_bootstrap','lifeos_agent_issuer','lifeos_agent_verifier','lifeos_agent_key_manager')
 OR EXISTS(SELECT 1 FROM pg_class c WHERE c.oid IN (
   'lifeos_agent.apikey'::regclass,'lifeos_agent.key_management_binding'::regclass,'lifeos_agent.business_policy_control'::regclass,
   'lifeos_agent.business_policy_operation'::regclass,'lifeos_agent.named_todo_topic_approval'::regclass)
   AND c.relowner IS DISTINCT FROM (SELECT oid FROM pg_roles WHERE rolname=current_user))
 OR EXISTS(SELECT 1 FROM pg_class c WHERE c.oid IN (
   'lifeos_platform.platform_session'::regclass,'lifeos_platform.platform_user'::regclass,'lifeos_platform.platform_two_factor'::regclass)
   AND (NOT has_table_privilege(current_user,c.oid,'SELECT') OR NOT has_any_column_privilege(current_user,c.oid,'UPDATE')))
 OR to_regprocedure('lifeos_agent.verify_management_session(text,text,text)') IS NULL
 OR to_regprocedure('lifeos_agent.current_managed_grant_digest(text)') IS NULL
 OR to_regprocedure('lifeos_agent.assert_named_todo_topic_approval(text,text,text,text,integer,text[],text[])') IS NULL
 THEN RAISE EXCEPTION 'Exact target and the original named Todo approval migration owner are required'; END IF;
END
$$;

-- These immutable receipts also audit the owner-confirmed approval commands.
-- Keys may still be removed by their original expiry cleanup.
CREATE TABLE lifeos_agent.named_todo_topic_approval_command(
 grant_id text NOT NULL, owner_id text NOT NULL, space_id text NOT NULL,
 operation_id text NOT NULL CHECK(operation_id IN ('createTodoWithTopicNames','updateTodoWithTopicNames')),
 command_id uuid NOT NULL,
 expected_grant_digest text NOT NULL CHECK(expected_grant_digest ~ '^[a-f0-9]{64}$'),
 expected_revision integer NOT NULL CHECK(expected_revision>=0),
 resulting_revision integer NOT NULL CHECK(resulting_revision>=expected_revision AND resulting_revision::bigint<=expected_revision::bigint+1),
 approved boolean NOT NULL CHECK(resulting_revision>0 OR NOT approved),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(grant_id,owner_id,space_id,operation_id,command_id)
);
REVOKE ALL ON lifeos_agent.named_todo_topic_approval_command FROM
 PUBLIC,lifeos_platform_candidate_runtime,lifeos_platform_candidate_bootstrap,
 lifeos_agent_issuer,lifeos_agent_verifier,lifeos_agent_key_manager;

CREATE FUNCTION lifeos_agent.read_managed_named_todo_topic_approval(
 session_token text,g text,o text,email text,s text,named_operation text,lookup_command uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $named_management_read$
DECLARE result jsonb;
BEGIN
 IF lifeos_agent.key_management_binding_matches(o,s) IS NOT TRUE
 OR lifeos_agent.verify_management_session(session_token,o,email) IS NOT TRUE
 THEN RAISE EXCEPTION 'Current owner MFA required' USING ERRCODE='LG401'; END IF;
 IF named_operation IS NULL OR named_operation NOT IN ('createTodoWithTopicNames','updateTodoWithTopicNames')
 THEN RAISE EXCEPTION 'Invalid named operation' USING ERRCODE='LG400'; END IF;
 SELECT jsonb_build_object('approval',jsonb_build_object('id',g,'operationId',named_operation,
   'grantDigest',lifeos_agent.current_managed_grant_digest(g),'revision',COALESCE(a.revision,0),'approved',COALESCE(a.approved,false)),
  'receipt',CASE WHEN c.command_id IS NOT NULL THEN jsonb_build_object('id',c.grant_id,'operationId',c.operation_id,'commandId',c.command_id,
   'expectedGrantDigest',c.expected_grant_digest,'expectedApprovalRevision',c.expected_revision,
   'revision',c.resulting_revision,'approved',c.approved) END) INTO result
 FROM lifeos_agent.apikey k
 LEFT JOIN lifeos_agent.named_todo_topic_approval a ON a.grant_id=k.id AND a.owner_id=o AND a.space_id=s AND a.operation_id=named_operation
 LEFT JOIN lifeos_agent.named_todo_topic_approval_command c ON c.grant_id=k.id AND c.owner_id=o AND c.space_id=s
  AND c.operation_id=named_operation AND c.command_id=lookup_command
 WHERE k.id=g AND k."configId"='default' AND k."referenceId"=o AND k.metadata::jsonb->>'spaceId'=s
  AND lifeos_agent.verify_management_session(session_token,o,email) IS TRUE;
 IF result IS NULL THEN
  IF lifeos_agent.verify_management_session(session_token,o,email) IS NOT TRUE
  THEN RAISE EXCEPTION 'Current owner MFA required' USING ERRCODE='LG401'; END IF;
  RAISE EXCEPTION 'Grant unavailable' USING ERRCODE='LG404';
 END IF;
 RETURN result;
END
$named_management_read$;

CREATE FUNCTION lifeos_agent.set_managed_named_todo_topic_approval(
 session_token text,g text,o text,email text,s text,named_operation text,
 expected_grant_digest text,expected_revision integer,requested_approval boolean,command uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $named_management_write$
DECLARE todo_operation text;
 current_approval lifeos_agent.named_todo_topic_approval%ROWTYPE;
 prior lifeos_agent.named_todo_topic_approval_command%ROWTYPE; next_revision integer;
BEGIN
 IF lifeos_agent.key_management_binding_matches(o,s) IS NOT TRUE
 OR lifeos_agent.verify_management_session(session_token,o,email) IS NOT TRUE
 THEN RAISE EXCEPTION 'Current owner MFA required' USING ERRCODE='LG401'; END IF;
 todo_operation:=CASE named_operation WHEN 'createTodoWithTopicNames' THEN 'createTodo' WHEN 'updateTodoWithTopicNames' THEN 'updateTodo' END;
 IF todo_operation IS NULL OR expected_grant_digest IS NULL OR expected_grant_digest !~ '^[a-f0-9]{64}$'
 OR expected_revision IS NULL OR expected_revision<0 OR requested_approval IS NULL OR command IS NULL
 THEN RAISE EXCEPTION 'Invalid named approval command' USING ERRCODE='LG400'; END IF;

 -- Serialize against the original writer with its control -> operations -> grant -> approval order.
 PERFORM pg_advisory_xact_lock_shared(hashtextextended('lifeos:personal-owner-maintenance:v1:'||o,0));
 PERFORM 1 FROM lifeos_agent.business_policy_control WHERE singleton FOR SHARE;
 PERFORM 1 FROM lifeos_agent.business_policy_operation p WHERE p.operation_id='createOrganization' FOR SHARE;
 PERFORM 1 FROM lifeos_agent.business_policy_operation p WHERE p.operation_id=todo_operation FOR SHARE;
 PERFORM 1 FROM lifeos_agent.apikey k WHERE k.id=g AND k."configId"='default'
  AND k."referenceId"=o AND k.metadata::jsonb->>'spaceId'=s FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Grant unavailable' USING ERRCODE='LG404'; END IF;
 PERFORM 1 FROM lifeos_platform.platform_session ss JOIN lifeos_platform.platform_user u ON u.id=ss."userId"
  JOIN lifeos_platform.platform_two_factor f ON f."userId"=u.id
 WHERE ss.token=session_token AND ss."expiresAt">clock_timestamp() AND u.id=o AND lower(u.email)=email
 FOR SHARE OF ss,u,f;
 IF NOT FOUND OR lifeos_agent.verify_management_session(session_token,o,email) IS NOT TRUE
 THEN RAISE EXCEPTION 'Current owner MFA required' USING ERRCODE='LG401'; END IF;

 SELECT c.* INTO prior FROM lifeos_agent.named_todo_topic_approval_command c WHERE c.grant_id=g AND c.owner_id=o
  AND c.space_id=s AND c.operation_id=named_operation AND c.command_id=command;
 IF FOUND THEN
  IF prior.expected_grant_digest IS DISTINCT FROM expected_grant_digest OR prior.expected_revision IS DISTINCT FROM expected_revision
   OR prior.approved IS DISTINCT FROM requested_approval
  THEN RAISE EXCEPTION 'Named approval command changed' USING ERRCODE='LG409'; END IF;
  RETURN lifeos_agent.read_managed_named_todo_topic_approval(session_token,g,o,email,s,named_operation,command);
 END IF;

 IF lifeos_agent.current_managed_grant_digest(g) IS DISTINCT FROM expected_grant_digest
 THEN RAISE EXCEPTION 'Grant changed' USING ERRCODE='LG409'; END IF;
 IF requested_approval THEN
  PERFORM set_config('lifeos.owner_id',o,true);
  IF lifeos_agent.assert_current_business_grant(g,o,s,ARRAY['organization:read','organization:write'],'all-personal-business-v1','createOrganization') IS NOT TRUE
  OR lifeos_agent.assert_current_business_grant(g,o,s,ARRAY['todo:write'],'all-personal-business-v1',todo_operation) IS NOT TRUE
  OR lifeos_agent.assert_business_grant(g,o,s,ARRAY['todo:read','todo:write','organization:read','organization:write']) IS NOT TRUE
  THEN RAISE EXCEPTION 'Original scopes or operations are unavailable' USING ERRCODE='LG403'; END IF;
 END IF;
 SELECT a.* INTO current_approval FROM lifeos_agent.named_todo_topic_approval a
 WHERE a.grant_id=g AND a.owner_id=o AND a.space_id=s AND a.operation_id=named_operation FOR UPDATE;
 next_revision:=COALESCE(current_approval.revision,0);
 IF next_revision<>expected_revision THEN RAISE EXCEPTION 'Named approval changed' USING ERRCODE='LG409'; END IF;
 IF COALESCE(current_approval.approved,false) IS DISTINCT FROM requested_approval THEN
  IF next_revision=2147483647 THEN RAISE EXCEPTION 'Named approval revision unavailable' USING ERRCODE='LG409'; END IF;
  next_revision:=next_revision+1;
  INSERT INTO lifeos_agent.named_todo_topic_approval(grant_id,owner_id,space_id,operation_id,revision,approved)
  VALUES(g,o,s,named_operation,next_revision,requested_approval)
  ON CONFLICT(grant_id,owner_id,space_id,operation_id) DO UPDATE SET revision=EXCLUDED.revision,approved=EXCLUDED.approved;
 END IF;
 INSERT INTO lifeos_agent.named_todo_topic_approval_command(grant_id,owner_id,space_id,operation_id,command_id,
  expected_grant_digest,expected_revision,resulting_revision,approved)
 VALUES(g,o,s,named_operation,command,expected_grant_digest,expected_revision,next_revision,requested_approval);
 RETURN lifeos_agent.read_managed_named_todo_topic_approval(session_token,g,o,email,s,named_operation,command);
END
$named_management_write$;

REVOKE ALL ON FUNCTION lifeos_agent.read_managed_named_todo_topic_approval(text,text,text,text,text,text,uuid),
 lifeos_agent.set_managed_named_todo_topic_approval(text,text,text,text,text,text,text,integer,boolean,uuid) FROM
 PUBLIC,lifeos_platform_candidate_runtime,lifeos_platform_candidate_bootstrap,
 lifeos_agent_issuer,lifeos_agent_verifier,lifeos_agent_key_manager;
GRANT EXECUTE ON FUNCTION lifeos_agent.read_managed_named_todo_topic_approval(text,text,text,text,text,text,uuid),
 lifeos_agent.set_managed_named_todo_topic_approval(text,text,text,text,text,text,text,integer,boolean,uuid) TO lifeos_agent_key_manager;
COMMIT;
