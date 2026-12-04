-- Exact-target source proposal. Creates an empty approval store and no grant.
BEGIN;
SET LOCAL search_path=pg_catalog,pg_temp;
DO $$
BEGIN
 IF current_setting('lifeos.named_todo_topic_approval_migration',true) IS DISTINCT FROM 'named-todo-topic-approval-v1'
 OR current_setting('lifeos.agent_expected_database',true) IS DISTINCT FROM current_database()
 OR current_setting('lifeos.agent_expected_owner',true) IS DISTINCT FROM (SELECT owner_id FROM lifeos_agent.key_management_binding)
 OR current_setting('lifeos.agent_expected_space',true) IS DISTINCT FROM (SELECT space_id FROM lifeos_agent.key_management_binding)
 OR (SELECT count(*) FROM lifeos_agent.key_management_binding)<>1
 OR current_user IN ('lifeos_platform_candidate_runtime','lifeos_platform_candidate_bootstrap','lifeos_agent_issuer','lifeos_agent_verifier','lifeos_agent_key_manager')
 OR EXISTS(SELECT 1 FROM pg_class c WHERE c.oid IN (
   'lifeos_agent.apikey'::regclass,'lifeos_agent.key_management_binding'::regclass,
   'lifeos_agent.business_policy_control'::regclass,'lifeos_agent.business_policy_operation'::regclass)
   AND c.relowner IS DISTINCT FROM (SELECT oid FROM pg_roles WHERE rolname=current_user))
 OR to_regprocedure('lifeos_agent.assert_business_grant(text,text,text,text[])') IS NULL
 OR to_regprocedure('lifeos_agent.assert_current_business_grant(text,text,text,text[],text,text)') IS NULL
 THEN RAISE EXCEPTION 'Exact named Todo approval target and the original policy migration owner are required'; END IF;
END
$$;

CREATE TABLE lifeos_agent.named_todo_topic_approval(
 grant_id text NOT NULL REFERENCES lifeos_agent.apikey(id) ON DELETE CASCADE,
 owner_id text NOT NULL CHECK(owner_id<>''),
 space_id text NOT NULL CHECK(space_id<>''),
 operation_id text NOT NULL CHECK(operation_id IN ('createTodoWithTopicNames','updateTodoWithTopicNames')),
 revision integer NOT NULL CHECK(revision>0),
 approved boolean NOT NULL DEFAULT false,
 PRIMARY KEY(grant_id,owner_id,space_id,operation_id)
);
REVOKE ALL ON lifeos_agent.named_todo_topic_approval FROM
 PUBLIC,lifeos_platform_candidate_runtime,lifeos_platform_candidate_bootstrap,
 lifeos_agent_issuer,lifeos_agent_verifier,lifeos_agent_key_manager;
-- Future separately reviewed approval management must increment the revision
-- on every transition and retain revoked rows. This migration grants no setter.

CREATE FUNCTION lifeos_agent.read_named_todo_topic_approval(g text,o text,s text,named_operation text)
RETURNS integer LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $approval_read$
 SELECT a.revision
 FROM lifeos_agent.named_todo_topic_approval a
 JOIN lifeos_agent.apikey k ON k.id=a.grant_id AND k."referenceId"=a.owner_id
 JOIN lifeos_agent.key_management_binding b ON b.owner_id=a.owner_id AND b.space_id=a.space_id
 JOIN lifeos_agent.business_policy_control c ON c.singleton AND c.enabled
 JOIN lifeos_agent.business_policy_operation org ON org.operation_id='createOrganization' AND org.enabled
  AND org.required_scopes=ARRAY['organization:read','organization:write']
 JOIN lifeos_agent.business_policy_operation todo ON todo.operation_id=CASE named_operation
   WHEN 'createTodoWithTopicNames' THEN 'createTodo' WHEN 'updateTodoWithTopicNames' THEN 'updateTodo' END
  AND todo.enabled AND todo.required_scopes=ARRAY['todo:write']
 WHERE a.grant_id=g AND a.owner_id=o AND a.space_id=s AND a.operation_id=named_operation AND a.approved
  AND k."configId"='default' AND k.enabled IS TRUE AND k."expiresAt">statement_timestamp()
  AND k.metadata::jsonb->>'spaceId'=s AND k.metadata::jsonb->>'businessDataPolicy'='all-personal-business-v1'
  AND lifeos_agent.valid_business_permissions(k.permissions::jsonb)
  AND k.permissions::jsonb @> '{"todo":["read","write"],"organization":["read","write"]}'::jsonb
