import assert from 'node:assert/strict';
import {ImapFlow} from 'imapflow';
import nodemailer from 'nodemailer';

// The fixture refuses real connections and checks the provider chosen by the application.
const users={'imap.gmail.com':'inbox@example.test','imap.naver.com':'mms.fixture+send'};
ImapFlow.prototype.connect=async function(){
  assert.equal(this.options.auth.user,users[this.host]);
  assert.equal(this.options.auth.pass,'fixture');
  assert.equal(this.options.secure,true);
};
ImapFlow.prototype.close=function(){};
ImapFlow.prototype.list=async()=>[{specialUse:'\\Sent',path:'Sent'},{specialUse:'\\Drafts',path:'Drafts'}];
ImapFlow.prototype.mailboxOpen=async function(path,options){
  assert.equal(options.readOnly,true);this.fixtureFolder=path;return {uidValidity:1n};
};
ImapFlow.prototype.search=async function(){return this.fixtureFolder==='INBOX'?[1]:[];};
ImapFlow.prototype.fetchOne=async function(uid,fields){
  assert.equal(uid,1);
  const headers=Buffer.from(['From: Person <person@example.test>','Date: '+new Date().toUTCString(),
    'Subject: '+this.host,'Message-ID: <one@'+this.host+'>','',''].join('\r\n'));
  return fields.source?{source:Buffer.concat([headers,Buffer.from('hello')])}:{headers};
};
ImapFlow.prototype.append=async function(path,content,flags){
  assert.equal(this.host,'imap.naver.com');assert.equal(path,'Drafts');assert.deepEqual(flags,['\\Draft']);
  assert.ok(content.toString().includes('From: mms.fixture+send@naver.com'));return {uid:1};
};
nodemailer.createTransport=()=>assert.fail('Unexpected SMTP transport');
