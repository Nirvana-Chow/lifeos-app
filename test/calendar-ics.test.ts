import assert from 'node:assert/strict';
import test from 'node:test';
import {calendarEventFile} from '../src/calendar-candidate/calendar-ics.ts';
import type {CalendarSchedule} from '../src/calendar-candidate/domain.ts';
import type {CalendarRecord} from '../src/calendar-candidate/personal-projection.ts';

const allDay: CalendarSchedule={kind:'all-day',startDate:'2030-11-01',endDate:'2030-11-03'};
const timed: CalendarSchedule={kind:'timed',startAt:'2030-11-01T15:30:00.000Z',endAt:'2030-11-01T17:05:00.000Z',timeZone:'Asia/Shanghai'};
const recordId='10000000-0000-4000-8000-000000000001';
const sourceId='10000000-0000-4000-8000-000000000002';
function event(schedule: CalendarSchedule|null, title='合成日程'):CalendarRecord{
 return {id:recordId,revision:1,createdAt:'2030-01-01T00:00:00.000Z',updatedAt:'2030-01-02T00:00:00.128Z',
  fields:{title,text:'Never export this synthetic narrative',occurredOn:null,personal:{type:'calendar',schemaVersion:1,
   calendarKind:'event',schedule,links:{project:{id:sourceId,sourceId,revision:1},domain:null,people:[]}}},
  source:{id:sourceId,system:'website',externalId:recordId,version:1,asOf:'2030-01-01T00:00:00.000Z',
   original:{spaceId:'never-export-space'}},
 };
}
const properties=(text:string)=>text.replace(/\r\n /g,'').split('\r\n');

test('exports a single RFC 5545 event with exclusive all-day end and no private fields',async()=>{
 const file=await calendarEventFile(event(allDay));
 assert.ok(file.endsWith('END:VCALENDAR\r\n'));
 assert.doesNotMatch(file.replace(/\r\n/g,''),/[\r\n]/);
 assert.deepEqual(properties(file).map(line=>line.split(':')[0]),[
  'BEGIN','VERSION','PRODID','BEGIN','UID','DTSTAMP','DTSTART;VALUE=DATE','DTEND;VALUE=DATE','SUMMARY','END','END','',
 ]);
 assert.match(file,/DTSTART;VALUE=DATE:20301101\r\nDTEND;VALUE=DATE:20301103\r\n/);
 assert.match(file,/DTSTAMP:20300102T000000Z\r\n/);
 assert.ok(![recordId,sourceId,'never-export-space','Never export'].some(value=>file.includes(value)));
 const modified={...event(timed),revision:2};
 const next=await calendarEventFile(modified);
 assert.match(next,/DTSTART:20301101T153000Z\r\nDTEND:20301101T170500Z\r\n/);
 assert.equal(properties(file).find(line=>line.startsWith('UID:')),properties(next).find(line=>line.startsWith('UID:')));
 const other=await calendarEventFile({...event(timed),id:sourceId});
 assert.notEqual(properties(file).find(line=>line.startsWith('UID:')),properties(other).find(line=>line.startsWith('UID:')));
});

test('escapes title injection and folds Unicode by octets without splitting characters',async()=>{
 const title='合成🗓'.repeat(25)+String.raw`\ ;,`+'\r\nATTENDEE:synthetic';
 const file=await calendarEventFile(event(allDay,title));
 assert.ok(file.split('\r\n').every(line=>Buffer.byteLength(line)<=75));
 assert.ok(file.includes('\r\n '));
 const unfolded=properties(file);
 assert.equal(unfolded.find(line=>line.startsWith('SUMMARY:')),'SUMMARY:'+'合成🗓'.repeat(25)+String.raw`\\ \;\,\nATTENDEE:synthetic`);
 assert.ok(!unfolded.some(line=>line.startsWith('ATTENDEE:')));
});

test('rejects unplanned events, non-integral seconds and non-serializable titles',async()=>{
 await assert.rejects(calendarEventFile(event(null)),/已排期/);
 await assert.rejects(calendarEventFile(event({...timed,startAt:'2030-11-01T15:30:00.001Z'})),/含毫秒/);
 await assert.rejects(calendarEventFile(event(allDay,'标题\u0001')),/标题/);
});
