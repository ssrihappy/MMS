import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import tls from 'node:tls';
import {Duplex,Readable} from 'node:stream';
import {ImapFlow} from 'imapflow';
import nodemailer from 'nodemailer';
nodemailer.createTransport=()=>assert.fail('MMS must never open an SMTP transport');
import {simpleParser} from 'mailparser';

const path=process.env.MMS_TEST_MAILBOX;
const read=()=>JSON.parse(readFileSync(path,'utf8'));
const save=data=>writeFileSync(path,JSON.stringify(data));
function allowed(protocol,user,pass) {
  const db=read();
  return user===db.account && pass===db.password && !db.denied.includes(protocol);
}
function message(n,sent=false) {
  const {account,date}=read(),peer='person@example.test';
  const from=sent?account:peer,to=sent?peer:account;
  const subject=(sent?'Sent ':'Received ')+n;
  const messageId='<'+(sent?'sent':'received')+n+'@example.test>';
  const source=Buffer.from(['From: '+from,'To: '+to+(sent?'':', peer@example.test'),'Date: '+new Date(date).toUTCString(),'Subject: '+subject,
    ...(!sent?['Reply-To: contact@example.test','Cc: reviewer@example.test, '+account,
      'Bcc: private@example.test','References: <root@example.test> <previous@example.test>']:[]),
    'Message-ID: '+messageId,'Content-Type: text/plain; charset=utf-8','','fixture body '+n].join('\r\n'));
  return {source,messageId,subject,to,from};
}
// The production POP3 parser receives regular protocol lines. No socket can reach a provider.
tls.connect=options=>{
  assert.equal(options.host,'pop3.mailplug.co.kr');assert.equal(options.port,995);assert.ok(options.rejectUnauthorized);
  let user;
  const socket=new Duplex({read(){},write(data,_encoding,done){
    const line=data.toString().trimEnd(),[method,arg]=line.split(' ');
    let reply='+OK';
    if (method==='USER') user=arg;
    else if (method==='PASS') {if (!allowed('pop3',user,arg)) reply='-ERR denied';}
    else if (method==='UIDL') reply+=read().inbox.map(n=>'\r\n'+n+' fixture-'+n).join('')+'\r\n.';
    else if (method==='TOP' || method==='RETR') reply+='\r\n'+message(Number(arg)).source.toString()+'\r\n.';
    else assert.equal(method,'QUIT');
    this.push(reply+'\r\n');done();
  }});
  socket.setTimeout=()=>socket;socket.push('+OK fixture\r\n');return socket;
};
ImapFlow.prototype.connect=async function(){
  assert.equal(this.host,'imap.mailplug.co.kr');assert.equal(this.options.secure,true);
  assert.equal(this.options.auth.loginMethod,undefined);
  if (!allowed('imap',this.options.auth.user,this.options.auth.pass))
    throw Object.assign(Error('fixture denied'),{authenticationFailed:true});
};
ImapFlow.prototype.close=function(){};
ImapFlow.prototype.list=async()=>[{path:'INBOX',name:'INBOX'},{path:'Sent',name:'보낸메일함',specialUse:'\\Sent'},
  {path:'Drafts',name:'임시보관함',specialUse:'\\Drafts'}];
ImapFlow.prototype.mailboxOpen=async function(path,opts){assert.ok(opts.readOnly);this.fixtureFolder=path;return {uidValidity:1n};};
ImapFlow.prototype.search=async function(query){
  const db=read();
  if (this.fixtureFolder==='INBOX') return db.inbox;
  return db.sent;
};
ImapFlow.prototype.fetchOne=async function(uid,fields){
  const {source}=message(uid);return fields.headers?{headers:source}:{source};
};
ImapFlow.prototype.fetchAll=async function(uids){
  const db=read();
  return uids.map(uid=>{
    const m=message(uid,true);
    return {uid,envelope:{from:[{address:m.from}],to:[{address:m.to}],date:new Date(db.date),messageId:m.messageId,subject:m.subject},
      bodyStructure:{type:'text/plain',part:'1'}};
  });
};
ImapFlow.prototype.download=async function(uid){return {content:Readable.from(['fixture body '+uid])};};
ImapFlow.prototype.append=async function(folder,bytes,flags){
  const mail=await simpleParser(bytes),db=read();assert.equal(folder,'Drafts');assert.deepEqual(flags,['\\Draft']);
  db.drafts.push({subject:mail.subject,messageId:mail.messageId,reply:mail.inReplyTo,to:mail.to?.value.map(v=>v.address),cc:mail.cc?.value.map(v=>v.address),bcc:mail.bcc?.text,references:mail.references,body:mail.text,html:mail.html,contentType:mail.headers.get('content-type').value});
  save(db);return {uid:db.drafts.length};
};
