import { todoPeriod } from './todos.js';

export const needsReply = thread => !thread.savedAt && thread.state==='open' && thread.category==='회신 필요';

export function checklistTodos(todos,threads) {
  const archived=new Set(threads.filter(thread=>thread.savedAt).map(thread=>thread.id));
  return todos.filter(todo=>todoPeriod(todo.section)!=='오늘' || !archived.has(todo.threadId));
}
