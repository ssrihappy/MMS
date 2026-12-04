import {importMailbox,parseOriginal} from './pop3.js';
import {initializeMailHistory} from './mail-history.js';

// SMTP AUTH precedes message submission. A timeout after DATA must never select a second transport.
export async function afterMailAuthFailure(primary,fallback,available) {
  try {return await primary();}
  catch(error) {
    if(!['EAUTH','mail_login_required','imap_auth'].includes(error.code) || !available())throw error;
    return fallback();
  }
}

function sourceOf(value) {
  if(typeof value?.raw!=='string' || !value.raw.length || value.raw.length>16*1024*1024 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value.raw))throw Error('웹메일에서 받은 원본을 확인할 수 없습니다.');
  return Buffer.from(value.raw,'base64');
}

async function listFolder(call,folder,since) {
  const items=[],ids=new Set();
  for(let offset=0;;) {
    const page=await call('list',{folder,offset});
    if(!Array.isArray(page?.items) || page.items.length>100 || !Number.isSafeInteger(page.total)) throw Error('웹메일 목록을 확인할 수 없습니다.');
    const fresh=page.items.filter(item=>Number.isSafeInteger(item.id) && item.id>0 && !ids.has(item.id));
    for(const item of fresh){ids.add(item.id);items.push(item);}
    offset+=page.items.length;
    if(!fresh.length || offset>=page.total || since && Date.parse(page.items.at(-1)?.sentAt)<since) return items;
  }
}

export function webMailbox({bridge,account,workspace,url}) {
  const call=(action,input)=>bridge.request(account,action,input);
  const read=async(folder,id)=>sourceOf(await call('read',{folder,id}));
  return {
    async inbox(limit) {
      const listed=await listFolder(call,'inbox',null);
      let cachedId,cached;
      const raw=async id=>{if(cachedId!==id){cached=await read('inbox',id);cachedId=id;}return cached;};
      return importMailbox({source:'webmail',list:async()=>listed.map(m=>({number:m.id,uid:'web:'+m.id,
        sourceUrl:new URL('/mail/inbox/messages/'+m.id,url()).href,webId:m.id,messageId:m.messageId})),headers:raw,read:raw},workspace,account,limit);
    },
    async sent(config,saved,persist) {
      const known=new Map(saved.filter(m=>m.webId).map(m=>[m.webId,m.mailId]));
      const identified=new Set(saved.filter(m=>m.messageId).map(m=>m.mailId));
      const seen=new Set(saved.map(m=>m.messageId).filter(Boolean));
      const since=config.since ?? initializeMailHistory(workspace).sentSince ?? Date.now()-config.syncDays*86400000;
      const items=await listFolder(call,'sent',since),messages=[];
      for(const item of items) {
        const webId=String(item.id);
        if(Date.parse(item.sentAt)<since || known.has(webId) && identified.has(known.get(webId)))continue;
        if(known.has(webId) && item.messageId){persist?.({webId,messageId:item.messageId});continue;}
        if(item.messageId && seen.has(item.messageId)) {persist?.({webId,messageId:item.messageId});continue;}
        const mail=await parseOriginal(await read('sent',item.id));
        if (!mail.from?.value.some(v=>v.address?.toLowerCase()===account))continue;
        const addresses=[mail.to,mail.cc,mail.bcc].flat().filter(Boolean).flatMap(group=>group.value.map(v=>v.address).filter(Boolean));
        const message={webId,messageId:mail.messageId || item.messageId,body:(mail.text || '').slice(0,50000),
          subject:mail.subject || '(제목 없음)',recipients:addresses,sentAt:new Date(item.sentAt || mail.date).toISOString(),
          replyToIds:[mail.inReplyTo,...[mail.references || []].flat()].filter(Boolean),
          sourceUrl:new URL('/mail/sent/messages/'+item.id,url()).href};
        messages.push(message);persist?.(message);
        if(messages.length>=config.maxSyncMessages) break;
      }
      return {messages,method:'PC 웹메일'};
    },
    async write(action,draft) {
      let parent=null;
      if(draft.threadId || draft.messageId) {
        const thread=draft.threadId && workspace.get('threads',draft.threadId);
        if(!thread || draft.sourceAccount && draft.sourceAccount!==account)throw Object.assign(Error('회신 원본을 수신한 계정을 발신 계정으로 선택해 주세요.'),{code:'web_rejected'});
        parent={id:thread.webId,messageId:thread.messageId,subject:thread.subject};
      }
      const receipt=await call(action,{to:draft.to,subject:draft.subject,body:draft.body,parent});
      if(!Number.isSafeInteger(receipt?.id) || receipt.id<=0) throw Object.assign(Error('웹메일의 접수 번호를 확인할 수 없습니다.'),{code:'web_unknown'});
      return receipt.id;
    }
  };
}
