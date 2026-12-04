import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { generateKeyPair, SignJWT, jwtVerify } from 'jose';
import { createHash } from 'node:crypto';
import { createStore, seed } from '../server/store.js';
import { createVault } from '../server/vault.js';
import { createOAuth, requiredScope } from '../server/oauth.js';
import { createAI, readResponseStream } from '../server/ai.js';
import { defaults, localBaseUrl, mailUrl, migrateSettings, parseSettings } from '../server/settings.js';
import { createBrowserMail } from '../server/browser-mail.js';
import { chromium } from 'playwright';

const memoryVault = () => { const entries = new Map(); return { persistent: false, get: k => entries.get(k), async set(k,v) { if (v === null) entries.delete(k); else entries.set(k,v); } }; };
function storeFixture() { const store = createStore(mkdtempSync(join(tmpdir(), 'mms-connections-'))); seed(store); migrateSettings(store); return store; }

test('settings migrate once, preserve edits and reject external local-server addresses', () => {
  const store = storeFixture();
  try {
    assert.equal(store.get('settings','main').provider, 'strata');
    const settings = parseSettings(store.get('settings','main'), { provider: 'openai', openaiModel: 'account-model' });
    store.put('settings', {...settings,pollMinutes:3}); migrateSettings(store);
    assert.equal(store.get('settings','main').pollMinutes,0.5);
    assert.equal(store.get('settings','main').model, 'account-model');
    assert.equal(localBaseUrl('http://10.0.0.1:8080/'), 'http://10.0.0.1:8080/v1');
    assert.throws(() => localBaseUrl('https://external.example/v1'));
    assert.throws(() => localBaseUrl('https://192.168.attacker.example/v1'));
    assert.throws(() => localBaseUrl('http://10.0.0.1@external.example/v1'));
    assert.throws(() => mailUrl('https://notmailplug.com/mail/inbox'));
    assert.throws(() => parseSettings(settings, { quietEnd: 25 }));
    assert.throws(() => parseSettings(settings, { provider: 'unknown' }));
  } finally { store.db.close(); }
});

test('OAuth verifies signed ID token, state, nonce, scope and rotates tokens once for concurrent refresh', async () => {
  const store = storeFixture(), vault = memoryVault();
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  let nonce, challenge, refreshes = 0;
  const oauth = createOAuth({ store, vault, port: 3137,
    verify: (token, options) => jwtVerify(token, publicKey, options),
    fetcher: async (url, options) => {
      if (url.endsWith('/revoke')) return new Response('', { status: 200 });
      const form = options.body;
      assert.equal(form.get('resource'), 'https://api.openai.com/v1');
      if (form.get('grant_type') === 'refresh_token') { refreshes++; return Response.json({ access_token: 'renewed', refresh_token: 'rotated', token_type: 'Bearer', expires_in: 3600 }); }
      assert.equal(form.get('redirect_uri'), 'http://127.0.0.1:3137/auth/callback');
      assert.equal(createHash('sha256').update(form.get('code_verifier')).digest('base64url'), challenge);
      const idToken = await new SignJWT({ nonce, email: 'test@example.com' }).setProtectedHeader({ alg: 'RS256' }).setSubject('person').setAudience('issued-client').setIssuer('https://auth.openai.com').setExpirationTime('5m').sign(privateKey);
      return Response.json({ access_token: 'access', refresh_token: 'refresh', id_token: idToken, token_type: 'Bearer', expires_in: 3600, scope: requiredScope });
    },
  });
  try {
    const start = new URL(oauth.begin().url); nonce = start.searchParams.get('nonce'); challenge = start.searchParams.get('code_challenge');
    assert.equal(start.searchParams.get('client_id'), 'dynamic_agent_client');
    assert.equal(start.searchParams.get('code_challenge_method'), 'S256');
    await assert.rejects(() => oauth.callback({ state: 'wrong', code: 'code', client_id: 'issued-client' }), /state/);
    const redirect = new URL(start.searchParams.get('redirect_uri'));
    redirect.search = new URLSearchParams({ state:start.searchParams.get('state'), code:'code', client_id:'issued-client' });
    for (const incorrect of [null, 'code', redirect.href.replace('127.0.0.1','localhost'), redirect.href.replace(':3137',':9999'),
      redirect.href.replace('/auth/callback','/callback'), redirect.href.replace('127.0.0.1','user@127.0.0.1'),
      redirect.href+'#fragment', redirect.href+'&state=other', redirect.href+'&code=second']) {
      await assert.rejects(()=>oauth.completeRedirect(incorrect));
      assert.ok(oauth.status().pendingUntil);
    }
    await oauth.completeRedirect(redirect.href);
    assert.equal(oauth.status().pendingUntil,null);
    await assert.rejects(()=>oauth.completeRedirect(redirect.href),/state/);
    assert.equal(oauth.status().connected, true); assert.equal(oauth.status().email, 'test@example.com');
    assert.equal(await oauth.accessToken(), 'access');
    await vault.set('openai', { ...vault.get('openai'), expiresAt: 0 });
    assert.deepEqual(await Promise.all([oauth.accessToken(), oauth.accessToken()]), ['renewed','renewed']);
    assert.equal(refreshes, 1); assert.equal(vault.get('openai').refreshToken, 'rotated');
    const again = new URL(oauth.begin().url); assert.equal(again.searchParams.get('client_id'), 'issued-client');
    assert.ok(again.searchParams.get('id_token_hint'));
    assert.equal((await oauth.disconnect()).revoked, true); assert.equal(oauth.status().connected, false);
    await assert.rejects(() => oauth.callback({ state: again.searchParams.get('state'), code: 'code' }));
  } finally { store.db.close(); }
});

