import {withMailbox,importMailbox} from './pop3.js';
import {withImap,importImapInbox} from './provider-imap.js';
import {findSentFolder} from './imap-sent.js';
import {isStorageFull} from './storage.js';

const drivers={pop3:withMailbox,imap:withImap};
const denied=error=>error.code==='mail_login_required' || error.code==='EAUTH' || error.authenticationFailed===true;
function failure(error) {
  const authDenied=denied(error);
  const detail=authDenied?'인증 거절 · 앱 비밀번호와 웹메일의 프로토콜 사용 설정을 확인하세요.':'연결 실패 · 서버 연결과 사서함 사용 설정을 확인하세요.';
  return {ok:false,authDenied,detail,checkedAt:new Date().toISOString()};
}
const success=(detail='인증 성공')=>({ok:true,detail,checkedAt:new Date().toISOString()});

export async function checkMailAccess(provider,account,password,{receive,send},client=drivers) {
  const checks={};
  if (receive && provider==='mailplug') checks.pop3=()=>client.pop3(account,async()=>{}, {password});
  if (receive || send) checks.imap=()=>client.imap(provider,account,password,async imap=>{
    if (receive) await imap.mailboxOpen('INBOX',{readOnly:true});
    if (send) {
      let folder;
      try {folder=await findSentFolder(imap);await imap.mailboxOpen(folder.path,{readOnly:true});}
      catch {return '인증 성공 · 보낸메일함 열기 실패';}
    }
  });
  const entries=await Promise.all(Object.entries(checks).map(async ([protocol,check])=>{
    try {return [protocol,success(await check())];}
    catch (error) {return [protocol,failure(error)];}
  }));
  return Object.fromEntries(entries);
}

export function createMailAccess({account,provider,credential,workspace},client=drivers) {
  let protocols={...credential()?.protocols};
  async function use(protocol,operation) {
    const password=credential()?.password;
    if (!password) throw Object.assign(Error('설정에서 이 계정의 앱 비밀번호를 등록해 주세요.'),{code:'mail_login_required'});
    const current=protocols, last=current[protocol];
    if (last?.authDenied) throw Object.assign(Error(protocol.toUpperCase()+' '+last.detail),{code:'mail_login_required'});
    try {
      const result=await operation(password);
      current[protocol]=success();
      return result;
    } catch (error) {
      if (error.code==='draft_conflict' || error.code==='draft_save_unknown' ||
          error.code==='storage_low' || isStorageFull(error)) throw error;
      current[protocol]=failure(error);
      if (error.code==='sent_folder_missing') throw error;
      throw Object.assign(Error(protocol.toUpperCase()+' '+current[protocol].detail),{code:denied(error)?'mail_login_required':'mail_connection_failed'});
    }
  }
  const imap=operation=>use('imap',password=>client.imap(provider,account,password,operation));
  async function inbox(limit) {
    if (provider==='mailplug') {
      try {
        const result=await use('pop3',password=>client.pop3(account,box=>importMailbox(box,workspace,account,limit),{password}));
        return {...result,method:'POP3'};
      } catch (error) {
        if (error.code!=='mail_login_required' || !credential()?.password) throw error;
      }
    }
    return {...await imap(c=>importImapInbox(c,workspace,account,limit)),method:'IMAP'};
  }
  return {get protocols(){return protocols;},reset(checked){protocols={...checked};},inbox,imap};
}
