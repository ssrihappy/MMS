import {createHash,randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {simpleParser} from 'mailparser';
import {draftBodyWithOriginal} from '../shared/draft-reply.js';
import {reviewedDraft} from './draft-transfer.js';
import {mailplugDraftFile,mailplugDraftHtml} from './mailplug-draft.js';
import {findMailplugDraft} from './provider-imap.js';

const conflict=message=>Object.assign(Error(message),{code:'draft_conflict',status:409});
const sourceHash=source=>createHash('sha256').update(source).digest('hex');
const changed='Mailplug의 기존 초안이 변경됐거나 이동했습니다. 임시보관함에서 해당 항목을 확인해 주세요.';
const compact=value=>(value||'').replace(/\s+/g,' ').trim();
const recipients=rows=>(rows||[]).map(r=>r.address?.toLowerCase()).join(', ');

function sameEnvelope(envelope,fields,account) {
  return envelope?.subject===fields.subject && recipients(envelope.from)===account.toLowerCase() &&
    recipients(envelope.to)===(fields.to||'').toLowerCase() &&
    recipients(envelope.cc)===(fields.cc||'').toLowerCase() && !envelope.bcc?.length;
}

async function snapshotPrevious(client,current,account,validity) {
  if(current.remoteUidValidity && current.remoteUidValidity!==validity)throw conflict(changed);
  const receipt=await findMailplugDraft(client,current,{remoteId:current.remoteId,remoteMessageId:current.remoteMessageId});
  if(!receipt)throw conflict(changed);
  const mail=await client.fetchOne(receipt.remoteId,{source:true,envelope:true},{uid:true});
  if(!mail?.source || !sameEnvelope(mail.envelope,current,account))throw conflict(changed);
  const hash=sourceHash(mail.source);
  if(current.remoteSourceHash){
    if(hash!==current.remoteSourceHash)throw conflict(changed);
  }else{
    // Older releases stored no fingerprint. Preserve attachments and edits made outside MMS.
    const parsed=await simpleParser(mail.source),body=draftBodyWithOriginal(current);
    if(parsed.attachments.length || (parsed.html?.trimEnd?.()!==mailplugDraftHtml(body) && compact(parsed.text)!==compact(body)))throw conflict(changed);
  }
  return {uid:receipt.remoteId,hash};
}

async function writeRevision(client,account,current,pending,checkpoint) {
  const folders=await client.list();
  const drafts=folders.find(f=>f.specialUse==='\\Drafts' || f.flags?.has('\\Drafts'));
  if(!drafts)throw conflict('설정에서 IMAP 임시보관함 연결을 확인해 주세요.');
  const trash=folders.find(f=>f.specialUse==='\\Trash' || f.flags?.has('\\Trash'));
  const box=await client.mailboxOpen(drafts.path);
  const validity=String(box.uidValidity),fields=pending.fields;
  if(pending.validity && validity!==pending.validity)throw conflict(changed);
  if(current.remoteUrl && (!trash || trash.path===drafts.path || !client.capabilities.has('MOVE')))
    throw conflict('이 사서함에서는 이전 초안을 휴지통으로 옮길 수 없습니다.');
  if(!pending.validity){
    pending.previous=current.remoteUrl?await snapshotPrevious(client,current,account,validity):null;
    pending.validity=validity;
    pending.firstUid=box.uidNext;
  }

  const body=draftBodyWithOriginal({...current,...fields});
  const key={remoteMessageId:pending.messageId};
  let receipt=pending.attempted && await findMailplugDraft(client,fields,key);
  if(!receipt){
    // An unchanged UIDNEXT proves no message was appended before the interrupted connection closed.
    if(pending.attempted && (!pending.firstUid || pending.firstUid!==box.uidNext))
      throw conflict('저장 요청한 수정본을 식별하지 못했습니다. Mailplug 임시보관함을 확인해 주세요.');
    const file=await mailplugDraftFile(account,{...current,...fields,body},pending.messageId);
    pending.attempted=true;
    checkpoint();
    let appended;
    try{appended=await client.append(drafts.path,file.bytes,['\\Seen','\\Draft']);}
    catch(e){
      if(['NO','BAD'].includes(e.responseStatus)){
        pending.attempted=false;
        throw conflict('Mailplug에서 IMAP 임시저장을 거절했습니다.');
      }
      throw e;
    }
    if(appended?.uid)receipt=await findMailplugDraft(client,fields,{...key,remoteId:appended.uid});
    // An APPEND can succeed before Mailplug exposes the new UID to SEARCH/FETCH on this connection.
    for(const wait of [0,250,500,1000,2000]){
      if(receipt)break;
      if(wait)await delay(wait);
      const refreshed=await client.mailboxOpen(drafts.path);
      if(String(refreshed.uidValidity)!==validity)throw conflict(changed);
      receipt=await findMailplugDraft(client,fields,key);
    }
  }
  if(!receipt)throw conflict('Mailplug 임시보관함에서 수정본을 확인하지 못했습니다.');
  const saved=await client.fetchOne(receipt.remoteId,{envelope:true,source:true},{uid:true});
  if(!saved?.source || !sameEnvelope(saved.envelope,fields,account))throw conflict('저장한 제목이나 수신자가 일치하지 않습니다.');
  const parsed=await simpleParser(saved.source);
  if(parsed.messageId!==pending.messageId || parsed.html?.trimEnd?.()!==mailplugDraftHtml(body))
    throw conflict('Mailplug에 저장한 본문을 확인하지 못했습니다.');

  if(pending.previous){
    const {uid,hash}=pending.previous;
    const old=await client.fetchOne(uid,{source:true,envelope:true},{uid:true});
    if(old){
      if(uid===receipt.remoteId || !old.source || sourceHash(old.source)!==hash || !sameEnvelope(old.envelope,current,account))
        throw conflict(changed);
      if(!await client.messageMove(uid,trash.path,{uid:true}) || await client.fetchOne(uid,{uid:true},{uid:true}))
        throw conflict('수정본은 저장됐지만 이전 초안의 휴지통 이동을 확인하지 못했습니다.');
    }
  }
  return {...receipt,remoteUidValidity:validity,remoteSourceHash:sourceHash(saved.source)};
}

export async function saveMailplugImapDraft(mailbox,id,input,webmailUrl,emit,onSaved) {
  const {workspace,account}=mailbox,current=workspace.get('drafts',id);
  if(!current || input?.from!==account)throw conflict('초안과 발신 계정을 확인해 주세요.');
  let pending=current.imapPending;
  if(pending){
    if(current.status!=='save_unknown' || input.resume!==true)throw conflict('이 초안의 저장 상태를 먼저 확인해 주세요.');
  }else{
    if(current.status==='saved' && !input.replace)return current;
    // A replay of a completed revision may carry its old version stamp.
    const reviewInput=current.status==='saved'?{...input,updatedAt:current.updatedAt}:input;
    const reviewed=reviewedDraft(mailbox,id,reviewInput,{editSaved:true});
    const {to,cc,subject,body,includeOriginal}=reviewed;
    const fields={to,cc,subject,body,includeOriginal};
    if(current.status==='saved' && Object.keys(fields).every(k=>(fields[k]??'')===(current[k]??'')))return current;
    if(current.updatedAt!==input.updatedAt)throw conflict('초안이 변경되었습니다. 다시 열어 확인해 주세요.');
    pending={messageId:'<'+randomUUID()+'@'+account.split('@')[1]+'>',fields};
  }
  const checkpoint=()=>workspace.put('drafts',{...current,status:'saving_remote',imapPending:pending});
  workspace.put('drafts',{...current,status:'preparing_transfer',imapPending:pending});emit();
  let remote;
  try{
    remote=await mailbox.access.imap(c=>writeRevision(c,account,current,pending,checkpoint));
  }catch(error){
    const status=pending.attempted?'save_unknown':current.remoteUrl?'saved':'local';
    workspace.put('drafts',{...current,...(status==='local'?pending.fields:{}),status,imapPending:pending.attempted?pending:null,sendError:error.message});
    emit();throw error;
  }
  const result=workspace.put('drafts',{...current,...pending.fields,...remote,remoteUrl:new URL('/mail/draft',webmailUrl).href,
    status:'saved',imapPending:null,sendError:null,needsMailplugLogin:false,updatedAt:new Date().toISOString()});
  emit();onSaved();return result;
}
