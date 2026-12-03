import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import MarkdownIt from 'markdown-it';

const root = fileURLToPath(new URL('../', import.meta.url));
const docs = join(root,'docs');
const md = new MarkdownIt();
md.renderer.rules.heading_open = (tokens,index,options,env,renderer) => {
  const title = tokens[index+1].content.toLowerCase().replace(/[^\p{L}\p{N} -]/gu,'').replace(/ +/g,'-');
  tokens[index].attrSet('id',title);
  return renderer.renderToken(tokens,index,options);
};
md.renderer.rules.image = (tokens,index) => {
  const token = tokens[index];
  const source = token.attrGet('src');
  if (!/^images\/[a-z-]+\.png$/.test(source)) throw Error('Unexpected image: '+source);
  const bytes = readFileSync(join(docs,source));
  return '<img alt="'+md.utils.escapeHtml(token.content)+'" src="data:image/png;base64,'+bytes.toString('base64')+'">';
};
const pages = ['INSTALL','USAGE'].map(id => {
  const body = md.render(readFileSync(join(docs,id+'.md'),'utf8'))
    .replace(/href="(?:INSTALL|USAGE)\.md#/g,'href="#')
    .replaceAll('href="INSTALL.md"','href="#install"').replaceAll('href="USAGE.md"','href="#usage"');
  return '<article id="'+id.toLowerCase()+'">'+body+'</article>';
});
const out = join(root,'artifacts');
mkdirSync(out,{recursive:true});
writeFileSync(join(out,'MMS-Guide-ko.html'), `<!doctype html>
<html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>MMS 설치 및 사용 안내</title>
<style>
*{box-sizing:border-box}body{margin:0 auto;max-width:900px;padding:24px;color:#152842;font:16px/1.75 system-ui,sans-serif;word-break:keep-all}nav{display:flex;flex-wrap:wrap;gap:20px;border-bottom:1px solid #ccd6de;padding:12px 0}h1{font-size:2.2em}h2{margin-top:2em}a{color:#154bb1}img{display:block;max-width:100%;height:auto;margin:1em 0;border:1px solid #d3deea;border-radius:6px}pre,code{background:#f1f4f7;font-family:ui-monospace,monospace;overflow-wrap:anywhere}pre{padding:12px;overflow:auto}td,th{padding:.5em .7em;border:1px solid #ccd6de;text-align:left;vertical-align:top}table{border-collapse:collapse}article+article{margin-top:4em}@media print{nav{display:none}article+article{break-before:page}h2{break-after:avoid}img{break-inside:avoid}pre{white-space:pre-wrap}}
</style><nav aria-label="문서"><a href="#install">설치</a><a href="#usage">사용법</a></nav><main>${pages.join('\n')}</main></html>`);

