import type {RequirementItem} from '../requirements-candidate/service.ts';
import {requirementDelivery} from './requirements-delivery.ts';
import {savedProgressEntries, savedRequirementWorkflow, workflowProgressLabels} from './requirements-progress.ts';

type ProgressEvidence = {label: string; at?: string; href?: string};

export function requirementRowProgress(row: RequirementItem, observedAt: string) {
 const {requirement:item} = row;
 const workflow = savedRequirementWorkflow(row)?.state;
 const engineering = requirementDelivery(item,undefined,undefined,observedAt);
 const state = workflow === 'done' ? '已完成' : workflow === 'in_progress' ? '登记为开发中'
  : workflow ? workflowProgressLabels[workflow] : '推进未记录';

 const through = Date.parse(observedAt);
 const proofTime = engineering.time;
 const followUp = row.sourceId && row.revision > 0 && !row.baselineConflict
  ? savedProgressEntries(row.fields.body).find(entry => Date.parse(entry.at) <= through)
  : undefined;
 let latest: ProgressEvidence | undefined;
 if (followUp && (!proofTime || Date.parse(followUp.at) > Date.parse(proofTime.at))) {
  latest = {label:'已记录跟进', at:followUp.at};
 } else if (engineering.result) {
  latest = {label:engineering.result.label, href:engineering.result.href, at:proofTime?.at};
 }
 return {state, latest};
}
