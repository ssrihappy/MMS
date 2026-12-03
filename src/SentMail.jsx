import React,{useState} from 'react';

export default function SentMail({id,api}) {
  const [mail,setMail]=useState(null),[error,setError]=useState('');
  async function load(event) {
    if (!event.currentTarget.open || mail) return;
    try {setMail(await api('/sent/'+encodeURIComponent(id)));setError('');}
    catch (e) {setError(e.message);}
  }
  return <details onToggle={load} className="sent-original"><summary>발송 메일 보기</summary>
    {mail?<><b>{mail.subject}</b><small>{mail.recipients.join(', ')} · {new Date(mail.sentAt).toLocaleString('ko-KR')}</small><p className="prewrap">{mail.body}</p></>
      :<p role="status">{error || '불러오는 중…'}</p>}
  </details>;
}
