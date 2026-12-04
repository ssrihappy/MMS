import { randomUUID } from 'node:crypto';
import nodemailer from 'nodemailer';
import { appPassword } from './mailplug-auth.js';
import { archiveSentDraft } from './waiting.js';

import {mailProviders,loginName} from '../shared/mail-providers.js';
const conflict = message => Object.assign(Error(message), {status: 409});

export async function mailTransport(account, password, provider='mailplug') {
  const {smtp:host,port}=mailProviders[provider];
  return nodemailer.createTransport({
    host, port, secure:port===465, requireTLS:port===587,
    tls: { servername: host, minVersion: 'TLSv1.2', rejectUnauthorized: true },
    auth: { user: loginName(provider,account), pass: appPassword(password) },
    connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 45000,
    disableFileAccess: true, disableUrlAccess: true,
  });
}

const unknownMessage = '발송 접수 여부를 확인할 수 없습니다. 중복 발송을 막기 위해 이 초안의 발송을 중지했습니다. 보낸메일함을 확인해 주세요.';

export function recoverInterruptedSends(db) {
  db.prepare("UPDATE work.records SET value=json_set(value,'$.status','send_unknown','$.sendError',?) WHERE kind LIKE 'pop3/%/drafts' AND json_extract(value,'$.status')='sending'").run(unknownMessage);
}

export async function sendDraft({account, workspace}, id, review, emit, transportFor = mailTransport) {
  if (!account) throw Error('설정에서 발신 메일 계정으로 로그인해 주세요.');
  let draft;
  let previous;
  workspace.transaction(() => {
    draft = workspace.get('drafts', id);
    if (!draft) {
      const sent=workspace.list('sent').find(m=>m.draftId===id);
      if (sent && review?.from===account) {
        previous={status:'sent',sentAt:sent.sentAt,sentMessageId:sent.messageId};
        return;
      }
    }
    if (!draft) throw Object.assign(Error('이 계정의 초안을 찾을 수 없습니다.'), {status:404});
    if (review?.from !== account || ['to','subject','body'].some(key => review[key] !== draft[key])) {
      throw conflict('저장된 초안이나 발신 계정이 변경되었습니다. 내용을 다시 확인해 주세요.');
    }
    if (draft.status === 'sent') return;
    if (draft.status === 'send_unknown') throw conflict(unknownMessage);
    if (draft.status === 'sending') throw conflict('이미 발송 중인 초안입니다.');
    if (draft.status === 'web_pending') throw conflict('웹메일 보낸메일함에서 발송 결과를 먼저 확인해 주세요.');
    if (['preparing_transfer','saving_remote','save_unknown'].includes(draft.status)) throw conflict('웹메일 임시저장 결과를 먼저 확인해 주세요.');
    if (!/^[^\s@,;:<>()\[\]"\\\x00-\x1f\x7f]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+$/u.test(draft.to || '') || draft.to.length > 254) {
      throw Error('받는 사람에 메일 주소 한 개를 입력한 뒤 저장해 주세요.');
    }
    if (typeof draft.subject !== 'string' || !draft.subject.trim() || /[\r\n\0]/.test(draft.subject) ||
        typeof draft.body !== 'string' || !draft.body.trim()) throw Error('제목과 본문을 확인한 뒤 저장해 주세요.');
    workspace.put('drafts', { ...draft, status: 'sending', sendError: null });
  });
  if (previous) return previous;
  if (draft.status === 'sent') {
    workspace.transaction(()=>archiveSentDraft(workspace,draft));
    return {status:'sent',sentAt:draft.sentAt,sentMessageId:draft.sentMessageId};
  }
  emit();

  let transport, receipt;
  try {
    transport = await transportFor(account,draft);
    const parentId = /^<[^<>\s]+@[^<>\s]+>$/.test(draft.messageId) ? draft.messageId : undefined;
    receipt = await transport.sendMail({
      from: {address: account, name: ''}, to: {address: draft.to, name: ''},
      envelope: {from: account, to: [draft.to]},
      subject: draft.subject, text: draft.body, inReplyTo: parentId, references: parentId,
      messageId: '<' + randomUUID() + '@' + account.split('@')[1] + '>',
    });
  } catch (error) {
    const rejected = !transport || error.responseCode >= 400 ||
      ['EAUTH','EDNS','ETLS','EENVELOPE','ECONNREFUSED','web_rejected','mail_login_required'].includes(error.code) || error.errno === 'ECONNREFUSED';
    const message = ['web_rejected','mail_login_required'].includes(error.code) ? error.message : !transport ? 'SMTP 설정 또는 등록한 앱 비밀번호를 확인해 주세요.'
      : error.code === 'EAUTH' ? 'SMTP 인증에 실패했습니다. 앱 비밀번호와 SMTP 사용 설정을 확인해 주세요.'
      : rejected ? 'SMTP 서버에 접수되지 않았습니다. 수신 주소와 연결 상태를 확인한 뒤 다시 시도해 주세요.' : unknownMessage;
    workspace.put('drafts', { ...draft, status: rejected ? draft.status : 'send_unknown', sendError: message });
    emit();
    throw Object.assign(Error(message),{code:error.code});
  } finally { transport?.close?.(); }
  const sent={status:'sent',sentAt:new Date().toISOString(),sentMessageId:receipt.messageId,...(receipt.webId?{webId:receipt.webId}:{})};
  workspace.transaction(()=>archiveSentDraft(workspace,{...draft,...sent}));
  emit();
  return sent;
}
