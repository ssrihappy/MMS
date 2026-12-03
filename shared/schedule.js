export function dateKey(date) {
  return [date.getFullYear(), String(date.getMonth()+1).padStart(2,'0'), String(date.getDate()).padStart(2,'0')].join('-');
}

export function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  return dateKey(new Date(value+'T12:00:00')) === value;
}

export function validTime(value) {
  return typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
}

export function replyDates(mail) {
  const entries=mail.calendarEntries || {}, dates=[];
  const due=entries.due?.due ?? mail.due;
  for(const slot of ['due','followUp']) {
    const edit=entries[slot] || {}, date=edit.due ?? mail[slot] ?? '';
    if(edit.hidden || (slot==='due' && !date && mail.followUp)) continue;
    if(slot==='followUp' && (!date || (due===date && (entries.due?.time || '')===(edit.time || '')))) continue;
    dates.push({slot,edit,date,title:edit.text ?? mail.subject});
  }
  return dates;
}

export function todoSchedule(todo) {
  const kind = todo.kind || (/미팅|회의|면담|인터뷰/.test(todo.text) ? 'meeting' : 'task');
  if (validDate(todo.due)) return {date:todo.due,kind,time:todo.time || ''};
  // Older checklists kept dates in the task text. Only use an unambiguous explicit date.
  const match = String(todo.due || todo.text).match(/(?:(\d{4})\s*(?:년\s*|[-./]))?(\d{1,2})\s*(?:월\s*|[-./])(\d{1,2})(?:일|\b)/);
  const year = match?.[1] || (todo.receivedAt && new Date(todo.receivedAt).getFullYear());
  const candidate = year && match ? [year,match[2].padStart(2,'0'),match[3].padStart(2,'0')].join('-') : '';
  return {date:todo.scheduleEdited || !validDate(candidate) ? '' : candidate,kind,time:todo.time || ''};
}