test('manual and automatic callbacks share expiry, cancellation, and one-time state', async t => {
  const store=storeFixture(), vault=memoryVault();
  const oauth=createOAuth({store,vault,port:4317,fetcher:()=>assert.fail('No exchange expected')});
  t.after(()=>store.db.close());
  const start=()=>{
    const {url,expiresAt}=oauth.begin();
    const auth=new URL(url), callback=new URL(auth.searchParams.get('redirect_uri'));
    callback.search=new URLSearchParams({state:auth.searchParams.get('state'),error:'access_denied'});
    return {callback,expiresAt};
  };
  const old=start(), current=start();
  await assert.rejects(()=>oauth.completeRedirect(old.callback.href),/state/);
  await assert.rejects(()=>oauth.completeRedirect(current.callback.href),/취소/);
  await assert.rejects(()=>oauth.callback(Object.fromEntries(current.callback.searchParams)),/state/);
  const expired=start();
  t.mock.method(Date,'now',()=>Date.parse(expired.expiresAt)+1);
  await assert.rejects(()=>oauth.completeRedirect(expired.callback.href),/만료/);
  assert.equal(oauth.status().pendingUntil,null);
  assert.equal(vault.get('openai'),undefined);
});

test('OAuth refuses nonce mismatch and identity-only authorization', async () => {
  for (const kind of ['nonce','scope']) {
    const store = storeFixture(), vault = memoryVault(); let nonce;
    const oauth = createOAuth({ store, vault, port: 3137,
      verify: async () => ({ payload: { nonce: kind === 'nonce' ? 'invalid' : nonce, sub: 'person' } }),
      fetcher: async () => Response.json({ access_token: 'secret', token_type: 'Bearer', expires_in: 3600, id_token: 'id', scope: kind === 'scope' ? 'openid email' : requiredScope }),
    });
    try {
      const u = new URL(oauth.begin().url); nonce = u.searchParams.get('nonce');
      await assert.rejects(() => oauth.callback({ state: u.searchParams.get('state'), code:'code', client_id:'issued' }));
      assert.equal(oauth.status().connected, false); assert.equal(vault.get('openai'), undefined);
    } finally { store.db.close(); }
  }
});

test('a fresh login supersedes an exchange already in flight', async () => {
  const store=storeFixture(), vault=memoryVault();
  let release, nonce;
  const token=new Promise(resolve=>{release=resolve;});
  const oauth=createOAuth({store,vault,port:4317,fetcher:()=>token,verify:async()=>({payload:{sub:'fixture',nonce}})});
  try {
    const first=new URL(oauth.begin().url);
    nonce=first.searchParams.get('nonce');
    const query={state:first.searchParams.get('state'),code:'test',client_id:'issued'};
    const inFlight=oauth.callback(query);
    await assert.rejects(()=>oauth.callback(query),/state/);
    const current=oauth.begin();
    release(Response.json({access_token:'unused',id_token:'fixture',token_type:'Bearer',scope:requiredScope,expires_in:3600}));
    await assert.rejects(()=>inFlight,/취소/);
    assert.equal(oauth.status().pendingUntil,current.expiresAt);
    assert.equal(oauth.status().error,null);
    assert.equal(vault.get('openai'),undefined);
  } finally { store.db.close(); }
});

test('Strata uses real local HTTP models and chat endpoints with server-bound authorization', async () => {
  const calls = [];
  const server = createServer(async (req, res) => {
    let body = ''; for await (const part of req) body += part;
    calls.push({ path: req.url, authorization: req.headers.authorization, body: body && JSON.parse(body) });
    res.setHeader('Content-Type','application/json');
    res.end(JSON.stringify(req.url === '/v1/models' ? { data: [{ id: 'local-model' }] } : { choices: [{ message: { content: '로컬 응답' } }] }));
  });
  await new Promise(r => server.listen(0,'127.0.0.1',r));
  const base = `http://127.0.0.1:${server.address().port}/v1`, vault = memoryVault();
  await vault.set('strata',{ token: 'local-only', baseUrl: base });
  const ai = createAI({ vault, oauth: { status: () => ({ connected:false }) } });
  const s = { ...defaults, strataBaseUrl: base, strataModel: 'local-model' };
  try {
    assert.deepEqual(await ai.models(s), [{ id:'local-model', name:'local-model' }]);
    assert.equal(await ai.text(s,'요약하세요',{ body:'확인 부탁드립니다.' }), '로컬 응답');
    assert.equal(calls[1].path, '/v1/chat/completions'); assert.equal(calls[1].authorization, 'Bearer local-only');
    assert.equal(calls[1].body.messages[1].role, 'user');
    assert.equal(calls[1].body.model, 'local-model');
    const denied = createAI({ vault, oauth:{}, fetcher:async()=>new Response('',{status:401}) });
    await assert.rejects(() => denied.models(s), /인증/);
    const noLeak = createAI({ vault, oauth:{}, fetcher:async(url, options)=>{ assert.equal(options.headers.Authorization, undefined); return Response.json({data:[{id:'model'}]}); } });
    await noLeak.models({...s,strataBaseUrl:'http://127.0.0.1:12345/v1'});
  } finally { await new Promise(r=>server.close(r)); }
});

