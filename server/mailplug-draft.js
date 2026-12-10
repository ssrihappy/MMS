// Mailplug opens saved drafts in its HTML editor.
export function mailplugDraftHtml(body) {
  const text = body.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return '<p>' + text.replace(/\r\n?|\n/g, '<br>') + '</p>';
}
