import MailComposer from 'nodemailer/lib/mail-composer/index.js';
import {randomUUID} from 'node:crypto';

export function mailplugDraftHtml(body) {
  const text = body.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return '<p>' + text.replace(/\r\n?|\n/g, '<br>') + '</p>';
}

export async function mailplugDraftFile(email, draft) {
  const remoteMessageId = '<' + randomUUID() + '@' + email.split('@')[1] + '>';
  const bytes = await new MailComposer({
    messageId: remoteMessageId, from: email, to: draft.to, cc: draft.cc || undefined,
    subject: draft.subject, html: mailplugDraftHtml(draft.body),
    inReplyTo: draft.messageId, references: draft.references?.length ? draft.references : draft.messageId,
    disableFileAccess: true, disableUrlAccess: true,
  }).compile().build();
  const name = 'MMS-' + draft.subject.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 80) + '.eml';
  return {name, bytes, remoteMessageId};
}
