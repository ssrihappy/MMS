import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {composeMailplugDraft,findWebDraft} from '../server/mailplug-compose.js';
import {findMailplugDraft} from '../server/provider-imap.js';
import {transferDraft} from '../server/draft-transfer.js';

test('Mailplug native compose saves reviewed recipients and escaped body and confirms the resulting item',async()=>{
  const origin='https://fixture.mailplug.com',account='owner@example.test',posted=[];
  const draft={to:'one@example.test, two@example.test',cc:'three@example.test',subject:'검증 제목',body:'첫 줄 <내용>\n둘째 줄'};
  const browser=await chromium.launch({channel:'chrome',headless:true,args:['--host-resolver-rules=MAP * ~NOTFOUND']});
  try {
    const context=await browser.newContext();
    await context.route('**/*',async route=>{
      const path=new URL(route.request().url()).pathname;
      if(path==='/api/v2/mail/me/profile')return route.fulfill({json:{emailAddress:account}});
      if(path==='/api/v2/mail/sendMail') {
        posted.push(route.request().postDataJSON());
        return route.fulfill({json:{messageId:24}});
      }
      if(path==='/api/v2/mail/mailboxes/4/messages')return route.fulfill({json:{value:[{messageId:24,subject:draft.subject,internetMessageId:'<24@example.test>'}]}});
      if(path==='/mail/draft')return route.fulfill({contentType:'text/html',body:"<script>fetch('/api/v2/mail/mailboxes/4/messages')</script>"});
      if(path!=='/mail/write')return route.abort();
      await route.fulfill({contentType:'text/html; charset=utf-8',body:`<label for="input-toRecipients">받는 사람</label><button onclick="document.querySelector('#ccRecipients-input').hidden=false">참조</button>
        <div><div><input id="toRecipients-input"></div></div><div><div><input hidden id="ccRecipients-input"></div></div>
        <input id="input-subject"><div contenteditable="true"></div><button id="save">임시 저장</button>
        <script>fetch('/api/v2/mail/me/profile');const recipients={to:[],cc:[]};
        for(const key of ['to','cc'])document.getElementById(key+'Recipients-input').onkeydown=e=>{
          if(e.key==='Enter'){recipients[key].push({emailAddress:e.target.value});e.target.value=''}
        };
        document.getElementById('save').onclick=()=>fetch('/api/v2/mail/sendMail',{method:'POST',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({transferMode:'save',sender:{emailAddress:'owner@example.test'},subject:document.getElementById('input-subject').value,
          body:document.querySelector('[contenteditable]').innerHTML,toRecipients:recipients.to,ccRecipients:recipients.cc})});
        </script>`});
    });
    let writes=0;
    const result=await composeMailplugDraft(context,origin,account,draft,()=>writes++);
    assert.equal(writes,1);assert.equal(posted.length,1);
    assert.match(posted[0].body,/첫 줄 &lt;내용&gt;<br>둘째 줄/);
    assert.deepEqual(posted[0].ccRecipients,[{emailAddress:draft.cc}]);
    assert.equal((await findWebDraft(context,origin,draft,result)).remoteMessageId,'<24@example.test>');
    assert.equal(await findWebDraft(context,origin,draft,{remoteId:999}),undefined);
    await assert.rejects(composeMailplugDraft(context,origin,'other@example.test',draft,()=>assert.fail()),/같은 계정/);
    assert.equal(posted.length,1);
  } finally {await browser.close();}
});

test('a saved legacy Mailplug card can create one verified replacement even if the request is repeated',async()=>{
  let row={id:'1',status:'saved',remoteUrl:'https://gw.mailplug.com/mail/draft',remoteMessageId:'<old@example.test>',body:'본문'};
  const mailbox={account:'owner@example.test',provider:'mailplug',workspace:{get:()=>row,put:(_,next)=>(row=next)}};
  const input={from:mailbox.account,recoverMailplug:true};let writes=0;
  await assert.rejects(transferDraft(mailbox,'1',input,async()=>{throw Error('login')},()=>{}),/login/);
  assert.equal(row.status,'saved');
  const save=async(draft,start)=>{start();writes++;return {remoteId:24};};
  await transferDraft(mailbox,'1',input,save,()=>{});
  await transferDraft(mailbox,'1',input,save,()=>{});
  assert.equal(writes,1);assert.equal(row.remoteId,24);assert.equal(row.remoteMessageId,null);
});

test('IMAP confirms the specific receipt before accepting a draft import',async()=>{
  const client={list:async()=>[{specialUse:'\\Drafts',path:'Drafts'}],mailboxOpen:async()=>{},
    search:async()=>[24],fetchOne:async()=>({envelope:{messageId:'<24@example.test>',subject:'테스트'}})};
  const draft={subject:'테스트'},receipt={remoteMessageId:'<24@example.test>'};
  assert.equal((await findMailplugDraft(client,draft,receipt)).remoteId,24);
  assert.equal(await findMailplugDraft(client,draft,{remoteMessageId:'<old@example.test>'}),null);
  assert.equal(await findMailplugDraft(client,{subject:'다른 제목'},{remoteId:24}),null);
});

test('Mailplug verifies the Message-ID from FETCH when its header search returns no results',async()=>{
  const matches=new Map([[24,'<unrelated@example.test>'],[25,'<draft@example.test>']]);
  const client={list:async()=>[{specialUse:'\\Drafts',path:'Drafts'}],mailboxOpen:async()=>{},
    search:async query=>query.header.subject?[...matches.keys()]:[],
    fetchOne:async uid=>({envelope:{subject:'공통 제목',messageId:matches.get(uid)}})};
  const receipt={remoteMessageId:'<draft@example.test>'},draft={subject:'공통 제목'};
  assert.equal((await findMailplugDraft(client,draft,receipt)).remoteId,25);
  matches.set(26,receipt.remoteMessageId);
  assert.equal(await findMailplugDraft(client,draft,receipt),null);
});