$approval_read$;

CREATE FUNCTION lifeos_agent.assert_named_todo_topic_approval(g text,o text,s text,named_operation text,expected_revision integer,scopes text[],operations text[])
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $approval_lock$
DECLARE todo_operation text; approved_revision integer;
BEGIN
 todo_operation:=CASE named_operation WHEN 'createTodoWithTopicNames' THEN 'createTodo' WHEN 'updateTodoWithTopicNames' THEN 'updateTodo' END;
 IF current_setting('lifeos.owner_id',true) IS DISTINCT FROM o OR todo_operation IS NULL
 OR expected_revision IS NULL OR expected_revision<1
 OR scopes IS DISTINCT FROM ARRAY['todo:read','todo:write','organization:read','organization:write']
 OR operations IS DISTINCT FROM ARRAY['createOrganization',todo_operation]
 OR NOT EXISTS(SELECT 1 FROM lifeos_agent.key_management_binding b WHERE b.owner_id=o AND b.space_id=s)
 THEN RETURN false; END IF;

 -- Control -> original operations in fixed order -> original grant -> named approval.
 -- Lock both operations before any existing helper acquires the grant row.
 PERFORM 1 FROM lifeos_agent.business_policy_control WHERE singleton AND enabled FOR SHARE;
 IF NOT FOUND THEN RETURN false; END IF;
 PERFORM 1 FROM lifeos_agent.business_policy_operation r WHERE r.operation_id='createOrganization' AND r.enabled
  AND r.required_scopes=ARRAY['organization:read','organization:write'] FOR SHARE;
 IF NOT FOUND THEN RETURN false; END IF;
 PERFORM 1 FROM lifeos_agent.business_policy_operation r WHERE r.operation_id=todo_operation AND r.enabled
  AND r.required_scopes=ARRAY['todo:write'] FOR SHARE;
 IF NOT FOUND THEN RETURN false; END IF;
 IF lifeos_agent.assert_current_business_grant(g,o,s,ARRAY['organization:read','organization:write'],'all-personal-business-v1','createOrganization') IS NOT TRUE
 OR lifeos_agent.assert_current_business_grant(g,o,s,ARRAY['todo:write'],'all-personal-business-v1',todo_operation) IS NOT TRUE
 OR lifeos_agent.assert_business_grant(g,o,s,scopes) IS NOT TRUE
 THEN RETURN false; END IF;
 SELECT a.revision INTO approved_revision FROM lifeos_agent.named_todo_topic_approval a
 WHERE a.grant_id=g AND a.owner_id=o AND a.space_id=s AND a.operation_id=named_operation AND a.approved
 FOR SHARE;
 RETURN approved_revision IS NOT DISTINCT FROM expected_revision;
END
$approval_lock$;

REVOKE ALL ON FUNCTION lifeos_agent.read_named_todo_topic_approval(text,text,text,text),
 lifeos_agent.assert_named_todo_topic_approval(text,text,text,text,integer,text[],text[]) FROM
 PUBLIC,lifeos_platform_candidate_runtime,lifeos_platform_candidate_bootstrap,
 lifeos_agent_issuer,lifeos_agent_verifier,lifeos_agent_key_manager;
GRANT EXECUTE ON FUNCTION lifeos_agent.read_named_todo_topic_approval(text,text,text,text) TO lifeos_agent_verifier;
GRANT EXECUTE ON FUNCTION lifeos_agent.assert_named_todo_topic_approval(text,text,text,text,integer,text[],text[]) TO lifeos_platform_candidate_runtime;
COMMIT;
