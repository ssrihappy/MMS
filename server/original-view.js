import sanitizeHtml from 'sanitize-html';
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
  const address = field => (thread.recipients?.[field] || []).map(p => p.name ? p.name + ' <' + p.address + '>' : p.address).join(', ');
  const fields = [['보낸 사람',mail?.from?.text || [thread.sender,thread.email].filter(Boolean).join(' · ')],
    ['받는 사람',mail?.to?.text || address('to')], ['참조',mail?.cc?.text || address('cc')],
    ['받은 날짜',thread.time || new Date(thread.receivedAt).toLocaleString('ko-KR')]];
  const body = mail?.html ? sanitizeHtml(mail.html, {
    allowedTags: ['p','br','div','span','b','strong','i','em','u','s','blockquote','pre','code',
      'h1','h2','h3','h4','h5','h6','ol','ul','li','hr','table','thead','tbody','tfoot','tr','th','td','a'],
    allowedAttributes: {a:['href'], td:['colspan','rowspan'], th:['colspan','rowspan']},
    allowedSchemes:['https','http','mailto'], allowProtocolRelative:false,
    transformTags:{a:(tag, attrs) => ({tagName:tag, attribs: /^(https?:\/\/|mailto:)/i.test(attrs.href || '') ? {href:attrs.href} : {}})}
  }) : '<pre>' + escape(mail?.text || thread.body || '본문이 비어 있습니다.') + '</pre>';
  const path = '/api/threads/' + encodeURIComponent(thread.id);
  const files = (thread.attachments || []).map((file,i) =>
    '<li><a href="'+path+'/attachments/'+i+'" download>'+escape(file.name)+'</a> · '+Number(file.size).toLocaleString('ko-KR')+' B</li>');
  return `<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>${escape(title)} · 메일 원문</title>
    <style>*{box-sizing:border-box}html{background:#f3f6fa;color:#172b46;font:15px/1.7 system-ui,sans-serif}main{max-width:54rem;margin:3vh auto;padding:clamp(1rem,4vw,3rem);background:white;border-radius:10px;overflow-wrap:anywhere}h1{font-size:1.5rem}h2{font-size:1rem}dl{display:grid;grid-template-columns:max-content 1fr;gap:.3rem 1rem}dt,small{color:#586981}dd{margin:0}article{overflow-x:auto;border-block:1px solid #e2e8ef;padding-block:1rem}pre{white-space:pre-wrap;font:inherit}td,th{border:1px solid #dde3ea;padding:.25rem}table{border-collapse:collapse}a{color:#265dc4}</style>
    <main><small>메일 원문</small><h1>${escape(title)}</h1>
    <dl>${fields.filter(([,v])=>v).map(([k,v])=>'<dt>'+k+'</dt><dd>'+escape(v)+'</dd>').join('')}</dl>
    <article>${body}</article>${files.length?'<section><h2>첨부파일</h2><ul>'+files.join('')+'</ul></section>':''}
    ${warning?'<p>'+escape(warning)+'</p>':''}
    <p><a href="${escape(provider==='mailplug'?mailplugSearchUrl(inbox,thread.subject):inbox)}">${provider==='mailplug'?'Mailplug에서 제목으로 검색':'웹메일 열기'}</a></p></main></html>`;
}
