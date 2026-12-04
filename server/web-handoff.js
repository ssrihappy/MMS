import {parseOriginal} from './pop3.js';
import {recordSent,archiveSentDraft} from './waiting.js';

const conflict=m=>Object.assign(Error(m),{status:409});
export function beginWebHandoff({workspace,account},id,review) {
  const d=workspace.get('drafts',id);
  if(!d || review?.from!==account || ['to','subject','body'].some(k=>d[k]!==review[k]))throw conflict('초안과 발신 계정을 다시 확인하세요.');
  if(d.status==='web_pending')return d;
  if(!['local','saved'].includes(d.status))throw conflict('이미 발송 중이거나 결과 확인이 필요한 초안입니다.');
  if(!/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(d.to) || !d.subject?.trim() || /[\r\n\0]/.test(d.subject) || !d.body?.trim())throw Error('수신자와 초안 내용을 확인하세요.');
  return workspace.put('drafts',{...d,status:'web_pending',previousStatus:d.status,handoffAt:new Date().toISOString(),sendError:null});
}
export function cancelWebHandoff({workspace},id) {
  const d=workspace.get('drafts',id);
  if(d?.status!=='web_pending')throw conflict('웹메일에서 처리 중인 초안을 찾을 수 없습니다.');
  return workspace.put('drafts',{...d,status:d.previousStatus || 'local',handoffAt:null,previousStatus:null});
}
export async function importSentFile({workspace,account},source,draftId) {
  if(!Buffer.isBuffer(source) || !source.length)throw Error('웹메일 보낸메일함에서 내려받은 .eml 원본을 선택하세요.');
  const mail=await parseOriginal(source);
  if(mail.from?.value?.length!==1 || mail.from.value[0].address?.toLowerCase()!==account || !mail.messageId || !mail.date || !Number.isFinite(+mail.date))
    throw Error('이 발신 계정에 해당하는 보낸메일 원본을 확인해 주세요.');
  const addresses=[mail.to,mail.cc,mail.bcc].flat().filter(Boolean).flatMap(v=>v.value.map(p=>p.address?.toLowerCase()).filter(Boolean));
  if(!addresses.length)throw Error('보낸메일 원본에 수신자가 없습니다.');
  const subject=mail.subject || '',body=(mail.text || '').slice(0,50000),sentAt=mail.date.toISOString();
  const normalize=s=>s.replace(/\s+/g,' ').trim();
  workspace.transaction(()=>{
    const draft=draftId && workspace.get('drafts',draftId);
    if(draftId) {
      const prior=workspace.list('sent').find(m=>m.messageId===mail.messageId);
      if(prior?.draftId===draftId)return {ok:true};
      if(prior?.draftId || !['web_pending','send_unknown'].includes(draft?.status) || addresses.length!==1 || addresses[0]!==draft.to.toLowerCase() ||
          subject!==draft.subject || !normalize(body).includes(normalize(draft.body)) ||
          draft.handoffAt && +mail.date<Date.parse(draft.handoffAt)-120000 ||
          draft.messageId && ![mail.inReplyTo,...[mail.references || []].flat()].includes(draft.messageId))
        throw conflict('이 초안과 발송 원본의 수신자, 제목, 본문 또는 회신 정보가 다릅니다.');
      archiveSentDraft(workspace,{...draft,sentAt,sentMessageId:mail.messageId});
    }
    recordSent(workspace,{subject,body,recipients:addresses,sentAt,messageId:mail.messageId,replyToIds:[mail.inReplyTo,...[mail.references || []].flat()].filter(Boolean)});
  });
  return {ok:true};
}
