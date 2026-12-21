import {readFile} from 'node:fs/promises';
import { draftContent, translateDraft, translateIncomingMail } from './draft-content.js';
import {mailplugDraftFile} from './mailplug-draft.js';
import {draftBodyWithOriginal} from '../shared/draft-reply.js';
import {recoverDraftTransfers,reviewedDraft,transferDraft} from './draft-transfer.js';
import { inferSchedule,registerSchedule,calendarFields,calendarSourceUrl } from './mail-schedule.js';
import {aiProviders,taskConfig,modelChoices} from '../shared/ai-tasks.js';
import {classifyInbox} from './mail-classification.js';
import { checklistTodos } from '../shared/briefing.js';
import { defaultSignature } from '../shared/signature.js';
import { createNativeAI } from './native-ai.js';
import { periods, todoPeriod } from '../shared/todos.js';
import { appPassword } from './mailplug-auth.js';
import express from 'express';
import manifest from '../package.json' with { type: 'json' };
import { registerUpdates } from './update-routes.js';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStore,seed,markdown,mailboxStore } from './store.js';
import { isStorageFull, storageMessage } from './storage.js';
import { prepareOriginal } from './mail-storage.js';
import { registerStorage } from './storage-routes.js';
import { createDiscord } from './integrations.js';
import { migrateSettings,parseSettings,parseLocalToken } from './settings.js';
import { createVault } from './vault.js';
import { createOAuth } from './oauth.js';
import { createTodoAnalysis, recordTodoAnalysis } from './todo-analysis.js';
import { createAI } from './ai.js';
import {draftRecipients,replyDraftFields} from './draft-reply.js';
import { mailAddress, parseOriginal, restoreOriginal, replySource } from './pop3.js';
import {mailAccounts} from './mail-accounts.js';
import {mailProviders} from '../shared/mail-providers.js';
import {appendDraft} from './provider-imap.js';
import {saveMailplugImapDraft} from './mailplug-imap-draft.js';
import {checkMailAccess,createMailAccess} from './mail-access.js';
import {mailPollMs} from '../shared/mail-poll.js';
import { gmailMessageUrl, originalView, webmailMessageUrl } from './original-view.js';
import { createBrowserMail } from './browser-mail.js';
import { createMailSync } from './mail-sync.js';
import { createWaiting } from './waiting.js';
import {mailPreview,sendMailAttachment} from './mail-preview.js';
import {sentCollector,readSentFolder,readSentOriginal} from './imap-sent.js';
import { validDate, validTime } from '../shared/schedule.js';
import config from './config.json' with { type: 'json' };
const port=Number(process.env.PORT||config.port);
if(!Number.isInteger(port)||port<1||port>65535)throw Error('PORT must be an integer from 1 to 65535.');
const dataDirectory=process.env.MMS_DATA_DIR||'data';
const store=createStore(dataDirectory);seed(store);migrateSettings(store);
const app=express();
const vault=createVault(dataDirectory,store);
const discord=createDiscord(vault);
const oauth=createOAuth({store,vault,port});
const native=createNativeAI(dataDirectory);
const webmail=createBrowserMail(dataDirectory);
const ai=createAI({oauth,vault,native});

