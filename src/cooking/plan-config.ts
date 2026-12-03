export const cookingPlansPath='/api/platform/personal/calendar/cooking-plans';
export const cookingPlanVersion='cooking-plans-v1';
export const cookingPlanRejectionStatus={
  COOKING_PLAN_SOURCE_CHANGED:409,
  COOKING_PLAN_SOURCE_RETIRED:404,
  COOKING_PLAN_SOURCE_UNCONFIRMED:409,
} as const;
export type CookingPlanRejectionCode=keyof typeof cookingPlanRejectionStatus;

export function cookingPlansEnabled(value:unknown):boolean{
  return value===cookingPlanVersion;
}

export function cookingPlansPageEnabled(env:Readonly<Record<string,string|undefined>>):boolean{
  return env.LIFEOS_PERSONAL_CALENDAR==='personal-calendar-v1'&&cookingPlansEnabled(env.LIFEOS_PERSONAL_COOKING_PLANS);
}
