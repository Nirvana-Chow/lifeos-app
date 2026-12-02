import type {RequirementItem} from '../requirements-candidate/service.ts';
import type {RequirementWorkflow} from '../requirements-candidate/domain.ts';
import {isRequirementEvidenceTime, requirementDelivery} from './requirements-delivery.ts';
import {savedProgressEntries, savedRequirementWorkflow, workflowProgressLabels} from './requirements-progress.ts';

type ProgressEvidence = {label: string; at?: string; href?: string};
type RowAction = {label: '阻塞'|'下一步'|'工程下一步'; text: string};

function actionSummary(text: string) {
 const chars = [...text.trim().replace(/\s+/g,' ')];
 return chars.length>80 ? chars.slice(0,80).join('')+'…' : chars.join('');
}

function rowAction(row: RequirementItem, workflow: RequirementWorkflow|undefined): RowAction|undefined {
 if (row.baselineConflict || workflow?.state==='done') return;
 if (workflow?.state==='blocked' || !row.sourceId) {
  const blocker = row.requirement.blockedBy.find(value=>value.trim());
  if (blocker) return {label:'阻塞',text:actionSummary(blocker)};
 }
 const savedStep = workflow?.nextStep.trim();
 if (savedStep) return {label:'下一步',text:actionSummary(savedStep)};
 const engineeringStep = !row.sourceId && row.requirement.roadmap?.nextStep.trim();
 if (engineeringStep) return {label:'工程下一步',text:actionSummary(engineeringStep)};
}

export function requirementRowProgress(row: RequirementItem, observedAt: string) {
 const {requirement:item} = row;
 const saved = savedRequirementWorkflow(row);
 const workflow = saved?.state;
 const engineering = requirementDelivery(item,undefined,undefined,observedAt);
 const state = workflow === 'done' ? '已完成' : workflow === 'in_progress' ? '登记为开发中'
  : workflow ? workflowProgressLabels[workflow] : '推进未记录';

 const through = Date.parse(observedAt);
 const proofTime = engineering.time;
 const verifiedRow = row.sourceId !== null && row.revision > 0 && !row.baselineConflict;
 const followUp = verifiedRow
  ? savedProgressEntries(row.fields.body).find(entry => Date.parse(entry.at) <= through)
  : undefined;
 let latest: ProgressEvidence | undefined;
 if (followUp && (!proofTime || Date.parse(followUp.at) > Date.parse(proofTime.at))) {
  latest = {label:'已记录跟进', at:followUp.at};
 } else if (engineering.result) {
  latest = {label:engineering.result.label, href:engineering.result.href, at:proofTime?.at};
 }
 const updatedAt = verifiedRow && isRequirementEvidenceTime(row.updatedAt) ? row.updatedAt : undefined;
 return {state, latest, action:rowAction(row,saved), ...(updatedAt ? {updatedAt} : {})};
}
