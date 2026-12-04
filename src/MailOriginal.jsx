import React, { useEffect, useState } from 'react';
import { Download, ExternalLink, Languages, Paperclip } from 'lucide-react';

function MailText({mail, api, path}) {
  const [result, setResult] = useState(null);
  const [showKorean, setShowKorean] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const translation = result && result.sourceBody === mail.body && result.sourceSubject === mail.subject ? result.translation : null;
  const visible = showKorean && translation;

  async function toggle() {
    if (translation) { setShowKorean(!showKorean); return; }
    setPending(true);
    setError('');
    try {
      const text = await api(path + '/translate', 'POST');
      setResult({sourceBody:mail.body, sourceSubject:mail.subject, translation:text});
      setShowKorean(true);
    } catch (err) {
      setError(err.message);
    } finally {
      setPending(false);
    }
  }

  return <div className="mail-text">
    <div className="mail-text-heading">
      <h3>{visible ? '한국어 번역' : '본문'}</h3>
      <button type="button" className="button" disabled={pending || (!mail.body && !mail.subject)} onClick={toggle}
        title="메일 작성 및 번역에 선택한 모델로 제목과 본문을 번역합니다">
        <Languages size={15}/>{pending ? '번역 중…' : visible ? '원문 보기' : translation ? '번역문 보기' : '한국어로 번역'}
      </button>
    </div>
    {error && <p role="alert">{error}</p>}
    {visible && <strong lang="ko">{translation.subject}</strong>}
    <p className="original" lang={visible ? 'ko' : undefined}>{(visible ? translation.body : mail.body) || '본문이 비어 있습니다.'}</p>
  </div>;
}

export default function MailOriginal({thread, api}) {
  const [restored, setRestored] = useState(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [opening, setOpening] = useState(false);
  const [openError, setOpenError] = useState('');
  const path = '/threads/' + encodeURIComponent(thread.id);
  const needsOriginal = !Array.isArray(thread.attachments);
  useEffect(() => {
    if (!needsOriginal) return;
    let current = true;
    setError('');
    api(path + '/original', 'POST')
      .then(mail => { if (current) setRestored(mail); })
      .catch(err => { if (current) setError(err.message); });
    return () => { current = false; };
  }, [api, path, needsOriginal, attempt]);

  const mail = needsOriginal && restored ? restored : thread;
  async function openWebmail(event) {
    if (thread.source !== 'pop3' || thread.sourceUrl || ['web','manual'].includes(thread.mailAccess) || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (opening) return;
    setOpening(true);
    setOpenError('');
    try { await api(path + '/open-webmail','POST'); }
    catch (err) { setOpenError(err.message); }
    finally { setOpening(false); }
  }
  const addresses = field => mail.recipients?.[field]?.map(person =>
    person.name ? person.name + ' <' + person.address + '>' : person.address).join(', ');
  return <section className="mail-original" aria-label="메일 원문">
    <dl>
      <dt>보낸 사람</dt><dd>{mail.sender} {mail.email && '<' + mail.email + '>'}</dd>
      {['to','cc'].map(field => addresses(field) && <React.Fragment key={field}>
        <dt>{field === 'to' ? '받는 사람' : '참조'}</dt><dd>{addresses(field)}</dd>
      </React.Fragment>)}
      <dt>받은 날짜</dt><dd>{mail.time || new Date(mail.receivedAt).toLocaleString('ko-KR')}</dd>
    </dl>
    <MailText mail={mail} api={api} path={path}/>
    <h3><Paperclip size={14}/> 첨부파일{mail.attachments && ' (' + mail.attachments.length + ')'}</h3>
    {mail.attachments ? <>
      {mail.attachments.length === 0 && <p>첨부파일이 없습니다.</p>}
      {mail.attachments.map((file, index) => <a key={index} className="file-download"
        href={'/api' + path + '/attachments/' + index} download>
        <span>{file.name}</span><small>{file.size.toLocaleString('ko-KR')} B</small><Download size={14}/>
      </a>)}
    </> : error ? <div role="alert">{error} <button className="text-btn" onClick={() => setAttempt(attempt + 1)}>다시 시도</button></div>
      : <p role="status">원본을 가져오는 중입니다.</p>}
    <a className="button" href={'/api' + path + '/open'} target="_blank" rel="noopener noreferrer" onClick={openWebmail}>
      <ExternalLink size={14}/>원본 메일로 이동
    </a>
    {opening && <p role="status">Mailplug에서 원본을 찾고 있습니다. 로그인 창이 열리면 이 메일의 계정으로 로그인해 주세요.</p>}
    {openError && <p role="alert">{openError}</p>}
    {(opening || openError) && <a href={'/api' + path + '/open?local=1'} target="_blank" rel="noopener noreferrer">저장된 원문 보기</a>}
  </section>;
}
