import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createStore,mailboxStore} from '../server/store.js';
import {recoverDraftTransfers} from '../server/draft-transfer.js';
import {recordSent} from '../server/waiting.js';

test('interrupted legacy delivery stays unknown and only an observed sent message closes its matching web draft',()=>{
  const store=createStore(mkdtempSync(join(tmpdir(),'mms-web-drafts-'))),ws=mailboxStore(store,'owner@example.test');
  try {
    ws.put('drafts',{id:'interrupted',status:'sending'});
    ws.put('drafts',{id:'draft',status:'saved',remoteMessageId:'<saved@example.test>'});
    ws.put('drafts',{id:'unrelated',status:'saved',remoteMessageId:'<other@example.test>'});
    recoverDraftTransfers(store.db);
    assert.equal(ws.get('drafts','interrupted').status,'send_unknown');
    assert.equal(ws.list('sent').length,0);
    const mail={messageId:'<saved@example.test>',imapId:'uid',sentAt:new Date().toISOString(),subject:'reply',body:'contents',recipients:['person@example.test']};
    ws.transaction(()=>recordSent(ws,mail));ws.transaction(()=>recordSent(ws,mail));
    assert.equal(ws.list('sent').length,1);assert.equal(ws.list('sent')[0].draftId,'draft');
    assert.equal(ws.get('drafts','draft'),null);assert.equal(ws.get('drafts','unrelated').status,'saved');
  } finally {store.db.close();}
});
