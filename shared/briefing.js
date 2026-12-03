import { todoPeriod } from './todos.js';

export const needsReply = thread => !thread.savedAt && thread.state==='open' && thread.category==='회신 필요';

export function checklistTodos(todos,threads) {
  const archived=new Set(threads.filter(thread=>thread.savedAt).map(thread=>thread.id));
  return todos.filter(todo=>todoPeriod(todo.section)!=='오늘' || !archived.has(todo.threadId));
}

export const weatherCities={
  '서울':[37.57,126.98], '부산':[35.18,129.08], '대구':[35.87,128.60], '인천':[37.46,126.71],
  '광주':[35.16,126.85], '대전':[36.35,127.38], '울산':[35.54,129.31], '세종':[36.48,127.29],
  '수원':[37.26,127.03], '춘천':[37.88,127.73], '청주':[36.64,127.49], '천안':[36.82,127.15],
  '전주':[35.82,127.15], '목포':[34.81,126.39], '안동':[36.57,128.73], '창원':[35.23,128.68], '제주':[33.50,126.53],
};
