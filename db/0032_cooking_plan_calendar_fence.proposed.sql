-- Exact-target source proposal. Adds one runtime-only fence and no operation or grant.
BEGIN;
SET LOCAL search_path=pg_catalog,pg_temp;
DO $$
BEGIN
 IF current_setting('lifeos.cooking_plan_calendar_fence_migration',true) IS DISTINCT FROM 'cooking-plan-calendar-fence-v1'
 OR current_setting('lifeos.agent_expected_database',true) IS DISTINCT FROM current_database()
 OR current_setting('lifeos.agent_expected_owner',true) IS DISTINCT FROM (SELECT owner_id FROM lifeos_agent.key_management_binding)
 OR current_setting('lifeos.agent_expected_space',true) IS DISTINCT FROM (SELECT space_id FROM lifeos_agent.key_management_binding)
 OR (SELECT count(*) FROM lifeos_agent.key_management_binding)<>1
 OR current_user IN ('lifeos_platform_candidate_runtime','lifeos_platform_candidate_bootstrap','lifeos_agent_issuer','lifeos_agent_verifier','lifeos_agent_key_manager')
 OR EXISTS(SELECT 1 FROM pg_class c WHERE c.oid IN (
   'lifeos_agent.apikey'::regclass,'lifeos_agent.key_management_binding'::regclass,
   'lifeos_agent.business_policy_control'::regclass,'lifeos_agent.business_policy_operation'::regclass)
   AND c.relowner IS DISTINCT FROM (SELECT oid FROM pg_roles WHERE rolname=current_user))
 OR NOT EXISTS(SELECT 1 FROM pg_proc p WHERE p.oid=to_regprocedure('lifeos_agent.assert_current_business_grant(text,text,text,text[],text,text)')
   AND p.proowner=(SELECT oid FROM pg_roles WHERE rolname=current_user) AND p.prosecdef)
 OR NOT EXISTS(SELECT 1 FROM pg_roles r WHERE r.rolname='lifeos_platform_candidate_runtime'
   AND NOT(r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolinherit OR r.rolbypassrls OR r.rolreplication)
   AND NOT EXISTS(SELECT 1 FROM pg_auth_members m WHERE m.member=r.oid))
 THEN RAISE EXCEPTION 'Exact Calendar fence target and original policy migration owner required'; END IF;
END
$$;

CREATE FUNCTION lifeos_agent.assert_cooking_plan_calendar_grant(g text,o text,s text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $calendar_fence$
BEGIN
 IF current_setting('lifeos.owner_id',true) IS DISTINCT FROM o
 OR NOT EXISTS(SELECT 1 FROM lifeos_agent.key_management_binding b WHERE b.owner_id=o AND b.space_id=s)
 THEN RETURN false; END IF;
 -- Control -> original operations (create, get) -> original grant.
 -- Both operation rows must be locked before the existing function locks the key.
 PERFORM 1 FROM lifeos_agent.business_policy_control WHERE singleton AND enabled FOR SHARE;
 IF NOT FOUND THEN RETURN false; END IF;
 PERFORM 1 FROM lifeos_agent.business_policy_operation
  WHERE operation_id='createCalendar' AND enabled AND required_scopes=ARRAY['calendar:read','calendar:write'] FOR SHARE;
 IF NOT FOUND THEN RETURN false; END IF;
 PERFORM 1 FROM lifeos_agent.business_policy_operation
  WHERE operation_id='getCalendar' AND enabled AND required_scopes=ARRAY['calendar:read'] FOR SHARE;
 IF NOT FOUND THEN RETURN false; END IF;
 RETURN lifeos_agent.assert_current_business_grant(g,o,s,ARRAY['calendar:read','calendar:write'],'all-personal-business-v1','createCalendar') IS TRUE
  AND lifeos_agent.assert_current_business_grant(g,o,s,ARRAY['calendar:read'],'all-personal-business-v1','getCalendar') IS TRUE;
END
$calendar_fence$;

REVOKE ALL ON FUNCTION lifeos_agent.assert_cooking_plan_calendar_grant(text,text,text)
 FROM PUBLIC,lifeos_platform_candidate_runtime,lifeos_platform_candidate_bootstrap,lifeos_agent_issuer,lifeos_agent_verifier,lifeos_agent_key_manager;
GRANT EXECUTE ON FUNCTION lifeos_agent.assert_cooking_plan_calendar_grant(text,text,text) TO lifeos_platform_candidate_runtime;
COMMIT;
