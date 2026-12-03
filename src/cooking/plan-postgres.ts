import {readPlatformEntryOnClient,type SqlPool} from '../platform/postgres.ts';
import type {StoredEntry} from '../platform/contracts.ts';
import {cookingPlanMarker,type ReadCookingPlanEvidence} from './plan-service.ts';

/** Use the already qualified owner runtime pool. Read current data and immutable
 * creation evidence in one snapshot with the original forced owner RLS. */
export function readPostgresCookingPlanEvidence(pool:SqlPool):ReadCookingPlanEvidence{
  return async(owner,id)=>{
    const client=await pool.connect();
    try{
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      await client.query("SELECT set_config('lifeos.owner_id',$1,true)",[owner]);
      const current=await readPlatformEntryOnClient(client,owner,'inbox',id);
      const row=current?(await client.query(`SELECT snapshot,raw FROM lifeos_platform.platform_history
        WHERE owner_id=$1 AND record_id=$2 AND revision=1 AND snapshot->'source'->>'id'=$3 AND raw->>'marker'=$4`,
      [owner,id,current.source.id,cookingPlanMarker])).rows[0]:undefined;
      await client.query('COMMIT');
      return current&&row?{current,creation:row.snapshot as StoredEntry,raw:row.raw}:null;
    }catch(error){
      await client.query('ROLLBACK').catch(()=>undefined);
      throw error;
    }finally{client.release();}
  };
}
