import {ImapFlow} from 'imapflow';
import MailComposer from 'nodemailer/lib/mail-composer/index.js';
import {randomUUID} from 'node:crypto';
import {loginName,mailProviders} from '../shared/mail-providers.js';
import {importMailbox} from './pop3.js';
import {imapBatch} from './imap-cursor.js';
import {initializeMailHistory} from './mail-history.js';
import {mailplugDraftHtml} from './mailplug-draft.js';

export async function withImap(provider,email,password,operation) {
  const client=new ImapFlow({host:mailProviders[provider].imap,port:993,secure:true,logger:false,
    auth:{user:loginName(provider,email),pass:password},tls:{minVersion:'TLSv1.2',rejectUnauthorized:true},
    connectionTimeout:10000,greetingTimeout:10000,socketTimeout:30000,disableAutoIdle:true});
  client.on('error',()=>client.close());
  try {
    await client.connect();
    return await operation(client);
  } catch (error) {
    if (error.authenticationFailed) throw Object.assign(Error('IMAP 로그인에 실패했습니다. 앱 비밀번호와 IMAP 사용 설정을 확인해 주세요.'),{code:'mail_login_required'});
    throw error;
  } finally {client.close();}
}

export async function importImapInbox(client,workspace,email,limit) {
  const box=await client.mailboxOpen('INBOX',{readOnly:true});
  const {inboxSince}=initializeMailHistory(workspace);
  const deliveryDates=new Map();
  async function fetchPart(uid,field) {
    const fields=field==='headers'?{headers:true,internalDate:true}:{source:true};
    const message=await client.fetchOne(uid,fields,{uid:true});
    if (message===false) return false;
    if (!message?.[field]) throw Error('메일 원문을 읽지 못했습니다. 다시 동기화해 주세요.');
    if (field==='headers' && message.internalDate) deliveryDates.set(uid,message.internalDate);
    return message[field];
  }
  const batch=await imapBatch(client,workspace,'INBOX',box,inboxSince,limit);
  const result=await importMailbox({source:'imap',list:async()=>batch.uids.map(number=>({
    number,uid:'imap:'+box.uidValidity+':'+number,initialCutoff:batch.initial?batch.cutoff:null
  })),deliveryDate:uid=>deliveryDates.get(uid),headers:uid=>fetchPart(uid,'headers'),read:uid=>fetchPart(uid,'source')},workspace,email,limit);
  batch.commit();
  return {...result,remaining:batch.remaining};
}

export async function appendDraft(client,provider,email,draft,beforeWrite,webmailUrl=mailProviders.mailplug.web) {
  const folders=await client.list();
  const folder=folders.filter(f=>!f.flags?.has('\\Noselect')).find(f=>f.specialUse==='\\Drafts' || f.flags?.has('\\Drafts')) || folders.find(f=>/^(drafts?|임시(?:저장|보관|편지|메일)함?)$/i.test(f.name));
  if (!folder) throw Error('IMAP 임시보관함을 찾을 수 없습니다.');
  const remoteMessageId='<'+randomUUID()+'@'+email.split('@')[1]+'>';
  const message=await new MailComposer({messageId:remoteMessageId,disableFileAccess:true,disableUrlAccess:true,
    from:email,to:draft.to,cc:draft.cc || undefined,subject:draft.subject,
    ...(provider==='mailplug'?{html:mailplugDraftHtml(draft.body)}:{text:draft.body}),
    inReplyTo:draft.messageId || undefined,references:draft.references?.length?draft.references:draft.messageId || undefined
  }).compile().build();
  beforeWrite();
  try {
    const receipt=await client.append(folder.path,message,['\\Draft']);
    if (!receipt) throw Error();
  } catch (error) {
    if (['NO','BAD'].includes(error.responseStatus)) throw Error('메일 서버가 임시저장을 거절했습니다.');
    throw Object.assign(Error('웹메일 임시보관함에서 저장 결과를 확인해 주세요.'),{code:'draft_save_unknown'});
  }
  const remoteUrl=provider==='mailplug'?new URL('/mail/draft',webmailUrl).href:
    provider==='gmail'?'https://mail.google.com/mail/?authuser='+encodeURIComponent(email)+'#drafts':mailProviders[provider].web;
  return {remoteUrl,remoteMessageId};
}
