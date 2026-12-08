import React,{useState} from 'react';
import {MailBody, MailFiles} from './MailMedia.jsx';

export default function SentMail({id,api}) {
  const [mail,setMail]=useState(null),[error,setError]=useState(''),[pending,setPending]=useState(false);
  const path='/sent/'+encodeURIComponent(id);
  async function load() {
    setPending(true);
    setError('');
    try {setMail(await api(path));} catch (e) {setError(e.message);}
    finally {setPending(false);}
  }
  return <details onToggle={e=>{if(e.currentTarget.open && !mail && !pending) load();}} className="sent-original">
    <summary>발송 메일 보기</summary>
    {mail && <><b>{mail.subject}</b><small>{mail.recipients.join(', ')} · {new Date(mail.sentAt).toLocaleString('ko-KR')}</small>
      <MailBody html={mail.html} text={mail.body}/>
      {!!mail.attachments?.length && <section><h4>첨부파일 ({mail.attachments.length})</h4><MailFiles files={mail.attachments} path={path}/></section>}
    </>}
    {pending ? <p role="status">원본을 불러오는 중…</p> : (error || mail?.warning) &&
      <p role="status">{error || mail.warning} <button type="button" className="text-btn" onClick={load}>다시 시도</button></p>}
  </details>;
}
