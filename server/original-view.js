import {mailPreview} from './mail-preview.js';
import { parseOriginal } from './pop3.js';

const escape = value => String(value ?? '').replace(/[&<>"']/g, char =>
  ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'})[char]);

export function webmailMessageUrl(value, configuredInbox) {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.origin === new URL(configuredInbox).origin && url.protocol === 'https:' &&
        !url.username && !url.password && /^\/mail\/(?:[^/]+\/messages\/\d+|read\/\d+)\/?$/.test(url.pathname)) return url.href;
  } catch {}
  return null;
}

export function gmailMessageUrl(account,messageId) {
  return 'https://mail.google.com/mail/?authuser='+encodeURIComponent(account)+'#search/'+
    encodeURIComponent('rfc822msgid:'+messageId.replace(/^<|>$/g,''));
}

export function mailplugSearchUrl(inbox,subject) {
  const search=new URL('/mail/allmail',inbox);
  search.searchParams.set('search',subject);
  search.searchParams.set('searchTarget','all');
  return search.href;
}

export async function originalView(thread, source, warning, inbox,provider='mailplug') {
  const mail = source ? await parseOriginal(source) : null;
  const title = mail?.subject || thread.subject;
  const sent = !!thread.sentAt;
  const path = '/api/'+(sent ? 'sent/' : 'threads/')+encodeURIComponent(thread.id);
  const preview = mail && mailPreview(mail,path);
  const address = field => (thread.recipients?.[field] || []).map(p => p.name ? p.name + ' <' + p.address + '>' : p.address).join(', ');
  const fields = [['보낸 사람',mail?.from?.text || [thread.sender,thread.email].filter(Boolean).join(' · ')],
    ['받는 사람',mail?.to?.text || (sent ? thread.recipients?.join(', ') : address('to'))], ['참조',mail?.cc?.text || address('cc')],
    [sent ? '보낸 날짜' : '받은 날짜',thread.time || new Date(thread.sentAt || thread.receivedAt).toLocaleString('ko-KR')]];
  const body = preview?.html || '<pre>' + escape(mail?.text || thread.body || '본문이 비어 있습니다.') + '</pre>';
  const files = (preview?.attachments || thread.attachments || []).map((file,i) => {
    const url = path+'/attachments/'+i;
    const link = file.previewable ? ' · <a href="'+url+'?preview=1" target="_blank" rel="noreferrer">미리보기</a>' : '';
    return '<li><a href="'+url+'" download>'+escape(file.name)+'</a> · '+Number(file.size).toLocaleString('ko-KR')+' B'+link+'</li>';
  });
  return `<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>${escape(title)} · 메일 원문</title>
    <style>*{box-sizing:border-box}html{background:#f3f6fa;color:#172b46;font:15px/1.7 system-ui,sans-serif}main{max-width:54rem;margin:3vh auto;padding:clamp(1rem,4vw,3rem);background:white;border-radius:10px;overflow-wrap:anywhere}h1{font-size:1.5rem}h2{font-size:1rem}dl{display:grid;grid-template-columns:max-content 1fr;gap:.3rem 1rem}dt,small{color:#586981}dd{margin:0}article{overflow-x:auto;border-block:1px solid #e2e8ef;padding-block:1rem}img{max-width:100%;height:auto}pre{white-space:pre-wrap;font:inherit}td,th{border:1px solid #dde3ea;padding:.25rem}table{border-collapse:collapse}a{color:#265dc4}</style>
    <main><small>메일 원문</small><h1>${escape(title)}</h1>
    <dl>${fields.filter(([,v])=>v).map(([k,v])=>'<dt>'+k+'</dt><dd>'+escape(v)+'</dd>').join('')}</dl>
    <article>${body}</article>${files.length?'<section><h2>첨부파일</h2><ul>'+files.join('')+'</ul></section>':''}
    ${warning?'<p>'+escape(warning)+'</p>':''}
    <p><a href="${escape(provider==='mailplug'?mailplugSearchUrl(inbox,thread.subject):inbox)}">${provider==='mailplug'?'Mailplug에서 제목으로 검색':'웹메일 열기'}</a></p></main></html>`;
}
