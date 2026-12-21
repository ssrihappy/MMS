import {parseOriginal} from './pop3.js';
import {mailplugDraftFile} from './mailplug-draft.js';
import {composeMailplugDraft,findWebDraft} from './mailplug-compose.js';
import {createDraftLogin} from './mailplug-login.js';
import {mailplugSignInRequired,openMailplugAccount} from './mailplug-session.js';
import { chromium } from 'playwright-core';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { mailUrl } from './settings.js';

// Mailplug renders mail through an internal JSON API and a table with build-hashed CSS classes,
// so DOM selectors alone cannot confirm or read messages reliably. When the logged-in page has
// the login_domain cookie, the mailbox is read through the page's own fetch (browser session
// cookies only; MMS never asks for the Mailplug password). Otherwise the configured selectors
// remain the fallback path.

export function createBrowserMail(directory, { launcher = chromium } = {}) {
  let context = null, page = null, busy = false, status = 'closed', lastError = null, lastMethod = null;
  let mode = null, autoSyncEnabled = true;
  const profileDirectory = resolve(directory, 'mail-browser');
  const draftLogin=createDraftLogin(directory,launcher);
  const hasProfile = () => ['Default/Network/Cookies', 'Default/Cookies'].some(path => existsSync(resolve(profileDirectory, path)));
  const ensureIdle = () => { if (busy || draftLogin.busy) throw Error('브라우저 메일 작업이 진행 중입니다.'); };
  const loginRequired = () => {
    status = 'login_required'; lastMethod = null;
    return Object.assign(Error('저장된 메일 로그인이 없거나 만료되었습니다. 설정에서 메일 로그인을 한 번 완료해 주세요. 이후에는 창 없이 동기화합니다.'), { code: 'mail_login_required' });
  };
  const originOf = settings => new URL(settings.webmailUrl).origin;
  const messageUrl = (settings, item) => originOf(settings) + '/mail/inbox/messages/' + item.id;
  const root = settings => settings.mailSelectors.frame ? page.frameLocator(settings.mailSelectors.frame) : page;
  const apiFetch = async (script, arg) => { try { return await page.evaluate(script, arg); } catch { return null; } };

  async function ensureContext(headless) {
    let cookies;
    if (context && mode !== (headless ? 'background' : 'login')) {
      cookies = await context.cookies();
      await context.close();
    }
    if (!context) {
      try {
        const opened = await launcher.launchPersistentContext(profileDirectory, {
          channel: 'chrome', headless, viewport: headless ? { width: 1280, height: 900 } : null, acceptDownloads: false,
          chromiumSandbox: false, ignoreDefaultArgs: ['--enable-automation'],
          args: ['--no-first-run', '--no-sandbox', '--disable-setuid-sandbox', '--disable-blink-features=AutomationControlled', '--restore-last-session',
            ...(process.platform==='linux'?['--disable-gpu','--renderer-process-limit=2','--disable-dev-shm-usage','--disk-cache-size=16777216']:[])],
          ignoreHTTPSErrors: false,
        });
        context = opened; mode = headless ? 'background' : 'login';
        context.on('close', () => { if (context === opened) { context = null; page = null; mode = null; status = 'closed'; } });
        if (cookies?.length) await context.addCookies(cookies);
      } catch { throw Error('메일 세션을 시작하지 못했습니다. Chrome 설치와 기존 MMS 메일 프로필 사용 여부를 확인해 주세요.'); }
    }
  }
  async function ensurePage(settings, headless, navigate = false) {
    await ensureContext(headless);
    if (!page || page.isClosed()) {
      // Restored tabs can redirect while loading. Give the collector its own page.
      page = await context.newPage();
      navigate = true;
    }
    if (navigate || !page.url().startsWith(originOf(settings) + '/')) {
      try { await page.goto(mailUrl(settings.webmailUrl), { waitUntil: 'domcontentloaded', timeout: 30000 }); }
      catch {
        await page.waitForLoadState('domcontentloaded', { timeout: 5000 }).catch(() => {});
        if (new URL(page.url()).hostname === 'login.mailplug.com') throw loginRequired();
        throw Error('메일 서버에 연결하지 못했습니다. 잠시 후 자동으로 다시 시도합니다.');
      }
    }
    if (!headless) await page.bringToFront();
  }

  async function apiProbe(settings) {
    if (!page || page.isClosed()) return { ok: false, why: 'page_unavailable' };
    if (!page.url().startsWith(originOf(settings) + '/')) return { ok: false, why: 'wrong_origin' };
    const probe = await apiFetch(async () => { try {
      const match = document.cookie.match(/(?:^|;\s*)(?:host_domain|login_domain)=([^;]+)/);
      if (!match) return { ok: false, why: 'no_domain_cookie' };
      const domain = decodeURIComponent(match[1]).replace(/\.+$/, '');
      if (!/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(domain)) return { ok: false, why: 'bad_domain' };
      const resFile = await fetch('/resource-servers/' + encodeURIComponent(domain) + '.json', { credentials: 'include', signal: AbortSignal.timeout(20000) });
      if (!resFile.ok) return { ok: false, why: 'resource_' + resFile.status };
      const config = await resFile.json();
      const base = config.mailResourceUrl;
      if (!/^https:\/\/[a-z0-9.-]+\.mailplug\.com$/i.test(base)) return { ok: false, why: 'bad_base' };
      const boxes = await fetch(base + '/api/v2/mail/mailboxes?mailStats=false&limit=0', { credentials: 'include', signal: AbortSignal.timeout(20000) });
      if (!boxes.ok) return { ok: false, why: 'boxes_' + boxes.status };
      const mailboxes = await boxes.json();
      const inbox = (mailboxes.value || []).find(box => box.type === 2);
      if (!inbox) return { ok: false, why: 'no_inbox' };
      return { ok: true, base, mailbox: inbox.mailboxId, sentMailbox:(mailboxes.value || []).find(box=>box.type===3)?.mailboxId };
    } catch (error) { return { ok: false, why: String(error).slice(0, 160) }; } });
    return probe || { ok: false, why: 'evaluate_failed' };
  }

  async function interactiveMailbox(settings) {
    try { await ensurePage(settings, false, true); }
    catch (error) { if (error.code !== 'mail_login_required') throw error; }
    const deadline = Date.now() + 180000;
    let probe;
    do {
      if (page.isClosed()) throw Error('Mailplug 창이 닫혔습니다.');
      await page.waitForFunction(origin => location.origin === origin &&
        /(?:^|;\s*)(?:host_domain|login_domain)=/.test(document.cookie),
        originOf(settings), {timeout:Math.max(1,deadline - Date.now())});
      probe = await apiProbe(settings);
      if (!probe.ok) {
        if (!/401|403|wrong_origin|no_domain_cookie|evaluate_failed/.test(probe.why)) throw Error('웹메일의 받은메일함을 확인할 수 없습니다.');
        await page.waitForTimeout(800);
      }
    } while (!probe.ok && Date.now() < deadline);
    if (!probe.ok) throw Error('Mailplug 로그인 후 다시 시도해 주세요.');
    return probe;
  }
  async function apiMessages(probe, limit, offset=0) {
    const list = await apiFetch(async ({ base, mailbox, limit, offset }) => { try {
      const resp = await fetch(base + '/api/v2/mail/mailboxes/' + mailbox + '/messages?limit=' + limit + '&offset=' + offset, { credentials: 'include', signal: AbortSignal.timeout(20000) });
      if (!resp.ok) return { ok: false, why: 'list_' + resp.status };
      const data = await resp.json();
      const items = (data.value || []).slice(0, limit).map(v => ({ id: v.messageId,
        messageId:v.internetMessageId || null,
        subject: String(v.subject || '').trim(), sender: (v.fromRecipient && v.fromRecipient.displayName) || '',
        email: (v.fromRecipient && v.fromRecipient.emailAddress) || '', date: v.receivedDateTime || '', sentAt:v.sentDateTime || v.receivedDateTime || '',
        recipients:[...(v.toRecipients||[]),...(v.ccRecipients||[])].map(p=>p.emailAddress).filter(Boolean) })).filter(v => Number.isInteger(v.id));
      return { ok: true, items, total: Number.isFinite(data.total) ? data.total : items.length };
    } catch (error) { return { ok: false, why: String(error).slice(0, 160) }; } }, { base: probe.base, mailbox: probe.mailbox, limit, offset });
    return list || { ok: false, why: 'evaluate_failed' };
  }
  async function apiBodies(probe, ids) {
    const bodies = await apiFetch(async ({ base, mailbox, ids }) => { const out = [];
      for (const id of ids) { try {
        const resp = await fetch(base + '/api/v2/mail/mailboxes/' + mailbox + '/messages/' + id, { credentials: 'include', signal: AbortSignal.timeout(20000) });
        if (!resp.ok) { out.push({ id, loginRequired: [401,403].includes(resp.status), error: '메일 본문을 읽지 못했습니다 (' + resp.status + ')' }); if ([401,403].includes(resp.status)) break; continue; }
        const detail = await resp.json(); const html = String(detail.body || '').replace(/<\/(p|div|section|tr|li|ul|ol|h[1-6]|blockquote)>/gi, '\n').replace(/<br\s*\/?>/gi, '\n');
        const doc = new DOMParser().parseFromString(html, 'text/html');
        doc.querySelectorAll('style,script').forEach(el => el.remove()); const text = (doc.body ? doc.body.textContent : '').split('\n').map(line => line.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n').trim().slice(0, 50000);
        out.push({ id, body: text, subject: String(detail.subject || '').trim(), email: (detail.fromRecipient && detail.fromRecipient.emailAddress) || '',
          recipients:[...(detail.toRecipients||[]),...(detail.ccRecipients||[])].map(p=>p.emailAddress).filter(Boolean),
          messageId:detail.internetMessageId || null, sentAt:detail.sentDateTime || detail.receivedDateTime });
      } catch (error) { out.push({ id, error: '메일 본문을 읽지 못했습니다. ' + String(error).slice(0, 120) }); } }
      return out; }, { base: probe.base, mailbox: probe.mailbox, ids });
    return bodies || [{ error: '본문 요청에 실패했습니다.' }];
  }

  async function inspect(settings) {
    if (!page || page.isClosed()) { status = 'closed'; return { status, connected: false }; }
    const url = new URL(page.url());
    if (!/(^|\.)mailplug\.(com|co\.kr)$/.test(url.hostname) || url.hostname === 'login.mailplug.com') { status = 'login_required'; return { status, connected: false }; }
    const scope = root(settings); let apiWhy = null;
    if (new URL(page.url()).hostname === 'login.mailplug.com') { status = 'login_required'; return { status, connected: false, url: page.url() }; }
    if (await page.locator('input[type="password"]:visible').count()) status = 'login_required';
    else {
      const probe = await apiProbe(settings); apiWhy = probe.ok ? null : 'probe_' + probe.why;
      if (probe.ok) { const list = await apiMessages(probe, 1); if (list.ok) { status = 'ready'; lastMethod = 'api'; return { status, connected: true, url: page.url(), method: 'api', total: list.total }; } apiWhy = 'list_' + (list.why || 'unknown'); }
      if (/_(401|403)$/.test(apiWhy || '')) { status = 'login_required'; lastMethod = null; }
      else {
        const selectors = [settings.mailSelectors.row, settings.mailSelectors.empty].filter(Boolean).join(', ');
        await scope.locator(selectors).first().waitFor({ state: 'attached', timeout: 5000 }).catch(() => {});
        if (new URL(page.url()).hostname === 'login.mailplug.com') status = 'login_required';
        else if (await scope.locator(settings.mailSelectors.row).count() || (settings.mailSelectors.empty && await scope.locator(settings.mailSelectors.empty).count())) { status = 'ready'; lastMethod = 'dom'; }
        else {
          // The SPA may only set its domain cookie after DOMContentLoaded.
          const hydratedProbe = await apiProbe(settings);
          if (hydratedProbe.ok) {
            const list = await apiMessages(hydratedProbe, 1);
            if (list.ok) { status = 'ready'; lastMethod = 'api'; return { status, connected: true, url: page.url(), method: 'api', total: list.total }; }
            apiWhy = 'list_' + list.why;
          } else apiWhy = 'probe_' + hydratedProbe.why;
          status = /_(401|403)$/.test(apiWhy || '') ? 'login_required' : 'mapping_required'; lastMethod = null;
        }
      }
    }
    return { status, connected: status === 'ready', url: page.url(), method: status === 'ready' ? lastMethod : undefined, apiError: apiWhy || undefined };
  }

  return {
    draftLoginState:()=>draftLogin.state(),
    async startDraftLogin(settings,account) {
      if(draftLogin.busy)return draftLogin.start(originOf(settings),account);
      ensureIdle();busy=true;
      try {if(context)await context.close();return draftLogin.start(originOf(settings),account);}
      finally {busy=false;}
    },
    status() { return { status, connected: status === 'ready', open: mode === 'login' && !!page && !page.isClosed(), background: mode === 'background', sessionAvailable: autoSyncEnabled && (!!context || hasProfile()), busy:busy || draftLogin.busy, method: lastMethod, error: lastError }; },
    async open(settings) {
      ensureIdle(); busy = true;
      try {
        autoSyncEnabled = true;
        await ensurePage(settings, false, true);
        lastMethod = null;
        lastError = null;
        return await inspect(settings);
      } catch (e) { lastError = e.message; throw e; }
      finally { busy = false; }
    },
    async saveDraft(settings,account,draft,beforeWrite,{parentId,verifyImap}={}) {
      ensureIdle();busy=true;
      const closeAfter=!context && hasProfile();
      let uploadPage, popup, writing=false;
      try {
        if(!context && !hasProfile()) throw mailplugSignInRequired();
        const headless=mode==='background' || !context && hasProfile();
        await ensureContext(headless);
        const origin=originOf(settings);
        async function confirm(receipt) {
          const found=await verifyImap?.(receipt).catch(()=>null) || await findWebDraft(context,origin,draft,receipt);
          if(!found) throw Error('Mailplug 임시 보관함에서 저장한 항목을 찾지 못했습니다.');
          return found;
        }
        if(parentId || !draft.messageId && !draft.references?.length) {
          try {
            const receipt=await composeMailplugDraft(context,origin,account,draft,()=>{
              beforeWrite();writing=true;
            },{parentId,loginTimeout:headless?20000:180000});
            return await confirm(receipt);
          } catch (error) {
            if(error.code!=='mailplug_original_missing' || writing) throw error;
          }
        }
        uploadPage=await context.newPage();
        const settingsUrl=originOf(settings)+'/mail/setting/mailboxes';
        await openMailplugAccount(uploadPage,settingsUrl,account,headless?20000:180000);
        if (new URL(uploadPage.url()).pathname!=='/mail/setting/mailboxes')
          await uploadPage.goto(settingsUrl,{waitUntil:'domcontentloaded'});
        const folder=uploadPage.getByRole('row').filter({has:uploadPage.getByText('임시 보관함',{exact:true})});
        [popup]=await Promise.all([uploadPage.waitForEvent('popup'),folder.getByRole('button',{name:'가져오기',exact:true}).click()]);
        await popup.waitForLoadState('domcontentloaded');
        const destination=new URL(mailUrl(popup.url()));
        if (destination.pathname!=='/eml_popup' || (await popup.locator('select option:checked').innerText()).trim()!=='임시 보관함')
          throw Error('Mailplug 임시 보관함을 확인하지 못했습니다.');
        const {name,bytes,remoteMessageId}=await mailplugDraftFile(account,draft);
        await popup.locator('input[type=file]').setInputFiles({name,mimeType:'message/rfc822',buffer:bytes});
        beforeWrite();writing=true;
        await popup.getByText('가져오기',{exact:true}).click();
        await popup.getByText(/성공\s*:\s*1건/).first().waitFor({timeout:30000});
        return await confirm({remoteMessageId,remoteUrl:origin+'/mail/draft'});
      } catch (error) {
        if (writing) throw Object.assign(Error('저장 결과를 확인하지 못했습니다. Mailplug 임시 보관함을 확인해 주세요.'),{code:'draft_save_unknown'});
        if(error.code==='mail_login_required') throw mailplugSignInRequired();
        if (error.name==='TimeoutError') throw Error('Mailplug 로그인 또는 가져오기 화면을 확인하지 못했습니다. 초안 파일 받기 (.eml)로도 가져올 수 있습니다.');
        throw error;
      } finally {
        await popup?.close().catch(()=>{});
        await uploadPage?.close().catch(()=>{});
        if(closeAfter) await context?.close().catch(()=>{});
        busy=false;
      }
    },
    async readSentSource(settings, account, mail) {
      ensureIdle();
      busy = true;
      try {
        if (!context && !hasProfile()) throw loginRequired();
        await ensurePage(settings,mode !== 'login');
        const probe = await apiProbe(settings);
        if (!probe.ok || !Number.isSafeInteger(probe.sentMailbox)) throw loginRequired();
        const id = Number(mail.webId);
        if (!Number.isSafeInteger(id) || id < 1) throw Error('보낸 메일 번호를 확인할 수 없습니다.');
        const api = probe.base+'/api/v2/mail';
        const profile = await context.request.get(api+'/me/profile',{timeout:15000,maxRedirects:0});
        try {
          if (!profile.ok() || (await profile.json()).emailAddress?.toLowerCase() !== account) throw loginRequired();
        } finally { await profile.dispose(); }
        const response = await context.request.get(api+'/mailboxes/'+probe.sentMailbox+'/messages/'+id+'/eml',
          {timeout:30000,maxRedirects:0});
        try {
          if (!response.ok()) throw Error('웹메일 원본을 읽을 수 없습니다.');
          const source = await response.body();
          const original = await parseOriginal(source);
          if (mail.messageId ? original.messageId !== mail.messageId :
              original.subject !== mail.subject || !original.from?.value.some(p=>p.address?.toLowerCase() === account)) {
            throw Error('저장된 메일과 웹메일 원본이 일치하지 않습니다.');
          }
          return source;
        } finally { await response.dispose(); }
      } finally { busy = false; }
    },
    async collectSent(settings, account, known, interactive=false,knownMessages=new Set(),persist) {
      ensureIdle(); busy=true;
      try {
        if (!interactive && !context && !hasProfile()) throw loginRequired();
        let probe;
        if (interactive) probe=await interactiveMailbox(settings);
        else {
          await ensurePage(settings,mode!=='login');
          probe=await apiProbe(settings);
        }
        if (!probe.ok) throw Error('웹메일로 연결을 눌러 Mailplug에 로그인해 주세요.');
        if (probe.sentMailbox == null) throw Error('Mailplug에서 보낸메일함을 찾을 수 없습니다.');
        const box={...probe,mailbox:probe.sentMailbox};
        const cutoff=settings.since ?? Date.now()-settings.syncDays*86400000, limit=settings.maxSyncMessages;
        const candidates=[];
        let offset=0, sawOtherAccount=false, sawAccount=false;
        while (candidates.length<limit) {
          const list=await apiMessages(box,Math.max(limit,50),offset);
          if (!list.ok) throw Error('보낸메일함 목록을 가져올 수 없습니다.');
          for (const item of list.items) {
            if (item.email && item.email.toLowerCase()!==account.toLowerCase()) {sawOtherAccount=true; continue;}
            if (item.email) sawAccount=true;
            if (Date.parse(item.sentAt)>=cutoff && !known.has(String(item.id))) {
              if (item.email && item.messageId && knownMessages.has(item.messageId)) persist?.({webId:String(item.id),messageId:item.messageId});
              else candidates.push(item);
            }
          }
          offset+=list.items.length;
          if (!list.items.length || offset>=list.total || Date.parse(list.items.at(-1).sentAt)<cutoff) break;
        }
        const batch=candidates.slice(0,limit);
        const messages=[];
        for (const item of batch) {
          const [detail]=await apiBodies(box,[item.id]);
          if (!detail || detail.error) throw Error('보낸 메일 본문을 가져오지 못했습니다. 다시 동기화해 주세요.');
          if ((detail.email || item.email).toLowerCase()!==account.toLowerCase()) {sawOtherAccount=true;continue;}
          const message={webId:String(item.id),subject:detail.subject || item.subject,body:detail.body,recipients:detail.recipients.length?detail.recipients:item.recipients,
            sentAt:new Date(detail.sentAt || item.sentAt).toISOString(),messageId:detail.messageId || item.messageId,
            sourceUrl:originOf(settings)+'/mail/sent/messages/'+item.id};
          persist?.(message);
          messages.push(message);
        }
        if (sawOtherAccount && !sawAccount && !messages.length) throw Error('연결한 메일 계정과 같은 계정으로 웹메일에 로그인해 주세요.');
        return messages;
      } finally { busy=false; }
    },
    async openOriginal(settings, thread, source, cachedUrl) {
      ensureIdle(); busy = true;
      try {
        const probe=await interactiveMailbox(settings);
        const end = source.indexOf('\r\n\r\n');
        if (end < 1) throw Error('메일 식별 정보를 확인할 수 없습니다.');
        const header = source.toString('utf8',0,end).replace(/\r\n/g,'\n').trim();
        const digest = createHash('sha256').update(header).digest('hex');
        const deliveryHeaders = ['message-id','x-msp-messageid','delivered-to'].map(name =>
          header.split('\n').find(line => line.toLowerCase().startsWith(name + ':'))?.trim());
        const knownId = cachedUrl && Number(new URL(cachedUrl).pathname.split('/').filter(Boolean).pop());
        const result = await page.evaluate(async ({probe, subject, email, digest, length, deliveryHeaders,knownId}) => {
          const base = probe.base + '/api/v2/mail/mailboxes/' + probe.mailbox + '/messages';
          const get = url => fetch(url,{credentials:'include',signal:AbortSignal.timeout(20000)});
          async function sameDelivery(id) {
            const original = await get(base + '/' + id + '/eml');
            if (!original.ok) return false;
            const reader = original.body.pipeThrough(new TextDecoderStream()).getReader();
            let text = '';
            try {
              while (!/\r?\n\r?\n/.test(text) && text.length <= length + 65536) {
                const chunk = await reader.read();
                if (chunk.done) break;
                text += chunk.value;
              }
            } finally { await reader.cancel(); }
            const header = text.split(/\r?\n\r?\n/,1)[0].replace(/\r\n/g,'\n').trim();
            const lines = new Set(header.split('\n'));
            if (deliveryHeaders.every(line => line && lines.has(line))) return true;
            const hash = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(header));
            return Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join('') === digest;
          }
          if (Number.isSafeInteger(knownId) && await sameDelivery(knownId)) return knownId;
          for (let offset = 0; ; ) {
            const query = new URLSearchParams({search:subject,limit:'50',offset:String(offset)});
            const response = await get(base + '?' + query);
            if (!response.ok) throw Error('메일 검색에 실패했습니다.');
            const {value,total} = await response.json();
            for (const item of value) {
              if (item.subject?.trim() !== subject.trim() || !Number.isSafeInteger(item.messageId)) continue;
              if (email && item.fromRecipient?.emailAddress?.toLowerCase() !== email.toLowerCase()) continue;
              if (await sameDelivery(item.messageId)) return item.messageId;
            }
            offset += value.length;
            if (!value.length || offset >= total || (!Number.isFinite(total) && value.length < 50)) return null;
          }
        }, {probe,subject:thread.subject,email:thread.email,digest,length:header.length,deliveryHeaders,knownId});
        if (!result) throw Error('이 웹메일 계정의 받은메일함에서 일치하는 원본을 찾지 못했습니다.');
        const url = messageUrl(settings,{id:result});
        await page.goto(url,{waitUntil:'domcontentloaded'});
        await page.bringToFront();
        return url;
      } catch (error) {
        if (error.name === 'TimeoutError') throw Error('Mailplug 로그인 시간이 만료되었습니다. 다시 시도해 주세요.');
        throw error;
      } finally { busy = false; }
    },
    async verify(settings) {
      ensureIdle(); busy = true;
      try {
        if (!context && !hasProfile()) throw loginRequired();
        await ensurePage(settings, mode !== 'login');
        let result = await inspect(settings);
        if (result.connected && mode === 'login') {
          await ensurePage(settings, true);
          result = await inspect(settings);
        }
        lastError = null;
        return result;
      } catch (e) { lastError = e.message; throw e; }
      finally { busy = false; }
    },

    async collect(store, settings) {
      ensureIdle(); busy = true;
      try {
        if (!autoSyncEnabled || (!context && !hasProfile())) throw loginRequired();
        await ensurePage(settings, true);
        if ((await inspect(settings)).status === 'login_required') throw loginRequired();
        const probe = await apiProbe(settings);
        if (/_(401|403)$/.test(probe.why || '')) throw loginRequired();
        if (probe.ok) {
          const needLogin = await page.evaluate(() => !!document.querySelector('input[type="password"]')).catch(() => true);
          if (needLogin) throw loginRequired();
          const list = await apiMessages(probe, settings.maxSyncMessages);
          if (!list.ok) {
            if (/_(401|403)$/.test(list.why || '')) throw loginRequired();
            status = 'error'; throw Error('메일 목록 요청에 실패했습니다. 잠시 후 자동으로 다시 시도합니다.');
          }
          status = 'ready'; lastMethod = 'api';
          const hashOf = item => 'web-' + createHash('sha256').update(item.url).digest('hex').slice(0, 24);
          const candidates = list.items.map(item => ({ ...item, url: messageUrl(settings, item) }))
            .filter(item => item.subject && !store.get('messages', hashOf(item)));
          if (!candidates.length) { lastError = null; return { added: 0, scanned: list.items.length, remaining: Math.max(0, (list.total || 0) - list.items.length), method: 'api' }; }
          const bodies = await apiBodies(probe, candidates.map(c => c.id));
          if (bodies.some(body => body.loginRequired)) throw loginRequired();
          const byId = new Map(bodies.map(b => [b.id, b]));

          let added = 0, lastBodyError = null;
          for (const item of candidates) {
            const detail = byId.get(item.id) || {};
            if (!detail.body) { if (detail.error) lastBodyError = detail.error; continue; }
            const id = hashOf(item), body = detail.body, subject = item.subject || detail.subject;
            const address = item.email || detail.email || (item.sender.match(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/)?.[0] || '');
            const quote = body.split('\n').find(l => /부탁|요청|확인|회신|검토/.test(l)) || '';
            store.put('threads', { id, subject, sender: item.sender, email: address, org: 'Mailplug', body, summary: quote || body.slice(0, 160), quote, category: quote ? '회신 필요' : '참고', priority: 'P3', role: '미확인', state: 'open', tag: '웹메일', due: '미정', estimated: true, time: item.date, receivedAt: item.date || new Date().toISOString(), demo: false, analysis: '규칙 분류 · 수신자 역할 미확인', sourceUrl: item.url, source: 'browser' });
            store.put('messages', { id, threadId: id, sourceUrl: item.url }); added++;
          }
          if (!added && lastBodyError) throw Error(lastBodyError);
          status = 'ready'; lastError = null;
          return { added, scanned: list.items.length, remaining: Math.max(0, (list.total || 0) - list.items.length), method: 'api' };
        }
        return await collectDom(store, settings);
      } catch (e) { if (!['login_required', 'mapping_required'].includes(status)) status = 'error'; lastError = e.message; throw e; }
      finally { busy = false; }
    },

    async disconnect() {
      ensureIdle(); busy = true;
      try {
        // Also clear a dormant profile so restarting cannot restore a disconnected session.
        if (!context && hasProfile()) await ensurePage({ webmailUrl: 'https://gw.mailplug.com/mail/inbox' }, true);
        if (context) { await context.clearCookies(); await context.close(); }
        autoSyncEnabled = false; status = 'closed'; lastMethod = null; lastError = null;
      }
      finally { busy = false; }
      return { ok: true };
    },
    async resetProfile() {
      ensureIdle();
      if(context) await context.close();
      await rm(profileDirectory,{recursive:true,force:true,maxRetries:3});
      autoSyncEnabled=true; status='closed'; lastMethod=null; lastError=null;
    },
    async close() { await draftLogin.close();if (context) await context.close(); },
  };
  async function collectDom(store, settings) {
    lastMethod = 'dom';
    if ((await inspect(settings)).status === 'login_required') throw loginRequired();
    await page.goto(mailUrl(settings.webmailUrl), { waitUntil: 'domcontentloaded', timeout: 30000 });
    if (!(await inspect(settings)).connected) {
      if (status === 'login_required') throw loginRequired();
      throw Error('메일 목록을 확인하지 못했습니다. 다시 로그인하거나 고급 설정의 화면 선택자를 확인해 주세요.');
    }
    const selectors = settings.mailSelectors, rows = root(settings).locator(selectors.row);
    const total = await rows.count(), count = Math.min(total, settings.maxSyncMessages), candidates = [];
    if (!total && (!selectors.empty || !(await root(settings).locator(selectors.empty).count()))) throw Error('메일 목록이 아직 준비되지 않았습니다. 잠시 후 자동으로 다시 시도합니다.');
    for (let i = 0; i < count; i++) {
      const row = rows.nth(i);
      const href = await row.locator(selectors.link).first().getAttribute('href').catch(() => null);
      if (!href || href.startsWith('javascript:') || href.startsWith('#')) continue;
      const url = new URL(href, page.url());
      if (url.origin !== new URL(settings.webmailUrl).origin || !/\/mail\//.test(url.pathname)) continue;
      const subject = (await row.locator(selectors.subject).first().innerText().catch(() => '')).trim();
      const sender = (await row.locator(selectors.sender).first().innerText().catch(() => '')).trim();
      const date = selectors.date ? (await row.locator(selectors.date).first().innerText().catch(() => '')).trim() : '';
      if (subject && sender) candidates.push({ url: url.href, subject, sender, date });
    }
    if (count && !candidates.length) throw Error('목록에서 메일 링크, 제목, 발신자를 읽지 못했습니다. 화면 선택자를 확인해 주세요.');

    let added = 0;
    const detail = await context.newPage();
    try {
      for (const item of candidates) {
        const id = 'web-' + createHash('sha256').update(item.url).digest('hex').slice(0, 24);
        if (store.get('messages', id)) continue;
        await detail.goto(item.url, { waitUntil: 'domcontentloaded', timeout: 30000 });
        if (new URL(detail.url()).origin !== new URL(settings.webmailUrl).origin || await detail.locator('input[type="password"]:visible').count()) throw loginRequired();
        const scope = selectors.frame ? detail.frameLocator(selectors.frame) : detail;
        let body;
        try { body = (await scope.locator(selectors.body).first().innerText({ timeout: 10000 })).trim().slice(0, 50000); }
        catch { throw Error('메일 본문을 찾지 못했습니다. 본문 선택자 또는 로그인을 확인해 주세요.'); }
        if (!body) throw Error('메일 본문을 읽지 못했습니다. 본문 선택자를 확인해 주세요.');
        const quote = body.split('\n').find(l => /부탁|요청|확인|회신|검토/.test(l)) || '';
        const address = item.sender.match(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/)?.[0] || '';
        store.put('threads', { id, subject: item.subject, sender: item.sender, email: address, org: 'Mailplug', body, summary: quote || body.slice(0, 160), quote, category: quote ? '회신 필요' : '참고', priority: 'P3', role: '미확인', state: 'open', tag: '웹메일', due: '미정', estimated: true, time: item.date, receivedAt: new Date().toISOString(), demo: false, analysis: '규칙 분류 · 수신자 역할 미확인', sourceUrl: item.url, source: 'browser' });
        store.put('messages', { id, threadId: id, sourceUrl: item.url }); added++;
      }
    } finally { await detail.close(); }
    status = 'ready'; lastError = null;
    return { added, scanned: count, remaining: Math.max(0, total - count), method: 'dom' };
  }
}
