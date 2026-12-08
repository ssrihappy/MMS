import './mail-login.js';
import assert from 'node:assert/strict';
import {ImapFlow} from 'imapflow';

ImapFlow.prototype.connect = async function() { assert.equal(this.options.auth.user,'preview@example.test'); };
ImapFlow.prototype.close = function() {};
ImapFlow.prototype.list = async () => [{name:'Sent',path:'Sent',specialUse:'\\Sent'}];
ImapFlow.prototype.mailboxOpen = async (_path, options) => {
  assert.equal(options.readOnly,true);
  return {uidValidity:7n};
};
ImapFlow.prototype.search = async query => query.header?.['message-id'] === '<report@example.test>' ? [42] : [];
let reads = 0;
ImapFlow.prototype.fetchOne = async (id,fields,options) => {
  assert.equal(id,42);
  assert.ok(fields.source && options.uid);
  assert.equal(++reads,1,'the original should be cached after the first read');
  return {source:Buffer.from(process.env.MMS_PREVIEW_FIXTURE,'base64'),envelope:{messageId:'<report@example.test>'}};
};
