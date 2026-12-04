import { parseOriginal } from './pop3.js';

function bodyParts(node) {
  if (!node || node.disposition?.toLowerCase()==='attachment') return [];
  if (node.type?.startsWith('multipart/')) return (node.childNodes || []).flatMap(bodyParts);
  return ['text/plain','text/html'].includes(node.type) ? [node] : [];
}

export async function findSentFolder(client) {
  const folders=(await client.list()).filter(folder=>!folder.flags?.has('\\Noselect'));
  const sent=folders.find(f=>f.specialUse==='\\Sent' || f.flags?.has('\\Sent')) || folders.find(f=>
    /^(?:sent(?: items| messages| mail)?|보낸\s*(?:메일|편지)(?:함)?)$/i.test(f.name));
  if (!sent) throw Object.assign(Error('IMAP에서 보낸메일함을 찾지 못했습니다.'),{code:'sent_folder_missing'});
  return sent;
}

export async function readSentFolder(client,account,config,known,knownMessages=new Set(),persist) {
  const sent=await findSentFolder(client);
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
      if (!env) continue;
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

export function sentCollector({account,webmail,readImap}) {
  return async (config,saved,interactive,_background,persist)=>{
    const messages=new Set(saved.map(m=>m.messageId).filter(Boolean));
    if (interactive && webmail) {
      const rows=await webmail.collectSent(config,account,new Set(saved.map(m=>m.webId).filter(Boolean)),true,messages,persist);
      return {messages:rows,method:'웹메일'};
    }
    const rows=await readImap(config,new Set(saved.map(m=>m.imapId).filter(Boolean)),messages,persist);
    return {messages:rows,method:'IMAP'};
  };
}
