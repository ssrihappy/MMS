import {mailplugDraftHtml} from './mailplug-draft.js';

const writePath='/api/v2/mail/sendMail';
const profilePath='/api/v2/mail/me/profile';
const providerRequest=(url,path)=>{
  const u=new URL(url);
  return u.protocol==='https:' && /(^|\.)mailplug\.(com|co\.kr)$/.test(u.hostname) &&
    (typeof path==='string'?u.pathname===path:path.test(u.pathname));
};
const addresses=value=>(value||'').split(',').map(s=>s.trim().toLowerCase()).filter(Boolean);
const sameRecipients=(rows,expected)=>Array.isArray(rows||[]) &&
  JSON.stringify((rows||[]).map(r=>r.emailAddress?.toLowerCase()).sort())===JSON.stringify([...expected].sort());
const uncertain=()=>Object.assign(Error('저장 결과를 확인하지 못했습니다. Mailplug 임시 보관함을 확인해 주세요.'),{code:'draft_save_unknown'});

export async function findWebDraft(context,origin,draft,receipt) {
  const tab=await context.newPage();
  try {
    const [list]=await Promise.all([
      tab.waitForResponse(r=>r.ok() && providerRequest(r.url(),/^\/api\/v2\/mail\/mailboxes\/\d+\/messages$/),{timeout:15000}),
      tab.goto(origin+'/mail/draft',{waitUntil:'domcontentloaded'})
    ]);
    const found=(await list.json()).value?.find(m=>m.subject===draft.subject &&
      (receipt.remoteId ? m.messageId===receipt.remoteId : m.internetMessageId===receipt.remoteMessageId));
    if (found) return {...receipt,remoteId:found.messageId,...(found.internetMessageId?{remoteMessageId:found.internetMessageId}:{})};
  } finally {await tab.close().catch(()=>{});}
}

async function setRecipients(page,kind,values) {
  const input=page.locator('#'+kind+'Recipients-input');
  if (kind==='cc' && !await input.isVisible()) {
    if (!values.length) return;
    await page.locator('label[for=input-toRecipients] + button').click();
  }
  const chips=input.locator('../..').locator('[data-chip-index]');
  for (let remaining=await chips.count();remaining>0;remaining--) await chips.first().getByRole('button').last().click();
  for (const value of values) {
    await input.fill(value);
    await input.press('Enter');
  }
}

async function editor(page) {
  const deadline=Date.now()+15000;
  do {
    for (const frame of page.frames()) {
      const field=frame.locator('[contenteditable=true]:visible');
      if (await field.count()===1) return field;
    }
    await page.waitForTimeout(100);
  } while (Date.now()<deadline);
  throw Error('Mailplug 본문 편집기가 열리지 않았습니다.');
}

export async function composeMailplugDraft(context,origin,account,draft,beforeWrite,{parentId,loginTimeout=20000}={}) {
  const tab=await context.newPage();
  let compose=tab,writing=false,armed=false;
  const to=addresses(draft.to),cc=addresses(draft.cc);
  try {
    const detail=parentId && tab.waitForResponse(r=>r.ok() && providerRequest(r.url(),
      new RegExp('^/api/v2/mail/mailboxes/\\d+/messages/'+parentId+'$')),{timeout:15000}).catch(()=>null);
    const [profile]=await Promise.all([
      tab.waitForResponse(r=>r.ok()&&providerRequest(r.url(),profilePath),{timeout:loginTimeout}),
      tab.goto(origin+(parentId?'/mail/inbox/messages/'+parentId:'/mail/write'),{waitUntil:'domcontentloaded'})
    ]);
    if ((await profile.json()).emailAddress?.toLowerCase()!==account) throw Error('Mailplug 웹메일에 초안과 같은 계정으로 로그인해 주세요.');
    if (parentId) {
      const response=await detail;
      let originalId=response && (await response.json()).internetMessageId;
      if (!originalId && response) {
        const raw=await context.request.get(response.url()+'/eml',{maxRedirects:0,timeout:10000});
        try {
          if(raw.ok()) originalId=(await raw.body()).toString('latin1').split(/\r?\n\r?\n/,1)[0].match(/^Message-ID:[ \t]*(<[^>]+>)/im)?.[1];
        } finally {await raw.dispose();}
      }
      if(originalId!==draft.messageId) throw Object.assign(Error('웹메일에서 회신 원본을 확인할 수 없습니다.'),{code:'mailplug_original_missing'});
      const next=Promise.any([tab.waitForEvent('popup',{timeout:15000}),tab.waitForURL('**/mail/write*',{timeout:15000}).then(()=>tab)]);
      const [page]=await Promise.all([next,tab.getByRole('button',{name:'답장',exact:true}).click({timeout:15000})]);
      compose=page;
    } else if (new URL(tab.url()).pathname!=='/mail/write') {
      await tab.goto(origin+'/mail/write',{waitUntil:'domcontentloaded'});
    }
    await compose.route('**'+writePath,async route=>{
      const req=route.request(),d=req.postDataJSON();
      if (!armed || writing || !providerRequest(req.url(),writePath) || d.transferMode!=='save' ||
          d.sender?.emailAddress?.toLowerCase()!==account || d.subject!==draft.subject ||
          !sameRecipients(d.toRecipients,to) || !sameRecipients(d.ccRecipients,cc) || d.bccRecipients?.length ||
          (parentId && Number(d.referredMessageId)!==parentId)) return route.abort();
      beforeWrite();
      writing=true;
      await route.fallback();
    });
    await compose.locator('#input-subject').fill(draft.subject);
    await setRecipients(compose,'to',to);
    await setRecipients(compose,'cc',cc);
    const field=await editor(compose);
    await field.evaluate((node,html)=>{
      node.focus();
      const range=node.ownerDocument.createRange();
      range.selectNodeContents(node);
      const selection=node.ownerDocument.getSelection();
      selection.removeAllRanges();selection.addRange(range);
      if (!node.ownerDocument.execCommand('insertHTML',false,html)) throw Error('Mailplug 편집기에 본문을 입력하지 못했습니다.');
    },mailplugDraftHtml(draft.body));
    armed=true;
    const [response]=await Promise.all([
      compose.waitForResponse(r=>writing&&providerRequest(r.url(),writePath)&&r.request().postDataJSON()?.transferMode==='save',{timeout:20000}),
      compose.getByRole('button',{name:/^임시\s*저장$/}).click()
    ]);
    const id=response.ok() && (await response.json()).messageId;
    if (!Number.isSafeInteger(id) || id<=0) throw uncertain();
    return {remoteId:id,remoteUrl:origin+'/mail/draft'};
  } catch (error) {
    if (writing) throw uncertain();
    if (error.name==='TimeoutError') throw Error('Mailplug 로그인과 메일 쓰기 화면을 확인한 뒤 다시 시도해 주세요.');
    throw error;
  } finally {
    if (compose!==tab) await compose.close().catch(()=>{});
    await tab.close().catch(()=>{});
  }
}