let localHealth={connected:false,error:null,checkedAt:null};
// SSH local forwarding preserves the browser's Host, including the PC-side port.
// An authenticated HTTPS reverse proxy can preserve its Host when explicitly configured.
const publicOrigin=process.env.MMS_PUBLIC_ORIGIN;
if (publicOrigin) {
  const url=new URL(publicOrigin);
  if (url.protocol!=='https:' || url.origin!==publicOrigin) throw Error('MMS_PUBLIC_ORIGIN에는 경로 없는 HTTPS 출처를 지정하세요.');
}
app.use((req,res,next)=>{
  const host=req.get('host') || '';
  const loopback=/^(?:localhost|127\.0\.0\.1)(?::\d{1,5})?$/i.test(host);
  const proxy=!!publicOrigin && 'https://'+host===publicOrigin;
  if (!loopback && !proxy) return res.status(403).json({error:'허용되지 않은 접속 주소입니다.'});
  const origin=proxy?publicOrigin:'http://'+host;
  if (req.headers.origin && req.headers.origin!==origin) return res.status(403).json({error:'다른 출처의 요청은 허용되지 않습니다.'});
  res.setHeader('X-Content-Type-Options','nosniff');
  next();
});
app.use(express.json({limit:'1mb'}));
const events=new Set(); const emit=()=>events.forEach(r=>r.write('data: refresh\n\n'));
let accounts=mailAccounts(store);
const contexts=new Map();
const settings=(workspace=mailbox.workspace)=>{
  const base=store.get('settings','main');
  const profile=workspace.get('meta','profile');
  return {...base,name:profile?.name || base.name,signature:profile?.signature ?? defaultSignature};
};
let switching = false;
let resetting=false, activeRequests=0, settingsRevision=0;
let importsPaused=!!store.get('meta','imports-paused');
function resumeImports() {
  if (importsPaused) store.remove('meta','imports-paused');
  importsPaused=false;
}
function saveMailLogin(account,provider,roles,credential) {
  // Publish the new in-memory roles only after all SQLite writes commit.
  const next=mailAccounts(store);
  const key='mail:'+account;
  const current=next.get(account);
  let box=contexts.get(account);
  mailbox.workspace.transaction(()=>{
    if (vault.persistent) vault.setSync(key,credential);
    if (!current || current.receive!==roles.receive || (next.sender===account)!==roles.send)
      next.update(account,provider,roles);
    // First use initializes import history, migrations and the analysis clock.
    box ??= buildMailbox(account,provider);
    if (importsPaused) store.remove('meta','imports-paused');
  });
  if (!vault.persistent) vault.setSync(key,credential);
  accounts=next;
  contexts.set(account,box);
  importsPaused=false;
}
app.use((req,res,next)=>{
  if (!req.path.startsWith('/api/') && req.path!=='/auth/callback') return next();
  if (resetting) return res.status(409).json({error:'데이터 초기화 중입니다.'});
  if (optimizing() && (req.path.startsWith('/api/reset/') || req.path==='/api/updates/apply' || req.path==='/api/mail/sync'))
    return res.status(409).json({error:'저장 공간 최적화가 끝나면 다시 시도해 주세요.'});
  if (['/api/state','/api/events','/api/storage'].includes(req.path) || req.path.startsWith('/api/reset/')) return next();
  activeRequests++;
  res.once('close',()=>activeRequests--);
  next();
});
function modelCatalogs(config) {
  return Object.fromEntries(Object.keys(aiProviders).map(p=>{
    const saved=store.get('meta','ai-models-'+p);
    return [p,(p!=='strata' || saved?.server===config.strataBaseUrl) && saved?.models || []];
  }));
}
function openMailbox(account) {
  if (!contexts.has(account)) contexts.set(account,buildMailbox(account,accounts.get(account)?.provider || 'mailplug'));
  return contexts.get(account);
}
function buildMailbox(account,provider) {
  const workspace = mailboxStore(store, account);
  const credential=()=>vault.get('mail:'+account);
  const access=createMailAccess({account,provider,workspace,credential});
  const roles=()=>({receive:!!accounts.get(account)?.receive,send:!!account && accounts.sender===account});
  if (!workspace.get('meta','remove-decision-category')) workspace.transaction(()=>{
    for (const t of workspace.list('threads')) if (t.category==='결정 필요') workspace.put('threads',{...t,category:'회신 필요'});
    workspace.put('meta',{id:'remove-decision-category'});
  });
  const connector = {
    status: () => ({sessionAvailable:roles().receive && !!credential()?.password,busy:switching || resetting || importsPaused}),
    async collect() {
      if (!roles().receive) throw Error('이 계정의 수신을 먼저 선택해 주세요.');
      store.checkMailSpace();
      return access.inbox(settings(workspace).maxSyncMessages);
    },
  };
  const collectSent=sentCollector({account,webmail:provider==='mailplug'?webmail:null,
    readImap:(config,ids,messages,persist)=>access.imap(client=>readSentFolder(client,account,config,ids,messages,persist,workspace))});
  const waiting=createWaiting({workspace,account,collectSent,ai,emit,inboxThreads:since=>roles().receive?workspace.analysisMail('threads',since):[]});
  const sync=createMailSync({connector,store:workspace,settings:()=>settings(workspace),emit,afterSync(state){
    if (state.error || state.classifying || !roles().receive) return;
    state.classifying=true;
    classifyInbox(workspace,ai,settings(workspace))
      .then(()=>{state.classificationError=null;},error=>{state.classificationError=error.message;})
      .finally(()=>{state.classifying=false;emit();});
  }});
  function syncWarning() {
    const issues=[];
    if (roles().receive && sync.state.error) issues.push('받은메일함 · '+sync.state.error);
    if (roles().send && waiting.state.sourceError) issues.push('보낸메일함 · '+waiting.state.sourceError);
    return issues.length?'저장된 메일로 분석했습니다. '+issues.join(' / '):null;
  }
  const todoAnalysis=createTodoAnalysis({workspace,account,ai,emit,roles,settings:()=>settings(workspace),async prepare(config){
    await sync.tick({join:true}).catch(()=>{});
    if (roles().send) await waiting.syncSent(config,false,true);
    return syncWarning();
  }});
  function todoStatus() {
    const state=todoAnalysis.state;
    return state.warning?{...state,warning:syncWarning()}:state;
  }
  const pendingOriginals = new Map();
  async function ensureOriginal(thread) {
    if (Array.isArray(thread.attachments)) return;
    if (thread.source !== 'pop3') throw Error('이 메일은 저장된 본문만 조회할 수 있습니다.');
    if (!pendingOriginals.has(thread.id)) {
      const password = vault.get('mail:'+account)?.password;
      pendingOriginals.set(thread.id, restoreOriginal(workspace,account,thread.id,password)
        .then(emit)
        .finally(() => pendingOriginals.delete(thread.id)));
    }
    await pendingOriginals.get(thread.id);
  }
  async function sentSource(mail) {
    const key = 'sent:'+mail.id;
    const cached = workspace.getOriginal(key);
    if (cached) return cached;
    if (!account || !(mail.imapId || mail.messageId || mail.webId)) return null;
    if (!pendingOriginals.has(key)) {
      const load = async () => {
        let source;
        try {
          if (mail.imapId || mail.messageId) source = await access.imap(client=>readSentOriginal(client,mail));
        } catch (error) {
          if (!mail.webId || provider !== 'mailplug') throw error;
        }
        if (!source && mail.webId && provider === 'mailplug') {
          source = await webmail.readSentSource(settings(workspace),account,mail);
        }
        if (!source) throw Error('보낸메일함에서 원본을 찾을 수 없습니다.');
        workspace.putOriginal(key,await prepareOriginal(source));
        return source;
      };
      pendingOriginals.set(key,load().finally(()=>pendingOriginals.delete(key)));
    }
    return pendingOriginals.get(key);
  }
  return {account,provider,workspace,sentSource,access,sync,todoAnalysis,todoStatus,waiting,ensureOriginal};
}
const primary=()=>openMailbox(accounts.sender || accounts.list.find(a=>a.receive)?.email || '');
let mailbox=primary();
function receiveBoxes() {
  return accounts.list.length ? accounts.list.filter(a=>a.receive).map(a=>openMailbox(a.email)) : [openMailbox('')];
}
function workBoxes() {return [...new Set([...receiveBoxes(),mailbox])];}
function owner(boxes,kind,id) {
  const box=boxes.find(b=>b.workspace.get(kind,id));
  if (!box) throw Object.assign(Error('선택한 계정에서 항목을 찾을 수 없습니다.'),{status:404});
  return box;
}
function requireSender() {
  if (!accounts.sender) throw Error('설정에서 발신 계정을 선택해 주세요.');
  return openMailbox(accounts.sender);
}
app.use((req,res,next)=>{req.mailbox=mailbox;next();});
app.use('/api/threads/:id',(req,res,next)=>{req.mailbox=owner(receiveBoxes(),'threads',req.params.id);next();});
app.use(['/api/calendar/todos/:id','/api/todos/:id'],(req,res,next)=>{
  if (!['analyze','markdown'].includes(req.params.id)) req.mailbox=owner(workBoxes(),'todos',req.params.id);
  next();
});
app.use(['/api/waiting','/api/sent','/api/calendar/replies'],(req,res,next)=>{
  if (accounts.list.length) req.mailbox=requireSender();
  next();
});
const lookup=(repo,kind,id)=>{const item=repo.get(kind,id);if(!item)throw Object.assign(Error('항목을 찾을 수 없습니다.'),{status:404});return item;};
const text=(v,max=50000)=>{if(typeof v!=='string'||!v.trim()||v.length>max)throw Object.assign(Error('입력 내용을 확인해 주세요.'),{status:400});return v.trim();};
app.get('/api/state',(req,res)=>{
  const {workspace,account,sync} = mailbox;
  const inboxes=receiveBoxes(),work=workBoxes();
  const sentItems=accounts.sender || !accounts.list.length?mailbox.waiting.listAll(true):[];
  const threads=inboxes.flatMap(b=>b.workspace.list('threads').map(t=>({...t,mailAccount:b.account}))).sort((a,b)=>b.receivedAt.localeCompare(a.receivedAt));
  res.set('Cache-Control','no-store').json({
    settingsRevision,importsPaused,localBrowserAvailable:process.platform==='win32' || !!process.env.DISPLAY,modelCatalogs:modelCatalogs(settings()),
    mailAccounts:accounts.list.map(a=>({...a,send:a.email===accounts.sender,connected:!!vault.get('mail:'+a.email),protocols:openMailbox(a.email).access.protocols,sync:openMailbox(a.email).sync.state})),
    mailplugBrowserImport:true,sendAccount:accounts.sender,senderWeb:mailbox.provider==='mailplug'?settings().webmailUrl:mailProviders[mailbox.provider].web,
    threads,
    todos:work.flatMap(b=>b.workspace.list('todos')),notes:store.list('notes'),drafts:accounts.sender || !accounts.list.length?workspace.list('drafts'):[],settings:settings(),
    sentItems,waiting:sentItems.filter(m=>m.status==='waiting'),waitingSync:mailbox.waiting.state,
    todoAnalysis:(work.find(b=>b.todoAnalysis.state.running) || work.find(b=>b.todoStatus().error || b.todoStatus().warning) || mailbox).todoStatus(),
    sync:inboxes.find(b=>b.sync.state.running)?.sync.state || inboxes.map(b=>b.sync.state).sort((a,b)=>(b.lastAt||'').localeCompare(a.lastAt||''))[0] || {...sync.state,running:false,lastAt:null},
    mailAccount:account,connections:{mail:accounts.list.some(a=>!!vault.get('mail:'+a.email)),openai:oauth.status().connected,claude:native.status.claude.connected,gemini:native.status.gemini.connected,strata:localHealth.connected,discord:!!discord.connection()},
    nativeAI:native.status,aiVaultLocked:vault.locked,oauth:oauth.status(),localAI:{...localHealth,hasToken:!!vault.get('strata')?.token},audit:workspace.list('audit').slice(-50)
  });
});
app.post('/api/mail/login', async(req,res)=>{
  const account = mailAddress(req.body?.email);
  const provider=req.body.provider ?? 'mailplug';
  accounts.validate(provider,account);accounts.roles(req.body);
  if (switching) throw Error('현재 계정 연결이 끝난 뒤 다시 시도해 주세요.');
  switching = true;
  try {
    let password=appPassword(req.body?.password);
    if (provider==='gmail') password=password.replace(/ /g,'');
    const row=accounts.get(account);
    const roles={receive:req.body.receive ?? row?.receive ?? true,send:req.body.send ?? (row?accounts.sender===account:!accounts.list.length)};
    if (!roles.receive && !roles.send) throw Error('수신 또는 발신을 선택해 주세요.');
    const protocols=await checkMailAccess(provider,account,password,roles);
    if (!Object.values(protocols).some(check=>check.ok))
      throw Error(Object.entries(protocols).map(([name,check])=>name.toUpperCase()+' '+check.detail).join(' / '));
    try {
      saveMailLogin(account,provider,roles,{password,protocols});
    } catch(error) {
      if (!isStorageFull(error)) throw error;
      return res.status(507).json({code:'storage_full',error:
        '메일 인증 후 앱 비밀번호를 저장하지 못했습니다. '+storageMessage(dataDirectory)});
    }
    mailbox=primary();
    const box=openMailbox(account);
    box.access.reset(protocols);
    box.sync.resetFailures();
    if (roles.receive) box.sync.synchronize().catch(()=>{});
    if (roles.send) box.waiting.syncSent(settings(box.workspace))?.catch(()=>{});
    emit();res.json({account,protocols});
  } finally { switching = false; }
});
app.patch('/api/mail/accounts/:email',async(req,res)=>{
  if (switching) throw Error('계정 연결이 진행 중입니다.');
  const row=accounts.get(req.params.email);
  if (!row) return res.sendStatus(404);
  accounts.roles(req.body);
  const box=openMailbox(row.email);
  const roles={receive:req.body.receive ?? row.receive,send:req.body.send ?? (accounts.sender===row.email)};
  const enabling=(roles.receive && !row.receive) || (roles.send && accounts.sender!==row.email);
  switching=true;
  try {
    const credential=vault.get('mail:'+row.email);
    if (enabling && credential?.password) {
      const protocols=await checkMailAccess(row.provider,row.email,credential.password,roles);
      await vault.set('mail:'+row.email,{...credential,protocols});box.access.reset(protocols);
    }
    accounts.update(row.email,row.provider,roles);
    mailbox=primary();
  } finally {switching=false;}
  if (enabling) {
    box.sync.resetFailures();
    if (roles.receive) box.sync.tick().catch(()=>{});
    if (roles.send && !importsPaused) box.waiting.syncSent(settings(box.workspace));
  }
  emit();res.json({ok:true});
});
async function disconnectMail(email) {
  if (!accounts.get(email)) return;
  if (switching) throw Error('계정 연결이 진행 중입니다.');
  switching=true;
  try {
    await vault.set('mail:'+email,null);accounts.remove(email);contexts.delete(email);mailbox=primary();emit();
  } finally {switching=false;}
}
app.delete('/api/mail/accounts/:email',async(req,res)=>{await disconnectMail(req.params.email);res.json({ok:true});});
app.use('/api/drafts',(req,res,next)=>{if(accounts.list.length) req.mailbox=requireSender();next();});
app.post('/api/connections/openai/oauth/start',(req,res)=>{res.set('Cache-Control','no-store').json(oauth.begin());emit();});
app.post('/api/connections/openai/oauth/complete',async(req,res)=>{
  res.set('Cache-Control','no-store');
  try { await oauth.completeRedirect(req.body?.callbackUrl); res.json({ok:true}); }
  finally { emit(); }
});
app.post('/api/connections/:provider/native-login',async(req,res)=>{
  res.set('Cache-Control','no-store').json(await native.login(req.params.provider,req.body?.mode));
  emit();
});
app.get('/auth/callback',async(req,res)=>{
  res.set({'Cache-Control':'no-store','Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'"});
  try { await oauth.callback(req.query);emit();res.type('html').send('<!doctype html><html lang="ko"><meta charset="utf-8"><title>MMS 로그인 완료</title><body><h1>ChatGPT 연결 완료</h1><p>MMS 설정으로 돌아가 사용할 모델을 선택해 주세요.</p><a href="/">MMS로 돌아가기</a></body></html>'); }
  catch { emit();res.status(400).type('html').send('<!doctype html><html lang="ko"><meta charset="utf-8"><title>MMS 로그인 확인</title><body><h1>ChatGPT 로그인을 확인하세요.</h1><p>다른 서버의 MMS에서 시작했다면 현재 주소창의 전체 URL을 복사해 그 서버의 설정에서 서버 로그인 완료를 선택하세요. 같은 MMS에서 시작했다면 설정에서 오류를 확인하세요.</p><a href="/">MMS로 돌아가기</a></body></html>'); }
});
app.get('/api/ai/models',async(req,res)=>{
  const provider=req.query.provider||settings().provider;
  const config=settings();
  try {const models=await ai.models(config,provider);
    store.put('meta',{id:'ai-models-'+provider,models,server:config.strataBaseUrl});
    if(provider==='strata')localHealth={connected:true,error:null,checkedAt:new Date().toISOString()};emit();res.json({models});}
  catch(e){if(provider==='strata')localHealth={connected:false,error:e.message,checkedAt:new Date().toISOString()};emit();throw e;}
});
app.post('/api/ai/test',async(req,res)=>{
  const config=taskConfig(settings(),'other'),provider=req.body?.provider ?? config.provider;
  if (!Object.hasOwn(aiProviders,provider)) throw Error('AI 제공자를 확인해 주세요.');
  const output=await ai.text({...config,provider,effort:config.aiEfforts?.[provider]},'사용자 요청대로 짧게 답하세요.',{instruction:'연결되었습니다라고 짧게 답하세요.'});
  res.json({output});
});
app.put('/api/connections/strata/token',async(req,res)=>{const token=parseLocalToken(req.body.token);await vault.set('strata',token?{token,baseUrl:settings().strataBaseUrl}:null);localHealth={connected:false,error:null,checkedAt:null};emit();res.json({ok:true});});
app.get('/api/events',(req,res)=>{res.set({'Content-Type':'text/event-stream','X-Accel-Buffering':'no','Cache-Control':'no-cache','Connection':'keep-alive'});res.flushHeaders();events.add(res);const timer=setInterval(()=>res.write(': heartbeat\n\n'),20000);req.on('close',()=>{clearInterval(timer);events.delete(res);});});
app.put('/api/threads/:id/repository', async (req, res) => {
  const {workspace, ensureOriginal} = req.mailbox;
  const thread = lookup(workspace, 'threads', req.params.id);
  if (!thread.savedAt) {
    workspace.put('threads', {...thread, savedAt: new Date().toISOString()});
    emit();
  }
  try {
    await ensureOriginal(thread);
    res.json({saved: true});
  } catch (error) {
    res.json({saved: true, warning: '저장된 본문을 보관했습니다. ' + error.message});
  }
});
app.delete('/api/threads/:id/repository', (req, res) => {
  const {workspace} = req.mailbox;
  const thread = lookup(workspace,'threads',req.params.id);
  if (thread.savedAt) {
    delete thread.savedAt;
    workspace.put('threads',thread);
    emit();
  }
  res.json({saved:false});
});
app.post('/api/threads/:id/original', async (req, res) => {
  const {workspace, ensureOriginal} = req.mailbox;
  const thread = lookup(workspace, 'threads', req.params.id);
  await ensureOriginal(thread);
  const current = lookup(workspace, 'threads', thread.id);
  const source = workspace.getOriginal(thread.id);
  const preview = source && mailPreview(await parseOriginal(source),'/api/threads/'+encodeURIComponent(thread.id));
  res.set('Cache-Control','no-store').json({...current,...preview});
});
app.post('/api/threads/:id/translate', async (req, res) => {
  const {workspace} = req.mailbox;
  const thread = lookup(workspace, 'threads', req.params.id);
  const translation = await translateIncomingMail(ai, settings(workspace), thread);
  res.set('Cache-Control', 'no-store').json(translation);
});
const originalPolicy = "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
app.get('/api/threads/:id/open', async (req, res) => {
  const {workspace,ensureOriginal} = req.mailbox;
  let thread = lookup(workspace,'threads',req.params.id);
  const {provider,account}=req.mailbox;
  const inbox = provider==='mailplug'?settings().webmailUrl:mailProviders[provider].web;
  res.set({'Cache-Control':'no-store','Referrer-Policy':'no-referrer'});
  if (provider==='gmail' && thread.messageId && req.query.local!=='1')
    return res.redirect(gmailMessageUrl(account,thread.messageId));
  const url = webmailMessageUrl(thread.sourceUrl,inbox);
  if (url && req.query.local !== '1') return res.redirect(url);
  let warning;
  try {
    await ensureOriginal(thread);
    thread = lookup(workspace,'threads',thread.id);
  } catch (error) { warning = error.message; }
  res.set('Content-Security-Policy',originalPolicy);
  res.type('html').send(await originalView(thread,workspace.getOriginal(thread.id),warning,inbox,provider));
});
app.post('/api/threads/:id/open-webmail', async (req,res) => {
  if(req.mailbox.provider!=='mailplug') throw Error('원본 메일로 이동 링크를 사용해 주세요.');
  const {workspace,ensureOriginal} = req.mailbox;
  const thread = lookup(workspace,'threads',req.params.id);
  await ensureOriginal(thread);
  const source = workspace.getOriginal(thread.id);
  if (!source) throw Error('대조할 메일 원본을 가져올 수 없습니다.');
  const config = settings();
  const url = await webmail.openOriginal(config,thread,source,webmailMessageUrl(thread.sourceUrl,config.webmailUrl));
  workspace.put('threads',{...lookup(workspace,'threads',thread.id),sourceUrl:url});
  emit();
  res.json({opened:true});
});
app.get('/api/threads/:id/attachments/:index', async (req,res) => {
  const {workspace} = req.mailbox;
  const thread = lookup(workspace,'threads',req.params.id);
  await sendMailAttachment(req,res,workspace.getOriginal(thread.id));
});
app.get('/api/sent/:id/attachments/:index', async (req,res) => {
  const {workspace} = req.mailbox;
  const mail = lookup(workspace,'sent',req.params.id);
  await sendMailAttachment(req,res,workspace.getOriginal('sent:'+mail.id));
});
app.patch('/api/threads/:id',(req,res)=>{const t=lookup(req.mailbox.workspace,'threads',req.params.id);if(req.body.state){if(!['open','waiting','done','on_hold'].includes(req.body.state))throw Error('잘못된 상태입니다.');t.state=req.body.state;delete t.snoozeUntil;}if(req.body.category){if(!['회신 필요','작업 요청','참고','공지·뉴스레터','스팸성'].includes(req.body.category))throw Error('잘못된 분류입니다.');if(t.category!==req.body.category)req.mailbox.workspace.put('feedback',{threadId:t.id,from:t.category,to:req.body.category,at:new Date().toISOString()});t.category=req.body.category;t.classificationPending=false;}if(req.body.snoozeHours){const h=Number(req.body.snoozeHours);if(![1,24,168].includes(h))throw Error('스누즈 시간을 확인해 주세요.');t.snoozeUntil=new Date(Date.now()+h*3600000).toISOString();t.state='on_hold';}res.json(req.mailbox.workspace.put('threads',t));emit();});
app.post('/api/threads/:id/reanalyze',async(req,res)=>{const t=lookup(req.mailbox.workspace,'threads',req.params.id);const config=taskConfig(settings(req.mailbox.workspace),'other');const summary=await ai.text(config,'이 스레드의 현재 상태, 합의 사항, 미해결 질문, 다음 행동을 간결한 한국어로 정리하세요. 본문 근거를 인용하고 불확실한 기한은 추정으로 표시하세요.',{subject:t.subject,body:t.body,history:t.history});req.mailbox.workspace.put('audit',{threadId:t.id,provider:config.provider,model:config.model,at:new Date().toISOString(),task:'재분석'});res.json(req.mailbox.workspace.put('threads',{...lookup(req.mailbox.workspace,'threads',t.id),summary,analysis:config.model}));emit();});
app.post('/api/todos/analyze',async(req,res)=>{
  let processed=0,added=0;
  for (const box of workBoxes()) {
    const result=await box.todoAnalysis.analyze(settings(box.workspace));
    processed+=result.processed;added+=result.added;
  }
  res.json({processed,added});
});
app.post('/api/threads/:id/schedule',async(req,res)=>{
  const {workspace}=req.mailbox, thread=lookup(workspace,'threads',req.params.id);
  const mode=req.body?.mode;
  if (!['manual','ai'].includes(mode)) throw Error('일정 등록 방법을 선택해 주세요.');
  const event=mode==='ai'?await inferSchedule(ai,settings(),{...thread,referenceDate:new Date(thread.receivedAt)}):req.body;
  res.json(registerSchedule(workspace,thread,event,mode));
  emit();
});
app.post('/api/calendar/events',async(req,res)=>{
  const {workspace}=req.mailbox,input=req.body;
  if (!['ai','manual'].includes(input?.mode)) throw Error('일정 등록 방법을 확인해 주세요.');
  let event=input,originalText;
  if (input.mode==='ai') {
    originalText=text(input.prompt,5000);
    if (!validDate(input.selectedDate)) throw Error('캘린더에서 날짜를 선택해 주세요.');
    event=await inferSchedule(ai,settings(),{body:originalText,referenceDate:new Date(),selectedDate:input.selectedDate});
    event={...event,description:originalText,calendarUrl:''};
  }
  res.json(registerSchedule(workspace,null,event,input.mode,originalText));emit();
});
app.get('/api/calendar/todos/:id/original',(req,res)=>{
  const todo=lookup(req.mailbox.workspace,'todos',req.params.id);
  if (!todo.originalText) throw Object.assign(Error('연결된 원문이 없습니다.'),{status:404});
  res.type('text/plain').send(todo.originalText);
});
app.delete('/api/calendar/todos/:id',(req,res)=>{
  const ws=req.mailbox.workspace,t=lookup(ws,'todos',req.params.id);
  if (t.source==='calendar') ws.remove('todos',t.id);
  else ws.put('todos',{...t,calendarHidden:true,scheduleEdited:true,due:'',time:'',...(t.source==='mail-schedule'?{status:'dismissed'}:{})});
  res.json({ok:true});emit();
});
app.all('/api/calendar/replies/:id/:slot',(req,res)=>{
  const {workspace}=req.mailbox,{id,slot}=req.params;
  if (!['due','followUp'].includes(slot) || !['PATCH','DELETE'].includes(req.method)) return res.sendStatus(404);
  const mail=lookup(workspace,'sent',id);
  const change=req.method==='DELETE'?{...mail.calendarEntries?.[slot],hidden:true}:calendarFields(req.body,true);
  if (slot==='followUp' && change.due) {mail.followUp=change.due;delete change.due;}
  workspace.put('sent',{...mail,calendarEntries:{...mail.calendarEntries,[slot]:change}});
  res.json({ok:true});emit();
});
app.get('/api/sent/:id/open',async(req,res)=>{
  const mail=lookup(req.mailbox.workspace,'sent',req.params.id);
  const url=webmailMessageUrl(mail.sourceUrl,settings().webmailUrl);
  if (url && req.query.local !== '1') return res.redirect(url);
  let source, warning;
  try { source = await req.mailbox.sentSource(mail); }
  catch (error) { warning = error.message; }
  const {account,provider} = req.mailbox;
  const inbox = provider==='mailplug' ? settings().webmailUrl : mailProviders[provider].web;
  res.set({'Cache-Control':'no-store','Referrer-Policy':'no-referrer','Content-Security-Policy':originalPolicy});
  res.type('html').send(await originalView({...mail,email:account},source,warning,inbox,provider));
});
app.post('/api/waiting/refresh',async(req,res)=>res.json(await req.mailbox.waiting.refresh(settings(),req.body?.connect===true)));
app.delete('/api/waiting',(req,res)=>{req.mailbox.waiting.updateStatus(req.body?.ids,'dismissed');res.json({ok:true});});
app.patch('/api/waiting',(req,res)=>{req.mailbox.waiting.updateStatus(req.body?.ids,req.body?.status);res.json({ok:true});});
app.post('/api/sent/sync',async(req,res)=>{
  const sender=requireSender();resumeImports();
  await sender.waiting.syncSent(settings(sender.workspace));
  if (sender.waiting.state.sourceError) throw Error(sender.waiting.state.sourceError);
  res.json({lastAt:sender.waiting.state.lastAt});
});
app.get('/api/sent/:id',async(req,res)=>{
  const mail = lookup(req.mailbox.workspace,'sent',req.params.id);
  const {subject,body,recipients,sentAt} = mail;
  let preview;
  try {
    const source = await req.mailbox.sentSource(mail);
    if (source) preview = mailPreview(await parseOriginal(source),'/api/sent/'+encodeURIComponent(mail.id));
    else if (/cid:/i.test(body)) preview = {warning:'사진을 표시하려면 메일 원본이 필요합니다.'};
  } catch (error) {
    preview = {warning:'메일 원본을 불러오지 못했습니다. '+error.message};
  }
  res.set('Cache-Control','no-store').json({subject,body,recipients,sentAt,...preview});
});
app.patch('/api/waiting/:id',(req,res)=>{
  const {workspace}=req.mailbox, mail=lookup(workspace,'sent',req.params.id), date=req.body?.followUp;
  if (date!=='' && !validDate(date)) throw Error('확인 예정일을 확인해 주세요.');
  if (mail.calendarEntries?.followUp?.hidden) delete mail.calendarEntries.followUp;
  workspace.put('sent',{...mail,followUp:date});res.json({followUp:date});emit();
});
function scheduleChanges(input) {
  const changes={};
  if (input.due!==undefined) {
    if (input.due!=='' && !validDate(input.due)) throw Error('일정 날짜를 확인해 주세요.');
    changes.due=input.due; changes.scheduleEdited=true;changes.calendarHidden=false;
  }
  if (input.kind!==undefined) {
    if (!['task','meeting'].includes(input.kind)) throw Error('일정 종류를 확인해 주세요.');
    changes.kind=input.kind;
  }
  if (input.time!==undefined) {
    if (input.time!=='' && !validTime(input.time)) throw Error('일정 시간을 확인해 주세요.');
    changes.time=input.time;
  }
  return changes;
}
app.post('/api/todos',(req,res)=>{
  const t=req.body,{workspace}=t.threadId?owner(receiveBoxes(),'threads',t.threadId):req.mailbox;
  let todo;
  workspace.transaction(()=>{
    const thread=t.threadId?lookup(workspace,'threads',t.threadId):null;
    todo=workspace.put('todos',{text:text(t.text,1000),status:'open',section:todoPeriod(t.section),tag:t.tag||'',threadId:thread?.id||null,...scheduleChanges(t)});
    if(thread)recordTodoAnalysis(workspace,thread);
  });
  res.json(todo);emit();
});
app.patch('/api/todos/:id',(req,res)=>{
  const ws=req.mailbox.workspace, t=lookup(ws,'todos',req.params.id);
  const {section,status,completeThread}=req.body;
  const changes=scheduleChanges(req.body);
  if (req.body.text!==undefined) changes.text=text(req.body.text,1000);
  if (req.body.calendarUrl!==undefined) changes.calendarUrl=calendarSourceUrl(req.body.calendarUrl);
  if (req.body.description!==undefined) {
    if (typeof req.body.description!=='string' || req.body.description.length>5000) throw Error('메모는 5,000자 이내로 입력해 주세요.');
    changes.description=req.body.description.trim();
  }
  if(section===undefined && status===undefined && !Object.keys(changes).length)throw Error('변경할 항목을 확인해 주세요.');
  if(section!==undefined && !periods.includes(section))throw Error('할 일 기간을 확인해 주세요.');
  if(status!==undefined && !['suggested','open','done','dismissed'].includes(status))throw Error('잘못된 상태입니다.');
  ws.transaction(()=>{
    Object.assign(t,changes);
    if(section!==undefined)t.section=section;
    if(status!==undefined){
      if(status==='done' && t.status!=='done')t.completedAt=new Date().toISOString();
      if(status!=='done')delete t.completedAt;
      t.status=status;
      if(status==='done' && completeThread && t.threadId)ws.put('threads',{...lookup(ws,'threads',t.threadId),state:'done'});
    }
    ws.put('todos',t);
  });
  res.json(t);emit();
});
const checklistMarkdown=()=>markdown(workBoxes().flatMap(b=>checklistTodos(b.workspace.list('todos'),b.workspace.list('threads'))));
app.get('/api/todos/markdown',(req,res)=>res.json({markdown:checklistMarkdown()}));
app.get('/api/export',(req,res)=>res.type('text/markdown').attachment('MMS-todos.md').send(checklistMarkdown()));
app.post('/api/notes',(req,res)=>{res.json(store.put('notes',{title:text(req.body.title,200),body:req.body.body||'',versions:[],updatedAt:new Date().toISOString()}));emit();});
app.delete('/api/notes/:id',(req,res)=>{
  lookup(store,'notes',req.params.id);
  store.remove('notes',req.params.id);
  res.json({ok:true});
  emit();
});
app.put('/api/notes/:id',(req,res)=>{const n=lookup(store,'notes',req.params.id);if(typeof req.body.body!=='string')throw Error('메모 내용을 확인해 주세요.');if(n.body!==req.body.body)n.versions=[{body:n.body,at:n.updatedAt},...(n.versions||[])].slice(0,20);n.body=req.body.body;n.title=text(req.body.title,200);n.updatedAt=new Date().toISOString();res.json(store.put('notes',n));emit();});
app.post('/api/drafts/generate',async(req,res)=>{
  const {workspace,account}=accounts.list.length?requireSender():req.mailbox, prompt=text(req.body.prompt,4000);
  const source=req.body.threadId && owner(receiveBoxes(),'threads',req.body.threadId);
  const thread=source && source.workspace.get('threads',req.body.threadId);
  const reply=thread?replyDraftFields(await replySource(source.workspace,thread),source.account,account):{to:'',cc:''};
  const content=await draftContent({ai,config:settings(workspace),prompt,thread,tone:req.body.tone,language:req.body.language});
  if (res.destroyed) return;
  res.json(workspace.put('drafts',{...content,...reply,threadId:thread?.id,prompt,status:'local',
    sourceUrl:thread?.sourceUrl,updatedAt:new Date().toISOString()}));emit();
});
app.post('/api/drafts/:id/translate',async(req,res)=>{
  const {workspace}=req.mailbox;
  lookup(workspace,'drafts',req.params.id);
  res.json(await translateDraft({ai,config:settings(workspace),language:req.body.language,
    subject:text(req.body.subject),body:text(req.body.body)}));
});
app.delete('/api/drafts/:id',(req,res)=>{
  const ws=req.mailbox.workspace,draft=ws.get('drafts',req.params.id);
  if (['sending','preparing_transfer','saving_remote'].includes(draft?.status)) throw Object.assign(Error('처리 중인 초안입니다.'),{status:409});
  ws.remove('drafts',req.params.id);res.json({ok:true});emit();
});
app.put('/api/drafts/:id',(req,res)=>{
  const {workspace}=req.mailbox,draft=lookup(workspace,'drafts',req.params.id);
  if (['sent','sending','send_unknown','preparing_transfer','saving_remote','save_unknown'].includes(draft.status))
    throw Object.assign(Error('현재 상태에서는 초안을 수정할 수 없습니다.'),{status:409});
  if (draft.status==='saved') throw Error('이미 웹메일에 저장된 초안입니다.');
  if(req.body.updatedAt!==undefined && req.body.updatedAt!==draft.updatedAt)
    throw Object.assign(Error('초안이 변경되었습니다. 다시 열어 확인해 주세요.'),{status:409});
  const recipients=draftRecipients(req.body.to,req.body.cc ?? draft.cc);
  if (draft.originalQuote && typeof req.body.includeOriginal==='boolean') draft.includeOriginal=req.body.includeOriginal;
  res.json(workspace.put('drafts',{...draft,...recipients,subject:text(req.body.subject),body:text(req.body.body),
    updatedAt:new Date().toISOString(),sendError:null}));
  emit();
});
// Older clients must not interpret a draft save as a successful delivery.
app.post('/api/drafts/:id/send',(req,res)=>res.status(410).json({error:'웹메일 임시보관함에서 받는 사람과 내용을 확인한 뒤 보내기를 눌러 주세요.'}));
app.post('/api/mail/draft-login',async(req,res)=>{
  const sender=requireSender();
  if(switching || sender.provider!=='mailplug' || req.body?.from!==sender.account) throw Error('현재 Mailplug 발신 계정을 확인해 주세요.');
  res.set('Cache-Control','no-store').json(await webmail.startDraftLogin(settings(),sender.account));
});
app.get('/api/mail/draft-login',(req,res)=>{
  const sender=requireSender(),state=webmail.draftLoginState();
  res.set('Cache-Control','no-store').json(state.account===sender.account?state:{phase:'idle'});
});
app.post('/api/drafts/:id/mailplug-file',async(req,res)=>{
  const mailbox=requireSender();
  if (switching || mailbox.provider!=='mailplug') throw Error('Mailplug 발신 계정을 확인해 주세요.');
  const draft=reviewedDraft(mailbox,req.params.id,req.body);
  if (draft.status==='local') {mailbox.workspace.put('drafts',draft);emit();}
  const file=await mailplugDraftFile(mailbox.account,{...draft,body:draftBodyWithOriginal(draft)});
  res.set('Cache-Control','no-store').json({name:file.name,base64:file.bytes.toString('base64')});
});
app.post('/api/drafts/:id/save',async(req,res)=>{
  const mailbox=requireSender(),config=settings();
  if (switching) throw Error('메일 계정 연결이 끝난 뒤 다시 시도해 주세요.');
  const {provider,account}=mailbox;
  const onSaved=()=>mailbox.waiting.afterDraft(config).catch(()=>{});
  if(provider==='mailplug'){
    return res.json(await saveMailplugImapDraft(mailbox,req.params.id,req.body,config.webmailUrl,emit,onSaved));
  }
  const save=(draft,start)=>mailbox.access.imap(c=>appendDraft(c,provider,account,draft,start));
  res.json(await transferDraft(mailbox,req.params.id,req.body,save,emit,onSaved));
});
function backgroundBusy() {
  return [...contexts.values()].some(box=>box.sync.state.running || box.sync.state.classifying ||
    box.waiting.state.running || box.waiting.state.collecting || box.todoAnalysis.state.running);
}
const inspectUpdates = registerUpdates(app, dataDirectory, shutdown);
const optimizing = registerStorage(app,dataDirectory,store.db,inspectUpdates,
  () => activeRequests>1 || backgroundBusy() || switching || webmail.status().busy);
app.put('/api/settings',(req,res)=>{
  const before=settings(), next=parseSettings(before,req.body);
  for (const [provider,effort] of Object.entries(req.body.aiEfforts || {})) {
    if (effort==='auto') continue;
    const id=next[provider+'Model'];
    const choices=modelChoices(provider,modelCatalogs(next)[provider],id);
    if (!choices.some(m=>m.efforts.includes(effort) && (m.variants?m.variants[effort]===id:m.id===id))) throw Error('이 모델에서 지원하는 추론 강도를 선택해 주세요.');
  }
  if(before.strataBaseUrl!==next.strataBaseUrl)localHealth={connected:false,error:null,checkedAt:null};
  req.mailbox.workspace.transaction(()=>{
    const {workspace,account}=req.mailbox;
    const {signature,...sharedSettings}=next;
    const profile=workspace.get('meta','profile') || {id:'profile'};
    if (account && req.body.name!==undefined) profile.name=next.name;
    if (req.body.signature!==undefined) profile.signature=signature;
    if ((account && req.body.name!==undefined) || req.body.signature!==undefined) workspace.put('meta',profile);
    if (account) sharedSettings.name=store.get('settings','main').name;
    store.put('settings',sharedSettings);
  });
  res.json(settings());emit();
});
app.post('/api/connections/:provider',async(req,res)=>{if(req.params.provider!=='discord')throw Error('메일은 POP3 로그인, OpenAI는 OAuth로 연결해 주세요. API Key 연결은 지원하지 않습니다.');await discord.connect(text(req.body.key,2000));res.json({ok:true});emit();});
app.delete('/api/connections/:provider',async(req,res)=>{let result={ok:true};if(req.params.provider==='openai')result=await oauth.disconnect();else if(req.params.provider==='mail'){await disconnectMail(mailbox.account);}else if(req.params.provider==='discord')await discord.disconnect();else if(req.params.provider==='strata'){await vault.set('strata',null);localHealth={connected:false,error:null,checkedAt:null};}else throw Error('지원하지 않는 연결입니다.');res.json(result);emit();});
app.post('/api/mail/sync',async(req,res)=>{
  if(switching)throw Error('메일 로그인 중입니다.');
  const boxes=receiveBoxes().filter(b=>b.account);
  if(!boxes.length) throw Error('수신할 계정을 선택해 주세요.');
  resumeImports();
  const results=await Promise.allSettled(boxes.map(b=>b.sync.synchronize()));
  const storageFailure=results.find(r=>r.status==='rejected' && (isStorageFull(r.reason) || r.reason.code==='storage_low'));
  if (storageFailure) throw storageFailure.reason;
  const errors=results.flatMap((r,i)=>r.status==='rejected'?[boxes[i].account+' · '+r.reason.message]:[]);
  if(errors.length) throw Error(errors.join(' / '));
  res.json(results[0].value);
});
app.post('/api/notify/discord/test',async(req,res)=>{await discord.send('알림 연결이 정상입니다. 미처리 메일 리마인드를 이 채널에서 확인하세요.');res.json({ok:true});});
app.post('/api/reset/:scope',async(req,res)=>{
  const {scope}=req.params;
  if (!['mail','work','accounts'].includes(scope) || req.body?.confirm!==scope) throw Error('초기화할 데이터를 확인해 주세요.');
  if (backgroundBusy() || activeRequests || switching || webmail.status().busy) return res.status(409).json({error:'진행 중인 작업이 끝난 뒤 초기화를 다시 시도해 주세요.'});
  resetting=true;
  try {
    if (scope==='accounts') {
      await webmail.resetProfile();
      oauth.clearSession();
      vault.clearSession();
    }
    mailbox.workspace.transaction(()=>{
      if(scope!=='accounts') {
        store.resetMail(scope==='work');
        store.put('meta',{id:'imports-paused'});
      } else {
        store.resetAccounts();
        seed(store);
        migrateSettings(store);
      }
    });
    if(scope!=='accounts') importsPaused=true;
    else {
      accounts=mailAccounts(store);
      localHealth={connected:false,error:null,checkedAt:null};
      settingsRevision++;
    }
    contexts.clear();
    mailbox=primary();
    res.json({ok:true});
  } finally { resetting=false; emit(); }
});
app.use('/api',(err,req,res,next)=>{
  if (err.code==='storage_low') return res.status(507).json({code:err.code,error:err.message});
  if (isStorageFull(err)) {
    const operation=req.method==='DELETE' && req.path.startsWith('/drafts/')
      ? '초안을 삭제하지 못했습니다. 삭제할 때도 임시 공간이 필요합니다. ' : '';
    return res.status(507).json({code:'storage_full',error:operation+storageMessage(dataDirectory)});
  }
  res.status(err.status||400).json({error:err.message||'요청을 처리하지 못했습니다.'});
});
app.use('/api',(req,res)=>res.status(404).json({error:'API를 찾을 수 없습니다.'}));
if (process.argv.includes('--production') || process.env.NODE_ENV === 'production') {
  const dist = fileURLToPath(new URL('../dist/', import.meta.url));
  // npm gives every packaged index.html the same mtime. Generate the ETag from the HTML bytes.
  const index = await readFile(resolve(dist, 'index.html'));
  const sendIndex = (_req,res) => res.set('Cache-Control','no-store').type('html').send(index);
  app.get(['/', '/index.html'], sendIndex);
  app.use(express.static(dist, {index:false}));
  app.use('/assets', (_req,res) => res.set('Cache-Control','no-store').sendStatus(404));
  app.get('/{*path}', sendIndex);
} else {
  const {createServer} = await import('vite');
  const vite = await createServer({server:{middlewareMode:true,fs:{deny:['**/key.txt','**/data/**','.env','.env.*','*.{crt,pem}','**/.git/**']}},appType:'spa'});
  app.use(vite.middlewares);
}
function pollMail() {
  if (switching || resetting || optimizing() || importsPaused) return;
  for (const box of receiveBoxes()) {
    for (const t of box.workspace.list('threads')) if (t.state==='on_hold' && t.snoozeUntil && new Date(t.snoozeUntil)<=new Date()) {
      try { box.workspace.put('threads',{...t,state:'open',snoozeUntil:null});emit(); }
      catch (error) {
        if (!isStorageFull(error)) throw error;
        box.sync.state.error=storageMessage(dataDirectory);
        break;
      }
    }
    box.sync.tick({scheduled:true}).catch(()=>{});
  }
  if (accounts.sender && vault.get('mail:'+accounts.sender)?.password)
    mailbox.waiting.tick(settings(),{scheduled:true})?.catch(()=>{});
}
setInterval(pollMail,mailPollMs).unref();
setInterval(()=>{
  if (switching || resetting || optimizing() || importsPaused) return;
  for (const box of workBoxes()) if (box.account) box.todoAnalysis.tick();
},30000).unref();
const server=app.listen(port,'127.0.0.1',()=>{
  recoverDraftTransfers(store.db);
  // Refresh a CLI connection on restart only after this workspace has requested its models.
  const providers=['claude','gemini'].filter(p => store.get('meta','ai-models-'+p));
  for (const provider of providers) {
    native.check(provider).then(models=>store.put('meta',{id:'ai-models-'+provider,models})).catch(()=>{}).finally(emit);
  }
  process.send?.({type:'ready',version:manifest.version});
  console.log(`MMS ready at http://127.0.0.1:${port}`);
  pollMail();
});
let shuttingDown=false;
async function shutdown(){if(shuttingDown)return;shuttingDown=true;server.close();for(const response of events)response.end();await webmail.close();store.db.close();process.exit(0);}
process.on('SIGINT',()=>shutdown());process.on('SIGTERM',()=>shutdown());
