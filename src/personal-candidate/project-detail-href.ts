import { validateId } from '../platform/domain.ts';

export function projectDetailHref(id: string, fromTasks = false): string {
  return '/personal/edit?type=project&id=' + encodeURIComponent(id) + (fromTasks ? '&from=tasks' : '');
}

export function isTaskProjectLocation(path: string, query: URLSearchParams): boolean {
  if (path !== '/personal/edit' || query.size !== 3 || query.get('type') !== 'project' || query.get('from') !== 'tasks') return false;
  try { validateId(query.get('id')); return true; } catch { return false; }
}
