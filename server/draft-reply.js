const addressPattern=/^[^\s@,;<>:"\\\x00-\x1f\x7f]+@[^\s@,;<>:"\\\x00-\x1f\x7f]+\.[^\s@,;<>:"\\\x00-\x1f\x7f]+$/u;
const validAddress=value=>value.length<=254 && addressPattern.test(value);

function uniqueAddresses(addresses,used) {
  return addresses.filter(address=>{
    const key=address.toLowerCase();
    if (used.has(key)) return false;
    used.add(key);
    return true;
  });
}

export function draftRecipients(to,cc='') {
  const used=new Set();
  function parse(value,label) {
    if (typeof value!=='string' || /[\x00-\x1f\x7f]/.test(value)) throw Error(label+'의 메일 주소를 확인해 주세요.');
    const addresses=value.split(/[,;]/).map(address=>address.trim()).filter(Boolean);
    if (!addresses.every(validAddress)) throw Error(label+'의 메일 주소를 확인해 주세요.');
    return uniqueAddresses(addresses,used).join(', ');
  }
  return {to:parse(to,'받는 사람'),cc:parse(cc,'참조')};
}

export function replyDraftFields(thread,mailbox,sender) {
  const addresses=rows=>(rows || []).map(row=>(row?.address || '').trim()).filter(validAddress);
  const originalTo=addresses(thread.recipients?.to),originalCc=addresses(thread.recipients?.cc);
  const replyTo=addresses(thread.replyTo);
  const used=new Set([mailbox,sender].filter(Boolean).map(address=>address.toLowerCase()));
  const to=uniqueAddresses([...(replyTo.length?replyTo:addresses([{address:thread.email}])),...originalTo],used);
  const cc=uniqueAddresses(originalCc,used);
  const validId=value=>typeof value==='string' && /^<[^<>\s\x00-\x1f\x7f]+>$/.test(value);
  const messageId=validId(thread.messageId)?thread.messageId:undefined;
  const references=[...new Set([...(thread.references || thread.replyToIds || []),messageId].filter(validId))];
  const from=[thread.sender,thread.email && thread.sender!==thread.email?'<'+thread.email+'>':''].filter(Boolean).join(' ');
  const headers=['----- 원본 메일 -----','보낸 사람: '+from,thread.receivedAt && '받은 날짜: '+thread.receivedAt,
    originalTo.length && '받는 사람: '+originalTo.join(', '),originalCc.length && '참조: '+originalCc.join(', '),
    '제목: '+thread.subject].filter(Boolean);
  const quotedBody=(thread.body || '').replace(/\r\n?/g,'\n').split('\n').map(line=>'> '+line).join('\n');
  return {to:to.join(', '),cc:cc.join(', '),messageId,references,includeOriginal:true,
    originalQuote:headers.join('\n')+'\n\n'+quotedBody};
}
