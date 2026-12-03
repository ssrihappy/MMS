export const mailProviders={
  mailplug:{name:'Mailplug',imap:'imap.mailplug.co.kr',smtp:'smtp.mailplug.co.kr',port:465,web:'https://gw.mailplug.com/mail/inbox'},
  gmail:{name:'Gmail',imap:'imap.gmail.com',smtp:'smtp.gmail.com',port:465,web:'https://mail.google.com/'},
  naver:{name:'네이버 메일',imap:'imap.naver.com',smtp:'smtp.naver.com',port:587,web:'https://mail.naver.com/'}
};

export const loginName=(provider,email)=>provider==='naver'?email.split('@')[0]:email;
