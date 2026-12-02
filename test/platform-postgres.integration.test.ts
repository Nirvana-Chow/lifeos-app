import test from'node:test';import assert from'node:assert/strict';import{createHash,randomUUID}from'node:crypto';import{validateAcceptanceEnvironment}from'./helpers/platform-pg.ts';import{PostgresPlatformRepository,verifyRestrictedPool,type SqlPool}from'../src/platform/postgres.ts';import{DraftService}from'../src/platform/service.ts';import{StorageReviewService,isStorageReviewEntry}from'../src/storage-review/service.ts';
// No schema/role/account creation. Only enable after approval of the exact pre-migrated isolated test target and synthetic writes.
import {setTimeout as delay} from 'node:timers/promises';
import {PersonalService,personalEntryType} from '../src/personal-candidate/service.ts';
import type {PublicEntry} from '../src/platform/contracts.ts';
import type {TodoDraft,InboxDraft} from '../src/platform/domain.ts';
import {acceptancePool} from './helpers/platform-pg.ts';
const enabled=process.env.RUN_PLATFORM_POSTGRES_TESTS==='1';
test('REAL PostgreSQL restricted-role/RLS, retry concurrency and readback through a new pool (not a process restart)',{skip:enabled?false:'No approved isolated PostgreSQL target or synthetic-write configuration supplied'},async t=>{
 const config=validateAcceptanceEnvironment(process.env,process.execArgv);const{Pool}=await import('pg');
 const open=()=>new Pool({connectionString:config.databaseURL,max:3,connectionTimeoutMillis:2000,statement_timeout:5000,options:'-c search_path=pg_catalog,lifeos_platform'});
 const pool=open();let reopened:InstanceType<typeof Pool>|undefined;
 try{
  await verifyRestrictedPool(pool as SqlPool);const service=new DraftService(new PostgresPlatformRepository(pool as SqlPool)),key='fixture-'+randomUUID();
  const [first,retry]=await Promise.all([service.mutate(config.ownerId,'todo',null,{title:'Synthetic isolated PostgreSQL test'},key),service.mutate(config.ownerId,'todo',null,{title:'Synthetic isolated PostgreSQL test'},key)]);assert.equal(first.entry.id,retry.entry.id);assert.notEqual(first.duplicate,retry.duplicate);
  await assert.rejects(service.get('fixture-unowned-id','todo',first.entry.id),e=>typeof e==='object'&&e!==null&&'status'in e&&e.status===404);
  const c=await pool.connect();try{await c.query('BEGIN');const rows=await c.query('SELECT id FROM lifeos_platform.platform_record WHERE id=$1',[first.entry.id]);assert.equal(rows.rowCount,0);await c.query('ROLLBACK');}finally{c.release();}
  const incoming=await service.mutate(config.ownerId,'inbox',null,{title:'Synthetic concurrent inbox',text:'Fictional PG input',occurredOn:null,disposition:'pending'},key+'-inbox');const results=await Promise.allSettled([service.createTodoFromInbox(config.ownerId,incoming.entry.id,{expectedRevision:1},key+'-confirm-a'),service.createTodoFromInbox(config.ownerId,incoming.entry.id,{expectedRevision:1},key+'-confirm-b')]);assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(results.filter(r=>r.status==='rejected').length,1);const linked=(await service.list(config.ownerId,'todo')).filter(e=>e.inboxId===incoming.entry.id);assert.equal(linked.length,1);assert.equal((await service.history(config.ownerId,'inbox',incoming.entry.id)).length,2);
  const restricted=await pool.connect();try{for(const table of ['platform_record','platform_source','platform_history','platform_command']){const rows=await restricted.query('SELECT count(*)::int AS n FROM lifeos_platform.'+table);assert.equal(rows.rows[0].n,0,'RLS without owner context');}await assert.rejects(restricted.query('CREATE TABLE lifeos_platform.fixture_forbidden(id integer)'),e=>typeof e==='object'&&e!==null&&'code'in e&&e.code==='42501');}finally{restricted.release();}
  await pool.end();reopened=open();await verifyRestrictedPool(reopened as SqlPool);const readback=await new DraftService(new PostgresPlatformRepository(reopened as SqlPool)).get(config.ownerId,'todo',first.entry.id);assert.equal(readback.source.id,first.entry.source.id);assert.equal(readback.revision,1);
  await verifyStorageReviewPersistence(config.databaseURL,config.ownerId);
  await verifyNamedTodoPersistence(config);
  t.diagnostic('PASS: storage review snapshots, revision history and fresh service readback on restricted PostgreSQL.');
 }finally{if(!pool.ended)await pool.end();if(reopened)await reopened.end();}
});

