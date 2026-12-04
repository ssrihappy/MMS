import { ImapFlow } from 'imapflow';
import { parseOriginal } from './pop3.js';

function bodyParts(node) {
  if (!node || node.disposition?.toLowerCase()==='attachment') return [];
  if (node.type?.startsWith('multipart/')) return (node.childNodes || []).flatMap(bodyParts);
  return ['text/plain','text/html'].includes(node.type) ? [node] : [];
}

export async function readSentFolder(client,account,config,known,knownMessages=new Set(),persist) {
  const folders=(await client.list()).filter(folder=>!folder.flags?.has('\\Noselect'));
  const sent=folders.find(f=>f.specialUse==='\\Sent') || folders.find(f=>
    /^(?:sent(?: items| messages| mail)?|보낸\s*(?:메일|편지)함)$/i.test(f.name));
  if (!sent) throw Error('IMAP에서 보낸메일함을 찾지 못했습니다.');
  const box=await client.mailboxOpen(sent.path,{readOnly:true});
  const key=uid=>JSON.stringify([sent.path,String(box.uidValidity),uid]);
  const since=new Date(config.since ?? Date.now()-config.syncDays*86400000);
  const uids=await client.search({since},{uid:true});
  if (!Array.isArray(uids)) throw Error('IMAP 메일 목록을 읽지 못했습니다.');
  const pending=uids.filter(uid=>!known.has(key(uid))).sort((a,b)=>b-a);
  const result=[];
  for (let offset=0;offset<pending.length && result.length<config.maxSyncMessages;offset+=50) {
    const rows=await client.fetchAll(pending.slice(offset,offset+50),{envelope:true,bodyStructure:true,internalDate:true},{uid:true});
    for (const row of rows.sort((a,b)=>b.uid-a.uid)) {
      const env=row.envelope;
      if (!env?.from?.some(p=>p.address?.toLowerCase()===account.toLowerCase())) continue;
      const stamp=new Date(env.date || row.internalDate);
      if (!Number.isFinite(stamp.getTime()) || stamp<since) continue;
      const identity={imapId:key(row.uid),messageId:env.messageId || null};
      if (identity.messageId && knownMessages.has(identity.messageId)) {
        persist?.(identity);
        continue;
      }
      const parts=bodyParts(row.bodyStructure);
      const part=parts.find(p=>p.type==='text/plain') || parts[0];
      let body='';
      if (part) {
        const {content}=await client.download(row.uid,part.part || '1',{uid:true,maxBytes:200000});
        if (!content) throw Error('보낸 메일 본문을 읽지 못했습니다.');
        const chunks=[];
        for await (const chunk of content) chunks.push(Buffer.from(chunk));
        const value=Buffer.concat(chunks).toString('utf8');
        body=part.type==='text/html' ? (await parseOriginal('Content-Type: text/html; charset=utf-8\r\n\r\n'+value)).text || '' : value;
      }
      const message={...identity,...(env.inReplyTo?{replyToIds:[env.inReplyTo]}:{}),subject:env.subject || '(제목 없음)',
        sentAt:stamp.toISOString(),body:body.slice(0,50000),
        recipients:[...(env.to || []),...(env.cc || []),...(env.bcc || [])].map(p=>p.address).filter(Boolean)};
      persist?.(message);
      if (message.messageId) knownMessages.add(message.messageId);
      result.push(message);
      if (result.length>=config.maxSyncMessages) break;
    }
  }
  return result;
}

export async function collectImapSent(account,password,config,known,knownMessages,persist) {
  const client=new ImapFlow({host:'imap.mailplug.co.kr',port:993,secure:true,logger:false,
    tls:{minVersion:'TLSv1.2',rejectUnauthorized:true},auth:{user:account,pass:password,loginMethod:'LOGIN'},
    connectionTimeout:10000,greetingTimeout:10000,socketTimeout:20000,disableAutoIdle:true});
  client.on('error',()=>client.close());
  try {
    await client.connect();
    return await readSentFolder(client,account,config,known,knownMessages,persist);
  } catch (error) {
    if (error.authenticationFailed) throw Object.assign(Error('등록된 앱 비밀번호로 IMAP 인증이 거절됐습니다.'),{code:'imap_auth'});
    throw Error('IMAP 보낸메일함을 읽을 수 없습니다.');
  } finally { client.close(); }
}

// One collector per mailbox. User-initiated refreshes also retry after IMAP settings change.
export function sentCollector({account,password,webmail,webAfterAuth=()=>null,imap=collectImapSent,now=Date.now}) {
  let retryAt=0, imapError='';
  return async (config,saved,interactive,background,persist)=>{
    const knownMessages=new Set(saved.map(m=>m.messageId).filter(Boolean));
    if (!interactive && (!background || now()>=retryAt)) {
      try {
        const messages=await imap(account,password(),config,new Set(saved.map(m=>m.imapId).filter(Boolean)),knownMessages,persist);
        retryAt=0;
        return {messages,method:'IMAP'};
      } catch (e) {
        imapError=e.message;
        const pc=e.code==='imap_auth' && webAfterAuth();
        if(pc) return pc.sent(config,saved,persist);
        retryAt=now()+(e.code==='imap_auth'?24*60:Math.max(5,config.pollMinutes))*60000;
      }
    }
    try {
      const messages=await webmail.collectSent(config,account,new Set(saved.map(m=>m.webId).filter(Boolean)),interactive,knownMessages,persist);
      return {messages,method:'웹메일'};
    } catch (e) {throw Error([imapError,e.message].filter(Boolean).join(' '));}
  };
}
