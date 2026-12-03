export const periods = ['오늘', '금주', '이번달', '언젠가'];

export function todoPeriod(section) {
  if (periods.includes(section)) return section;
  if (section === '이번 주') return '금주';
  if (section === '대기 중') return '언젠가';
  return '오늘';
}
