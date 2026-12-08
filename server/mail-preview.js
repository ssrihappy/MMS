import sanitizeHtml from 'sanitize-html';
import {parseOriginal} from './pop3.js';

const images = new Set(['image/jpeg','image/png','image/gif','image/webp','image/avif','image/bmp']);
const previewable = type => images.has(type) || type === 'application/pdf';
const normalizedCid = value => (value || '').trim().replace(/^<|>$/g, '');

const escapeText = text => text.replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[ch]);

export function mailPreview(mail, path) {
  const cids = new Map();
  const attachments = mail.attachments.map((file, index) => {
    const name = file.filename || '첨부파일-' + (index + 1);
    const type = file.contentType;
    if (file.contentId && images.has(type)) cids.set(normalizedCid(file.contentId), index);
    return {name, size:file.size, type, previewable:previewable(type), inBody:false};
  });
  let body = mail.html;
  if (!body && cids.size && /\[cid:/i.test(mail.text || '')) {
    body = '<pre>'+escapeText(mail.text).replace(/\[(cid:[^\]\s]+)\]/gi,'<img src="$1">')+'</pre>';
  }
  const html = body && sanitizeHtml(body, {
    allowedTags:['p','br','div','span','b','strong','i','em','u','s','blockquote','pre','code','h1','h2','h3','h4','h5','h6',
      'ol','ul','li','hr','table','thead','tbody','tfoot','tr','th','td','a','img'],
    allowedAttributes:{a:['href','rel','target'], img:['src','alt'], td:['colspan','rowspan'], th:['colspan','rowspan']},
    allowedSchemes:['https','http','mailto'], allowedSchemesByTag:{img:['data']}, allowProtocolRelative:false,
    transformTags:{
      a:(tag,{href}) => ({tagName:tag, attribs:/^(https?:\/\/|mailto:)/i.test(href || '') ? {href, target:'_blank', rel:'noopener noreferrer'} : {}}),
      img:(tag,{src,alt}) => {
        if (/^data:image\/(?:png|jpeg|gif|webp|avif|bmp);base64,[a-z0-9+/]+=*$/i.test(src || '')) {
          return {tagName:tag, attribs:{src,alt:alt || '본문 이미지'}};
        }
        let cid = /^cid:(.*)$/i.exec(src || '')?.[1];
        try { if (cid) cid = decodeURIComponent(cid); } catch {}
        const index = cids.get(normalizedCid(cid));
        if (index === undefined) return {tagName:'span', attribs:{}, text:alt || ''};
        attachments[index].inBody = true;
        return {tagName:tag, attribs:{src:path+'/attachments/'+index+'?preview=1', alt:alt || attachments[index].name}};
      }
    }
  });
  return {html:html || '', attachments};
}

export async function sendMailAttachment(req, res, source) {
  const index = req.params.index;
  if (!source || !/^\d+$/.test(index)) return res.sendStatus(404);
  const file = (await parseOriginal(source)).attachments[Number(index)];
  if (!file) return res.sendStatus(404);
  const name = (file.filename || '첨부파일-'+(Number(index)+1)).replace(/[\\/\x00-\x1f\x7f]/g,'_');
  res.set('Cache-Control','no-store').attachment(name);
  if (req.query.preview === '1') {
    if (!previewable(file.contentType)) return res.sendStatus(415);
    res.set('Content-Disposition',res.get('Content-Disposition').replace(/^attachment/, 'inline'));
    res.set('Content-Security-Policy',"default-src 'none'; sandbox").type(file.contentType);
  } else res.type('application/octet-stream');
  res.send(file.content);
}
