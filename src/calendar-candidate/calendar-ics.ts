import type {CalendarRecord} from './personal-projection';

export class CalendarFileError extends Error {}

const encoder=new TextEncoder();

function foldLine(line:string):string {
 const folded:string[]=[];
 let part='',bytes=0;
 for(const character of line){
  const width=encoder.encode(character).length;
  if(bytes+width>75){folded.push(part);part=' ';bytes=1;}
  part+=character;bytes+=width;
 }
 return [...folded,part].join('\r\n');
}

function escapeText(title:string):string {
 if(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]|[\uD800-\uDFFF]/u.test(title)){
  throw new CalendarFileError('该日程标题含无法导出的字符。');
 }
 return title.replace(/\\/g,'\\\\').replace(/[;,]/g,'\\$&').replace(/\r\n|[\r\n]/g,'\\n');
}

function utcDateTime(value:string):string {
 return value.slice(0,19).replace(/[-:]/g,'')+'Z';
}

/** One confirmed ordinary event. No narrative, links, account identifiers or alarms are exported. */
export async function calendarEventFile(record:CalendarRecord):Promise<string>{
 const {title,personal}=record.fields;
 if(personal.calendarKind!=='event'||!personal.schedule)throw new CalendarFileError('仅可导出已排期的日程。');
 const schedule=personal.schedule;
 if(schedule.kind==='timed'&&(!schedule.startAt.endsWith('.000Z')||!schedule.endAt.endsWith('.000Z'))){
  throw new CalendarFileError('该日程含毫秒，无法无损导出。');
 }
 const summary=escapeText(title);
 const bytes=await crypto.subtle.digest('SHA-256',encoder.encode('lifeos-calendar-event:'+record.id));
 const uid=Array.from(new Uint8Array(bytes),byte=>byte.toString(16).padStart(2,'0')).join('')+'@lifeos-calendar';
 const dates=schedule.kind==='all-day'
  ?['DTSTART;VALUE=DATE:'+schedule.startDate.replaceAll('-',''),'DTEND;VALUE=DATE:'+schedule.endDate.replaceAll('-','')]
  :['DTSTART:'+utcDateTime(schedule.startAt),'DTEND:'+utcDateTime(schedule.endAt)];
 return ['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//LifeOS//Calendar Export//EN','BEGIN:VEVENT',
  'UID:'+uid,'DTSTAMP:'+utcDateTime(new Date(record.updatedAt).toISOString()),...dates,
  'SUMMARY:'+summary,'END:VEVENT','END:VCALENDAR',''].map(foldLine).join('\r\n');
}
