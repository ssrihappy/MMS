import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import MarkdownIt from 'markdown-it';
import manifest from '../package.json' with {type:'json'};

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
html{scroll-padding:1em}nav{align-items:center}nav strong{margin-right:auto;color:#244988}
h1,h2,h3{line-height:1.4}h2{color:#194581}table{width:100%}th{background:#edf3fc}
@media print{
  *{-webkit-print-color-adjust:exact;print-color-adjust:exact}
  body{font:10pt/1.65 'Malgun Gothic',sans-serif;max-width:none;padding:0}
  article+article{margin-top:0}h1{font-size:22pt;margin:0 0 12pt}
  h2{font-size:15pt;margin:19pt 0 8pt}h3{font-size:12pt;margin:14pt 0 6pt}
  h1,h2,h3{break-after:avoid}p,li{orphans:3;widows:3}p{margin:6pt 0}
  pre,code{font-size:9pt;line-height:1.48;word-break:normal;overflow-wrap:anywhere}pre{padding:9pt;overflow:visible}
  pre,tr,li,p:has(img){break-inside:avoid}td,th{font-size:9.5pt;overflow-wrap:anywhere}
  img{max-height:165mm;object-fit:contain;margin:8pt auto}
  img[alt*="일정 추가"]{max-height:118mm}
  #서버-저장-공간-확인하기,#표시-이름과-저장-데이터-관리{break-before:page;margin-top:0}
}
</style><nav aria-label="문서"><strong>MMS ${manifest.version}</strong><a href="#install">설치</a><a href="#usage">사용법</a><a href="#서버-저장-공간과-메일-최적화">저장 공간 관리</a></nav><main>${pages.join('\n')}</main></html>`);

if (process.argv.includes('--pdf')) {
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({channel:'chrome',headless:true});
  try {
    const page = await browser.newPage();
    await page.goto(new URL('../artifacts/MMS-Guide-ko.html', import.meta.url).href);
    const missing = await page.evaluate(() => [...document.links].filter(a =>
      a.hash && a.origin===location.origin && !document.getElementById(decodeURIComponent(a.hash.slice(1)))).map(a=>a.text));
    if (missing.length) throw Error('Broken guide links: ' + missing.join(', '));
    await page.pdf({
      path:join(out,'MMS-Guide-ko.pdf'),format:'A4',printBackground:true,displayHeaderFooter:true,
      margin:{top:'16mm',right:'16mm',bottom:'17mm',left:'16mm'},outline:true,tagged:true,
      headerTemplate:'<div></div>',
      footerTemplate:`<div style="width:100%;margin:0 16mm;display:flex;justify-content:space-between;font:9px Arial;color:#4a6384;border-top:1px solid #d5deeb;padding-top:5px">
        <span>MMS &nbsp; ${manifest.version}</span><span><span class="pageNumber"></span> / <span class="totalPages"></span></span></div>`
    });
  } finally { await browser.close(); }
}

