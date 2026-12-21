import {draftRecipients} from './draft-reply.js';
import {draftBodyWithOriginal} from '../shared/draft-reply.js';

const conflict=message=>Object.assign(Error(message),{status:409});
const uncertain='웹메일 임시보관함에서 저장 결과를 확인해 주세요.';

export function recoverDraftTransfers(db) {
  if (!db.prepare(`SELECT 1 FROM work.records WHERE kind LIKE 'pop3/%/drafts'
    AND json_extract(value,'$.status') IN ('sending','preparing_transfer','saving_remote') LIMIT 1`).get()) return;
  db.prepare("UPDATE work.records SET value=json_set(value,'$.status','save_unknown','$.sendError',?) WHERE kind LIKE 'pop3/%/drafts' AND json_type(value,'$.imapPending')='object' AND json_extract(value,'$.status') IN ('saving_remote','preparing_transfer')").run(uncertain);
  const update=db.prepare("UPDATE work.records SET value=json_set(value,'$.status',?,'$.sendError',?) WHERE kind LIKE 'pop3/%/drafts' AND json_extract(value,'$.status')=?");
  update.run('send_unknown','이전 버전에서 발송 결과를 확인하지 못했습니다. 웹메일의 보낸메일함을 확인하세요.','sending');
  db.prepare("UPDATE work.records SET value=json_set(value,'$.status','saved','$.sendError',NULL) WHERE kind LIKE 'pop3/%/drafts' AND json_extract(value,'$.status')='preparing_transfer' AND json_extract(value,'$.remoteUrl') IS NOT NULL").run();
  update.run('local',null,'preparing_transfer');
  update.run('save_unknown',uncertain,'saving_remote');
}

export function reviewedDraft({workspace,account},id,input,{editSaved=false}={}) {
  if (!account || input?.from!==account) throw Error('초안을 전달할 메일 계정을 확인해 주세요.');
  const current=workspace.get('drafts',id);
  if (!current) throw Object.assign(Error('초안을 찾을 수 없습니다.'),{status:404});
  if (current.status==='saved' && !editSaved) return current;
  if (current.status!=='local' && !(editSaved && current.status==='saved')) throw conflict('현재 상태에서는 이 초안을 전달할 수 없습니다.');
  if (current.updatedAt!==input.updatedAt) throw conflict('초안이 변경되었습니다. 다시 열어 확인해 주세요.');
  const {subject,body,to}=input;
  if (typeof subject!=='string' || !subject.trim() || subject.length>1000 || /[\r\n\0]/.test(subject) ||
      typeof body!=='string' || !body.trim() || body.length>50000) throw Error('초안 제목과 본문을 확인해 주세요.');
  const recipients=draftRecipients(to,input.cc ?? current.cc);
  const draft={...current,...recipients,subject,body,updatedAt:new Date().toISOString(),sendError:null};
  if (draft.originalQuote && typeof input.includeOriginal==='boolean') draft.includeOriginal=input.includeOriginal;
  return draft;
}

export async function transferDraft(mailbox,id,input,save,emit,onSaved=()=>{}) {
  const {workspace}=mailbox;
  const draft=reviewedDraft(mailbox,id,input);
  const recovering=draft.status==='saved' && mailbox.provider==='mailplug' && input.recoverMailplug===true && !draft.remoteId;
  if (draft.status==='saved' && !recovering) return draft;
  workspace.put('drafts',{...draft,status:'preparing_transfer'});emit();
  let remote;
  try {
    remote=await save({...draft,body:draftBodyWithOriginal(draft)},()=>workspace.put('drafts',{...draft,status:'saving_remote'}));
  } catch(error) {
    workspace.put('drafts',{...draft,status:error.code==='draft_save_unknown'?'save_unknown':draft.status,sendError:error.message,
      needsMailplugLogin:error.code==='mailplug_login_required'});
    emit();throw error;
  }
  const result=workspace.put('drafts',{...draft,remoteMessageId:null,...remote,status:'saved',sendError:null,needsMailplugLogin:false});
  emit();onSaved();return result;
}
