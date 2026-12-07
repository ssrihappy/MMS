import { initialMailWindow } from './mail-history.js';
import { createHash } from 'node:crypto';

export function analysisKeys(mail) {
  return mail.messageId ? [mail.id,'message:'+mail.messageId] : [mail.id];
}

// Join replies by message headers. Webmail imports can also match on subject and correspondent.
export function todoConversations(workspace,account,{receive=true,send=true}={},since,now) {
  if (!(receive && workspace.hasAnalysisMail('threads',since.receive)) &&
      !(send && workspace.hasAnalysisMail('sent',since.send))) return [];
  const contextSince=folder=>Math.min(since[folder],now-initialMailWindow);
  const mails=(receive?workspace.analysisMail('threads',contextSince('receive')):[]).map(t=>({...t,direction:'received'}));
  for (const sent of send?workspace.analysisMail('sent',contextSince('send')):[]) mails.push({
    id:'sent:'+sent.id,sentId:sent.id,direction:'sent',email:account,receivedAt:sent.sentAt,observedAt:sent.observedAt,
    recipients:sent.recipients,subject:sent.subject,body:sent.body,messageId:sent.messageId,replyToIds:sent.replyToIds
  });
  const loaded=new Set(mails.map(mail=>mail.id));
  for (const [kind,active] of [['threads',receive],['sent',send]]) {
    if (!active) continue;
    for (const row of workspace.openTodoMail(kind)) {
      const id=kind==='sent'?'sent:'+row.id:row.id;
      if (!loaded.has(id)) mails.push({...row,id,sentId:kind==='sent'?row.id:null,taskLink:true,receivedAt:''});
    }
  }
  const parents=mails.map((_,i)=>i);
  function root(i) {
    while (parents[i]!==i) { parents[i]=parents[parents[i]]; i=parents[i]; }
    return i;
  }
  const byKey=new Map();
  for (const [i,mail] of mails.entries()) {
    const keys=[mail.messageId,...mail.replyToIds || []].filter(Boolean).map(id=>'header:'+id);
    const subject=(mail.subject || '').replace(/^(?:\s*(?:re|fw|fwd|답장|전달)\s*:\s*)+/gi,'').trim().toLowerCase();
    const peers=mail.sentId ? mail.recipients : [mail.email];
    if (subject) for (const address of peers || []) if (address && address.toLowerCase()!==account)
      keys.push('subject:'+JSON.stringify([subject,address.toLowerCase()]));
    for (const key of keys) {
      if (byKey.has(key)) parents[root(i)]=root(byKey.get(key));
      else byKey.set(key,i);
    }
  }
  const groups=new Map();
  for (const [i,mail] of mails.entries()) {
    const id=root(i);
    if (!groups.has(id)) groups.set(id,[]);
    groups.get(id).push(mail);
  }
  const pending=[];
  for (const group of groups.values()) {
    group.sort((a,b)=>b.receivedAt.localeCompare(a.receivedAt) || a.id.localeCompare(b.id));
    const seen=new Set(), fresh=[];
    for (const m of group) {
      if (m.taskLink) continue;
      const keys=analysisKeys(m);
      if (keys.some(key=>seen.has(key))) continue;
      keys.forEach(key=>seen.add(key));
      m.fingerprint=createHash('sha256').update(JSON.stringify([m.subject,m.body,m.recipients,m.replyToIds])).digest('hex');
      if (Date.parse(m.observedAt || m.receivedAt)<since[m.sentId?'send':'receive']) continue;
      const records=keys.map(key=>workspace.get('todo-analysis',key)).filter(Boolean);
      if (m.state!=='done' && !records.some(r=>!r.fingerprint || r.fingerprint===m.fingerprint)) fresh.push(m);
    }
    // Keep each new message in an analysis input even on the initial history import.
    const mailIds=new Set(group.map(m=>m.id));
    for (let i=0;i<fresh.length;i+=5) {
      const sources=fresh.slice(i,i+5);
      const context=group.filter(m=>!m.taskLink && !sources.includes(m)).slice(0,5);
      pending.push({latest:sources[0],sources,context,mailIds});
    }
  }
  return pending.sort((a,b)=>b.latest.receivedAt.localeCompare(a.latest.receivedAt) || a.latest.id.localeCompare(b.latest.id));
}

export function mailForAnalysis(mail,bodyLimit) {
  return {direction:mail.direction,receivedAt:mail.receivedAt,sender:mail.sender,from:mail.email,
    recipientRole:mail.role,recipients:mail.recipients,subject:mail.subject,body:(mail.body || '').slice(0,bodyLimit)};
}
