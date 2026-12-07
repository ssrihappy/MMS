export const initialMailWindow = 14 * 86400000;

const sentKeys=['webId','imapId','messageId','draftId'];
export function rememberSent(workspace,mail,mailId) {
  for (const key of sentKeys) if (mail[key]) {
    workspace.put('sent-seen',{id:key+':'+mail[key],[key]:mail[key],mailId});
  }
}

export function previousSent(workspace,mail) {
  for (const key of sentKeys) if (mail[key]) {
    const row=workspace.get('sent-seen',key+':'+mail[key]);
    if (row) return row.mailId;
  }
}

export function initializeMailHistory(workspace,now=Date.now()) {
  let history=workspace.get('meta','mail-import-history');
  if (history?.windowDays===14) return history;
  const since=now-initialMailWindow;
  if (history) {
    // Recheck outstanding legacy imports against the new boundary. Keep seen IDs.
    const previousInbox=Date.parse(workspace.get('meta','mail-sync')?.lastAt);
    const previousSent=workspace.get('meta','sent-sync')?.coveredAt;
    return workspace.put('meta',{...history,windowDays:14,reviewSince:since,
      inboxSince:Number.isFinite(previousInbox)?Math.min(since,previousInbox):since,
      sentSince:Number.isFinite(previousSent)?Math.min(since,previousSent):since,snapshots:{}});
  }
  workspace.transaction(()=>{
    const existing=new Set([...workspace.ids('threads'),...workspace.originalIds()]);
    // Older versions also kept the POP3 thread ID after a message's tasks were analyzed.
    for (const id of workspace.ids('todo-analysis')) if (/^[a-f0-9]{64}$/.test(id)) existing.add(id);
    for (const id of existing) workspace.put('pop3-seen',{id});
    const sent=workspace.list('sent');
    for (const mail of sent) rememberSent(workspace,mail,mail.id);
    history={id:'mail-import-history',windowDays:14,reviewSince:since,inboxSince:since,sentSince:since};
    workspace.put('meta',history);
  });
  return history;
}
