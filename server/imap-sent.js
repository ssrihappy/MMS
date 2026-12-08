import {imapBatch} from './imap-cursor.js';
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

// Open the original only when a user expands the message. UIDs are folder- and epoch-specific.
export async function readSentOriginal(client, mail) {
  const folder = await findSentFolder(client);
  const box = await client.mailboxOpen(folder.path,{readOnly:true});
  const [path, validity, uid] = mail.imapId ? JSON.parse(mail.imapId) : [];
  const read = async id => {
    const row = await client.fetchOne(id,{source:true,envelope:true},{uid:true});
    return row?.source && (!mail.messageId || row.envelope?.messageId === mail.messageId) ? row.source : null;
  };
  if (path === folder.path && validity === String(box.uidValidity) && Number.isSafeInteger(uid)) {
    const source = await read(uid);
    if (source) return source;
  }
  if (mail.messageId) {
    const matches = await client.search({header:{'message-id':mail.messageId}},{uid:true});
    for (const id of matches || []) {
      const source = await read(id);
      if (source) return source;
    }
  }
  return null;
}

export async function readSentFolder(client,account,config,known,knownMessages=new Set(),persist,workspace) {
  const sent=await findSentFolder(client);
  const box=await client.mailboxOpen(sent.path,{readOnly:true});
  const key=uid=>JSON.stringify([sent.path,String(box.uidValidity),uid]);
  const since=new Date(config.since ?? Date.now()-config.syncDays*86400000);
  const batch=workspace && await imapBatch(client,workspace,sent.path,box,Number(config.initialSince ?? since),config.maxSyncMessages,config.checkedAt);
  const uids=batch?batch.uids:await client.search({since},{uid:true});
  if (!Array.isArray(uids)) throw Error('IMAP 메일 목록을 읽지 못했습니다.');
  const pending=uids.filter(uid=>!known.has(key(uid))).sort((a,b)=>b-a);
  const result=[];
  for (let offset=0;offset<pending.length && result.length<config.maxSyncMessages;offset+=50) {
    const rows=await client.fetchAll(pending.slice(offset,offset+50),{envelope:true,bodyStructure:true,internalDate:true},{uid:true});
    for (const row of rows.sort((a,b)=>b.uid-a.uid)) {
      const env=row.envelope;
      if (!env) throw Error('보낸 메일 정보를 읽지 못했습니다.');
      const stamp=new Date(env.date || row.internalDate);
      if (!Number.isFinite(stamp.getTime()) || (batch ? batch.initial && new Date(row.internalDate || stamp)<batch.cutoff : stamp<since)) continue;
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
  batch?.commit();
  return result;
}

export function sentCollector({account,webmail,readImap}) {
  return async (config,workspace,interactive,_background,persist)=>{
    function seen(key) {
      const added=new Set();
      return {has:id=>added.has(id) || !!workspace.get('sent-seen',key+':'+id),add:id=>added.add(id)};
    }
    const messages=seen('messageId');
    if (interactive && webmail) {
      const rows=await webmail.collectSent(config,account,seen('webId'),true,messages,persist);
      return {messages:rows,method:'웹메일'};
    }
    const rows=await readImap(config,seen('imapId'),messages,persist);
    return {messages:rows,method:'IMAP'};
  };
}
