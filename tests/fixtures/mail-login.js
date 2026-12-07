import tls from 'node:tls';
import { Duplex } from 'node:stream';
import {ImapFlow} from 'imapflow';
import nodemailer from 'nodemailer';

const verify=({user,pass})=>{
  if (pass!=='fixture-'+user) throw Object.assign(Error('fixture authentication rejected'),{code:'EAUTH',authenticationFailed:true});
};
ImapFlow.prototype.connect=async function(){verify(this.options.auth);};
ImapFlow.prototype.close=function(){};
ImapFlow.prototype.list=async()=>[{name:'Sent',path:'Sent',specialUse:'\\Sent'}];
ImapFlow.prototype.mailboxOpen=async()=>({uidValidity:1n});
ImapFlow.prototype.search=async()=>[];
nodemailer.createTransport=()=>{throw Error('Unexpected SMTP transport');};


// Only the test server imports this module. Reject network access outside the fixture.
tls.connect = ({host}) => {
  if(host!=='pop3.mailplug.co.kr')throw Error('Unexpected test connection');
  let account;
  const socket=new Duplex({
    read(){},
    write(chunk,encoding,done){
      const line=chunk.toString().trimEnd();
      let reply='+OK';
      if(line.startsWith('USER '))account=line.slice(5);
      else if(line.startsWith('PASS ')){
        if(line!=='PASS fixture-'+account)reply='-ERR invalid password';
      } else if(line==='UIDL')reply=account==='repository@example.test'?'+OK\r\n1 existing\r\n2 new\r\n.':'+OK\r\n.';
      else if(account==='repository@example.test' && /^RETR [12]$/.test(line)){
        reply=['+OK','Date: '+new Date().toUTCString(), 'Subject: '+(line==='RETR 1'?'Legacy mail':'New mail'),
          'From: Sender <sender@example.test>', 'To: '+account, 'Cc: team@example.test',
          'Content-Type: multipart/mixed; boundary=parts', '', '--parts',
          'Content-Type: text/plain; charset=utf-8', '', '첨부한 일정표입니다.', '--parts',
          'Content-Type: application/octet-stream', "Content-Disposition: attachment; filename*=UTF-8''%EC%9D%BC%EC%A0%95.bin",
          'Content-Transfer-Encoding: base64', '', 'AP8B', '--parts--', '.'].join('\r\n');
      }
      else if(line!=='QUIT')reply='-ERR unknown command';
      this.push(reply+'\r\n');
      done();
    }
  });
  socket.setTimeout=()=>socket;
  socket.push('+OK fixture\r\n');
  return socket;
};