function storageReviewIdentity(owner:string,spaceId:string){const hex=createHash('sha256').update(JSON.stringify(['personal-storage-review-v1',owner,spaceId])).digest('hex').slice(0,32).split('');hex[12]='5';hex[16]=((parseInt(hex[16]!,16)&3)|8).toString(16);const value=hex.join('');return`${value.slice(0,8)}-${value.slice(8,12)}-${value.slice(12,16)}-${value.slice(16,20)}-${value.slice(20)}`;}

// Keep the real named-label check inside the existing fixed-count CI case.
async function verifyNamedTodoPersistence(platform:ReturnType<typeof validateAcceptanceEnvironment>){
    const pool = acceptancePool(platform.databaseURL);
    const readerPool = acceptancePool(platform.databaseURL);
    const owner = platform.ownerId;
    const caseId = randomUUID();
    const config = {ownerId:owner, ownerEmail:platform.ownerEmail, spaceId:`synthetic-task-topic-${caseId}`,
      databaseName:new URL(platform.databaseURL).pathname.slice(1), approval:'personal-manual-v1', baseURL:platform.baseURL,
      allowedTypes:['todo','topic']} as const;
    const withPool = (sqlPool: SqlPool) => new PersonalService(new PostgresPlatformRepository(sqlPool,true),config);
    const guard = async () => {};
    const fields = {title:'Synthetic atomic topic case', notes:'', dueOn:null, status:'open', personal:{project:null,domain:null,topics:[]}};
    const body = {spaceId:config.spaceId, confirmed:true, fields};
    const command = (title: string) => ({...body, expectedRevision:1, topicNames:[title]});
    const key = (suffix: string) => `synthetic-${caseId}-${suffix}`;
    const links = (entry: PublicEntry) => (entry.draft as TodoDraft).personal!.topics;
    const release = Promise.withResolvers<void>();
    const holdingCatalog = Promise.withResolvers<void>();
    let writes: Promise<unknown>[] = [];

    try {
      await verifyRestrictedPool(pool as SqlPool);
      await verifyRestrictedPool(readerPool as SqlPool);
      const service = withPool(pool as SqlPool);
      const reader = withPool(readerPool as SqlPool);
      const [one,two,three] = await Promise.all(['one','two','three'].map(async name =>
        (await service.mutate(owner,'todo',null,body,key(name))).entry));
      const otherSpace = {...config,spaceId:`${config.spaceId}-other`};
      const other = new PersonalService(new PostgresPlatformRepository(pool as SqlPool,true),otherSpace);
      const foreign = await other.mutate(owner,'topic',null,{...body,spaceId:otherSpace.spaceId,
        fields:{title:'Synthetic label',text:'',occurredOn:null,personal:{type:'topic'}}},key('other-space'));
      const foreignOwner = new PersonalService(new PostgresPlatformRepository(pool as SqlPool,true),
        {...config,ownerId:'fixture-owner-b',ownerEmail:'other@example.invalid'});
      const unowned = await foreignOwner.mutate('fixture-owner-b','topic',null,{...body,
        fields:{title:'Synthetic label',text:'',occurredOn:null,personal:{type:'topic'}}},key('other-owner'));
      const firstCommand = command('Synthetic label');
      let checks = 0;
      const first = service.mutateTodoWithTopicNames(owner,one!.id,firstCommand,key('save-one'),async () => {
        if (++checks === 3) { holdingCatalog.resolve(); await release.promise; }
      },'owner-web');
      writes = [first];
      await Promise.race([holdingCatalog.promise,first]);
      const second = service.mutateTodoWithTopicNames(owner,two!.id,command(' synthetic\u00a0label '),key('save-two'),guard,'owner-web');
      writes.push(second);
      // Observe the second live client blocked on the first transaction's advisory lock.
      const deadline = Date.now()+1500;
      let waiting = false;
      do {
        const result = await readerPool.query(`SELECT EXISTS(SELECT 1 FROM pg_stat_activity
          WHERE datname=current_database() AND usename=current_user AND wait_event_type='Lock'
          AND wait_event='advisory' AND query LIKE 'SELECT pg_advisory_xact_lock(%') AS waiting`);
        waiting = result.rows[0]?.waiting === true;
        if (!waiting) await delay(10);
      } while (!waiting && Date.now()<deadline);
      assert.equal(waiting,true,'the second different-key command waits for the current space catalog');
      release.resolve();
      const [savedOne,savedTwo] = await Promise.all([first,second]);
      assert.deepEqual(links(savedOne.entry),links(savedTwo.entry));
      const [link] = links(savedOne.entry);
      assert.notEqual(link!.id,foreign.entry.id);
      assert.notEqual(link!.id,unowned.entry.id);
      assert.deepEqual(await reader.get(owner,'todo',one!.id),savedOne.entry);
      assert.deepEqual(await reader.get(owner,'todo',two!.id),savedTwo.entry);
      const topic = await reader.get(owner,'topic',link!.id);
      assert.equal((topic.draft as InboxDraft).title,'Synthetic label');
      assert.equal(topic.source.id,link!.sourceId);
      assert.deepEqual(await service.mutateTodoWithTopicNames(owner,one!.id,firstCommand,key('save-one'),guard,'owner-web'),{...savedOne,duplicate:true});

      const faulty = withPool({connect:async () => {
        const client = await pool.connect();
        return {release:() => client.release(), query:async (sql,params) => {
          if (sql.startsWith('UPDATE lifeos_platform.platform_record') && params?.[1] === three!.id)
            throw Error('synthetic failure before todo update');
          return client.query(sql,params);
        }};
      }});
      const failingCommand = command('Rolled back label');
      await assert.rejects(faulty.mutateTodoWithTopicNames(owner,three!.id,failingCommand,key('save-three'),guard,'owner-web'),/synthetic failure/);
      assert.deepEqual(await reader.get(owner,'todo',three!.id),three);
      const topics = (await reader.currentSnapshot(owner)).filter(entry => personalEntryType(entry,config.spaceId) === 'topic');
      assert.deepEqual(topics,[topic]);
      const retried = await service.mutateTodoWithTopicNames(owner,three!.id,failingCommand,key('save-three'),guard,'owner-web');
      assert.equal(retried.duplicate,false);
      assert.equal(links((await reader.get(owner,'todo',three!.id))).length,1);

      const rename = await service.mutate(owner,'topic',topic.id,{...body,expectedRevision:topic.revision,
        fields:{title:'Synthetic renamed label',text:'',occurredOn:null,personal:{type:'topic'}}},key('rename-label'),guard);
      assert.equal(rename.entry.revision,2);
      assert.deepEqual(await reader.topicRevision(owner,link!.id,link!.sourceId,link!.revision),topic);
      const missing = (error:unknown) => typeof error==='object'&&error!==null&&'status' in error&&error.status===404;
      await assert.rejects(reader.topicRevision(owner,foreign.entry.id,foreign.entry.source.id,1),missing);
      await assert.rejects(reader.topicRevision(owner,unowned.entry.id,unowned.entry.source.id,1),missing);
      await assert.rejects(reader.topicRevision(owner,topic.id,unowned.entry.source.id,1),missing);
    } finally {
      release.resolve();
      await Promise.allSettled(writes);
      await Promise.all([pool.end(),readerPool.end()]);
    }
}
// The release workflow pins the number of outer PostgreSQL fixture cases.
// Keep these assertions mandatory inside the existing restricted-role case.
async function verifyStorageReviewPersistence(databaseURL:string,ownerId:string){
 const{Pool}=await import('pg');const pool=new Pool({connectionString:databaseURL,max:2,connectionTimeoutMillis:2000,statement_timeout:5000,options:'-c search_path=pg_catalog,lifeos_platform'});
 try{
  await verifyRestrictedPool(pool as SqlPool);const repository=new PostgresPlatformRepository(pool as SqlPool),spaceId=`synthetic-storage-review-${randomUUID()}`,service=new StorageReviewService(repository,{ownerId,spaceId}),id=storageReviewIdentity(ownerId,spaceId);
  const checklist=(revision:string)=>({schema:1 as const,revision,context:{summary:'Synthetic isolated PostgreSQL storage review'},items:[{id:'SYN-001',title:'Synthetic file',body:'Synthetic only',question:'Keep?',group:'Synthetic group',kind:'file' as const,status:'pending' as const},{id:'SYN-002',title:'Synthetic protected item',body:'Protected',question:'Read only?',group:'Synthetic group',kind:'app' as const,status:'protected' as const}]});
  const first=await service.saveChecklist(ownerId,{expectedRevision:null,checklist:checklist('synthetic-v1')},`storage-review-${randomUUID()}`);assert.equal(first.revision,1);
  const decided=await service.saveDecision(ownerId,{expectedRevision:1,checklistRevision:'synthetic-v1',id:'SYN-001',decision:'keep'},`storage-review-${randomUUID()}`);assert.equal(decided.revision,2);
  await assert.rejects(service.saveDecision(ownerId,{expectedRevision:2,checklistRevision:'synthetic-v1',id:'SYN-002',decision:'trash'},`storage-review-${randomUUID()}`),error=>typeof error==='object'&&error!==null&&'code'in error&&error.code==='PROTECTED_ITEM');
  await assert.rejects(service.saveChecklist(ownerId,{expectedRevision:1,checklist:checklist('synthetic-v2')},`storage-review-${randomUUID()}`),error=>typeof error==='object'&&error!==null&&'code'in error&&error.code==='REVISION_CONFLICT');
  const unchanged=await service.saveChecklist(ownerId,{expectedRevision:2,checklist:checklist('synthetic-v1')},`storage-review-${randomUUID()}`);assert.deepEqual(unchanged.decisions,[{id:'SYN-001',decision:'keep'}]);
  const replaced=await service.saveChecklist(ownerId,{expectedRevision:2,checklist:checklist('synthetic-v2')},`storage-review-${randomUUID()}`);assert.equal(replaced.revision,3);assert.deepEqual(replaced.decisions,[{id:'SYN-001',decision:'keep'}]);
  const row=await repository.get(ownerId,'inbox',id);assert.ok(isStorageReviewEntry(row));assert.deepEqual(row?.source.original,{marker:'personal-storage-review-v1',spaceId});
  const history=await repository.history(ownerId,'inbox',id);assert.deepEqual(history.map(entry=>entry.revision),[3,2,1]);assert.deepEqual((history[1]!.draft as unknown as {storageReview:{decisions:{id:string;decision:string}[]}}).storageReview.decisions,[{id:'SYN-001',decision:'keep'}]);
  const fresh=new StorageReviewService(new PostgresPlatformRepository(pool as SqlPool),{ownerId,spaceId});assert.deepEqual(await fresh.get(ownerId),replaced);
  // Notes use the same durable record, not a separate store or a new outer
  // fixture case. A distinct restricted pool must observe the exact text.
  const noteKey=`storage-note-${randomUUID()}`,rawNote='  Synthetic original note\r\n先核对备份，不执行文件操作。  ';
  const noted=await fresh.saveNote(ownerId,{expectedRevision:3,checklistRevision:'synthetic-v2',id:'SYN-001',note:rawNote},noteKey);assert.equal(noted.revision,4);
  const protectedNote=await fresh.saveNote(ownerId,{expectedRevision:4,checklistRevision:'synthetic-v2',id:'SYN-002',note:'Synthetic protected-item note'},`storage-note-${randomUUID()}`);assert.equal(protectedNote.revision,5);
  assert.deepEqual(protectedNote.decisions,replaced.decisions);assert.deepEqual(protectedNote.checklist,replaced.checklist);
  await assert.rejects(fresh.saveNote(ownerId,{expectedRevision:4,checklistRevision:'synthetic-v2',id:'SYN-001',note:'Stale overwrite'},`storage-note-${randomUUID()}`),error=>typeof error==='object'&&error!==null&&'code'in error&&error.code==='REVISION_CONFLICT');
  const removed={...checklist('synthetic-v3'),items:checklist('synthetic-v3').items.filter(item=>item.id!=='SYN-002')};
  await assert.rejects(fresh.saveChecklist(ownerId,{expectedRevision:5,checklist:removed},`storage-note-${randomUUID()}`),error=>typeof error==='object'&&error!==null&&'code'in error&&error.code==='CHECKLIST_NOTE_CONFLICT');
  const readerPool=new Pool({connectionString:databaseURL,max:2,connectionTimeoutMillis:2000,statement_timeout:5000,options:'-c search_path=pg_catalog,lifeos_platform'});
  try{
   await verifyRestrictedPool(readerPool as SqlPool);const reader=new StorageReviewService(new PostgresPlatformRepository(readerPool as SqlPool),{ownerId,spaceId});
   assert.deepEqual(await reader.get(ownerId),protectedNote);assert.equal((await reader.getEntry(ownerId))!.fields.notes![0]!.note,rawNote);
   assert.deepEqual(await fresh.saveNote(ownerId,{expectedRevision:3,checklistRevision:'synthetic-v2',id:'SYN-001',note:rawNote},noteKey),noted,'Original receipt remains historical and never overwrites a later note');
   assert.deepEqual(await reader.get(ownerId),protectedNote);
   const cleared=await reader.saveNote(ownerId,{expectedRevision:5,checklistRevision:'synthetic-v2',id:'SYN-002',note:''},`storage-note-${randomUUID()}`);
   assert.equal(cleared.revision,6);assert.deepEqual(cleared.notes,[{id:'SYN-001',note:rawNote}]);assert.deepEqual(await fresh.get(ownerId),cleared);
   assert.deepEqual(cleared.decisions,replaced.decisions);assert.equal(cleared.checklist.items.find(item=>item.id==='SYN-002')!.status,'protected');
  }finally{await readerPool.end();}
 }finally{await pool.end();}
}
