import {mailProviders} from './mail-providers.js';

export function webmailLinks(provider,account,inbox,draft={}) {
  if(provider==='gmail') {
    const root='https://mail.google.com/mail/?authuser='+encodeURIComponent(account);
    return {inbox:root+'#inbox',sent:root+'#sent',compose:root+'&view=cm&fs=1',reply:draft.messageId?
      root+'#search/'+encodeURIComponent('rfc822msgid:'+draft.messageId.replace(/^<|>$/g,'')):root+'#inbox'};
  }
  if(provider==='naver') return {inbox:'https://mail.naver.com/v2/folders/0/all',sent:'https://mail.naver.com/v2/folders/2',
    compose:'https://mail.naver.com/v2/new',reply:'https://mail.naver.com/v2/folders/0/all'};
  const base=new URL(inbox || mailProviders.mailplug.web);
  if(base.protocol!=='https:' || base.username || base.password || !/(^|\.)mailplug\.(com|co\.kr)$/.test(base.hostname))throw Error('웹메일 주소를 확인해 주세요.');
  const root=base.origin+'/mail/';
  let reply=root+'inbox';
  if(draft.sourceUrl) {
    try {
      const u=new URL(draft.sourceUrl);
      if(u.origin===base.origin && /^\/mail\/(?:inbox\/messages\/\d+|read\/\d+)\/?$/.test(u.pathname))reply=u.origin+u.pathname;
    } catch {}
  }
  return {inbox:root+'inbox',sent:root+'sent',compose:root+'write',reply};
}
