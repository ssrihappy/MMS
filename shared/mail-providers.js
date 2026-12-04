export const mailProviders={
  mailplug:{name:'Mailplug',imap:'imap.mailplug.co.kr',web:'https://gw.mailplug.com/mail/inbox'},
  gmail:{name:'Gmail',imap:'imap.gmail.com',web:'https://mail.google.com/'},
  naver:{name:'네이버 메일',imap:'imap.naver.com',web:'https://mail.naver.com/'}
};

export const loginName=(provider,email)=>provider==='naver'?email.split('@')[0]:email;
