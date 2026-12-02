import type {SqlPool} from '../platform/postgres.ts';

const sourceDigest='6d58838e685d2831ceedc40cf19798048b8539dafbe7f113e0d1ea0ff7c77fc4';

export async function cookingPlanCalendarFenceReady(pool:SqlPool,databaseName:string):Promise<boolean>{
  const client=await pool.connect();
  try{
    const {rows}=await client.query(`SELECT current_database()=$1 AND current_user='lifeos_platform_candidate_runtime' AND
      EXISTS(SELECT 1 FROM pg_roles r WHERE r.rolname=current_user AND
        NOT(r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolinherit OR r.rolbypassrls OR r.rolreplication)
        AND NOT EXISTS(SELECT 1 FROM pg_auth_members m WHERE m.member=r.oid)) AND
      NOT has_schema_privilege(current_user,'lifeos_agent','CREATE') AND
      EXISTS(SELECT 1 FROM pg_proc p JOIN pg_class c ON c.oid=to_regclass('lifeos_agent.apikey') AND c.relowner=p.proowner
        WHERE p.oid=to_regprocedure('lifeos_agent.assert_cooking_plan_calendar_grant(text,text,text)')
          AND p.prosecdef AND p.provolatile='v' AND p.proconfig=ARRAY['search_path=pg_catalog, pg_temp']::text[]
          AND encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')=$2
          AND has_function_privilege(current_user,p.oid,'EXECUTE')
          AND NOT EXISTS(SELECT 1 FROM aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) a
            WHERE a.privilege_type='EXECUTE' AND a.grantee<>p.proowner AND
            (a.is_grantable OR a.grantee<>(SELECT oid FROM pg_roles WHERE rolname=current_user)))) AS qualified`,
    [databaseName,sourceDigest]);
    return rows.length===1&&rows[0]?.qualified===true;
  }finally{client.release();}
}
