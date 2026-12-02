import {circumferenceSites,sleepElapsedMinutes,type HealthPersonalFields,type HealthPersonal} from './domain.ts';

export const healthKindLabels = {body:'身体测量',sleep:'睡眠',training:'训练 / 有氧'};
export const circumferenceLabels = {waist:'腰围',chest:'胸围',hip:'臀围',upperArm:'上臂围',thigh:'大腿围',calf:'小腿围'};
export const healthMetricLabels = {weight:'体重',bodyFat:'体脂率',...circumferenceLabels,sleepMinutes:'实睡时长',trainingMinutes:'已完成训练时长',distance:'已完成训练距离'};

export const bodySections = {
  weight:{label:'体重',metrics:['weight']},
  fat:{label:'体脂',metrics:['bodyFat']},
  circumference:{label:'围度',metrics:circumferenceSites},
} as const;
export type BodySection = keyof typeof bodySections;

function circumferenceSummary(p:Extract<HealthPersonal,{healthKind:'body'}>):string[] {
  return circumferenceSites.flatMap(site => {
    const measurement = p.circumference[site];
    return measurement ? [`${circumferenceLabels[site]} ${measurement.value} ${measurement.unit}`] : [];
  });
}

export function bodySectionSummary(p:HealthPersonal,section:BodySection):string|null {
  if (p.healthKind!=='body') return null;
  if (section==='weight') return p.weight ? `${p.weight.value} ${p.weight.unit}` : null;
  if (section==='fat') return p.bodyFatPercent===null ? null : `${p.bodyFatPercent}%`;
  return circumferenceSummary(p).join(' · ') || null;
}

/** New fields carry no invented date, measurements or completion. */
export function emptyHealthFields(kind:HealthPersonal['healthKind'],timeZone:string):HealthPersonalFields {
  const common = {type:'health' as const,schemaVersion:1 as const,timeZone,source:{kind:'manual' as const,label:null}};
  return {
    title:'',text:'',occurredOn:null,
    personal:kind === 'body'
      ? {...common,healthKind:'body',measuredAt:null,weight:null,bodyFatPercent:null,circumference:Object.fromEntries(circumferenceSites.map(site => [site,null])) as Extract<HealthPersonal,{healthKind:'body'}>['circumference']}
      : kind === 'sleep'
        ? {...common,healthKind:'sleep',startedAt:null,endedAt:null,asleepMinutes:null,quality:null}
        : {...common,healthKind:'training',activity:'strength',state:'planned',startedAt:null,durationMinutes:null,distance:null},
  };
}

export function healthSummary(fields:HealthPersonalFields):string {
  const p = fields.personal;
  if (p.healthKind === 'body') {
    const measures = [p.weight ? `${p.weight.value} ${p.weight.unit}` : '体重未知',
      p.bodyFatPercent === null ? '体脂未知' : `${p.bodyFatPercent}%`];
    return [...measures,...circumferenceSummary(p)].join(' · ');
  }
  if (p.healthKind === 'sleep') {
    const elapsed = sleepElapsedMinutes(p);
    return (p.asleepMinutes !== null ? `实睡 ${p.asleepMinutes} min` : '实睡未知') + ' · ' + (elapsed === null ? '间隔未知' : `间隔 ${elapsed} min`);
  }
  return (p.state === 'planned' ? '计划' : '已完成') + ' · ' + ({strength:'力量',cardio:'有氧',other:'其他'}[p.activity]) + ' · ' + (p.durationMinutes === null ? '时长未知' : `${p.durationMinutes} min`) + ' · ' + (p.distance === null ? '距离未知' : `${p.distance.value} ${p.distance.unit}`);
}