test('Responses stream requires terminal success and handles arbitrary UTF-8 chunk boundaries', async () => {
  const events = 'data: '+JSON.stringify({type:'response.output_text.delta',delta:'연결'})+'\r\n\r\ndata: '+JSON.stringify({type:'response.completed'})+'\r\n\r\n';
  const bytes = new TextEncoder().encode(events);
  const response = new Response(new ReadableStream({ start(c) { for (let i=0;i<bytes.length;i+=3) c.enqueue(bytes.slice(i,i+3));c.close(); } }));
  assert.equal(await readResponseStream(response), '연결');
  await assert.rejects(() => readResponseStream(new Response('data: {"type":"response.output_text.delta","delta":"partial"}\n\n')));
  await assert.rejects(() => readResponseStream(new Response('data: {"type":"response.failed"}\n\n')));
});

test('Windows DPAPI protects persisted tokens and supports queued writes', { skip:process.platform !== 'win32' }, async () => {
  const dir = mkdtempSync(join(tmpdir(),'mms-vault-'));
  let store=createStore(dir);
  const vault = createVault(dir,store);
  await Promise.all([vault.set('openai',{token:'secret-value'}),vault.set('strata',{token:'another-value'})]);
  store.db.close();
  assert.ok(!readFileSync(join(dir,'accounts.sqlite')).includes(Buffer.from('secret-value')));
  store=createStore(dir);
  const restored = createVault(dir,store); assert.equal(restored.get('openai').token,'secret-value');assert.equal(restored.get('strata').token,'another-value');
  await restored.set('openai',null); assert.equal(restored.get('openai'),null);
  store.db.close();
});

test('browser connector reads a controlled mail page, deduplicates imports and requires login', async () => {
  const store = storeFixture();
  let redirectToLogin = false, launchedContext;
  // No live account is used. Route browser traffic to a fixture with the same URL contract.
  const launcher = { async launchPersistentContext(dir, options) {
    assert.equal(options.chromiumSandbox, false);
    assert.deepEqual(options.ignoreDefaultArgs, ['--enable-automation']);
    for (const flag of ['--no-sandbox', '--disable-setuid-sandbox', '--disable-blink-features=AutomationControlled']) assert.ok(options.args.includes(flag));
    const context = await chromium.launchPersistentContext(dir,{...options,headless:true,viewport:{width:1100,height:800}});
    launchedContext = context;
    await context.route('https://login.mailplug.com/**',route=>route.fulfill({contentType:'text/html',body:'<h1>Login</h1>'}));
    await context.route('https://gw.mailplug.com/**',route=>route.fulfill({contentType:'text/html; charset=utf-8',body:redirectToLogin ? '<script>setTimeout(()=>location.href="https://login.mailplug.com/",10)</script>' : route.request().url().includes('/mail/read/1') ? '<article class="mail-body">검토 후 회신 부탁드립니다.</article>' : '<div data-mail-id="1"><a href="/mail/read/1"><span class="subject">테스트 메일</span></a><span class="sender">담당자 &lt;test@example.com&gt;</span><time>오늘</time></div>'}));
    return context;
  } };
  const connector = createBrowserMail(mkdtempSync(join(tmpdir(),'mms-browser-')),{launcher});
  try {
    assert.equal((await connector.open(defaults)).connected,true);
    assert.equal(await launchedContext.pages()[0].evaluate(() => navigator.webdriver), false);
    const extraPage = await launchedContext.newPage();
    assert.equal(await extraPage.evaluate(() => navigator.webdriver), false);
    await extraPage.close();
    assert.equal((await connector.collect(store,defaults)).added,1);
    assert.equal((await connector.collect(store,defaults)).added,0);
    const imported = store.list('threads').find(t=>t.source==='browser');
    assert.equal(imported.email,'test@example.com'); assert.match(imported.body,/회신/);
    redirectToLogin = true;
    assert.equal((await connector.open(defaults)).status,'login_required');
    await assert.rejects(()=>connector.collect(store,defaults), /로그인/);
    await connector.disconnect();assert.equal(connector.status().connected,false);
    await assert.rejects(()=>connector.collect(store,defaults));
  } finally { await connector.close();store.db.close(); }
});
