import { randomBytes, createHash, randomUUID } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify } from 'jose';
const issuer = 'https://auth.openai.com';
const resource = 'https://api.openai.com/v1';
const jwks = createRemoteJWKSet(new URL(issuer + '/.well-known/jwks.json'));
export const requiredScope = 'chatgpt.tokens.use.direct';
const scopes = 'openid profile email offline_access resource.invoke ' + requiredScope;
const random = () => randomBytes(32).toString('base64url');

export function createOAuth({ store, vault, port, fetcher = fetch, verify = (token, options) => jwtVerify(token, jwks, options) }) {
  let pending = null, refreshPromise = null, generation = 0, lastError = null;
  if (!store.get('meta', 'oauth-host')) store.put('meta', { id: 'oauth-host', value: 'urn:uuid:' + randomUUID() });
  const redirectUri = `http://127.0.0.1:${port}/auth/callback`;
  const credential = () => vault.get('openai');
  async function exchange(form) {
    const response = await fetcher(issuer + '/api/accounts/oauth/token', { method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ ...form, resource }), signal: AbortSignal.timeout(20000) });
    if (!response.ok) {
      const result=await response.json().catch(()=>null);
      throw Object.assign(Error(`OpenAI OAuth 인증에 실패했습니다 (${response.status}).`),{invalidGrant:result?.error==='invalid_grant'});
    }
    const token = await response.json();
    if (typeof token.access_token !== 'string' || token.token_type?.toLowerCase() !== 'bearer' || !Number.isFinite(token.expires_in) || token.expires_in <= 0) throw Error('OpenAI 토큰 응답이 올바르지 않습니다.');
    return token;
  }
  return {
    status() {
      const c = credential();
      const pendingUntil = pending && !pending.used && pending.expires > Date.now() ? new Date(pending.expires).toISOString() : null;
      return { connected: !!c?.scopes.includes(requiredScope), status: c ? 'connected' : pendingUntil ? 'pending' : 'disconnected', pendingUntil, email: c?.email || null, expiresAt: c?.expiresAt || null, error: lastError, persistent: vault.persistent };
    },
    begin() {
      if (!store.get('meta','oauth-host')) store.put('meta',{id:'oauth-host',value:'urn:uuid:'+randomUUID()});
      const registration = store.get('meta', 'oauth-registration');
      const clientId = registration?.clientId || 'dynamic_agent_client';
      pending = { state: random(), nonce: random(), verifier: random(), clientId, expires: Date.now() + 600000, used: false };
      const url = new URL(issuer + '/api/accounts/authorize');
      const values = { client_id: clientId, ext_agent_host_id: store.get('meta', 'oauth-host').value, response_type: 'code', redirect_uri: redirectUri, scope: scopes, resource, state: pending.state, nonce: pending.nonce, code_challenge_method: 'S256', code_challenge: createHash('sha256').update(pending.verifier).digest('base64url') };
      if (clientId === 'dynamic_agent_client') values.agent_name_hint = 'MMS My Mail Secretary';
      else if (credential()?.idToken) values.id_token_hint = credential().idToken;
      Object.entries(values).forEach(([k, v]) => url.searchParams.set(k, v));
      lastError = null;
      return { url: url.href, expiresAt: new Date(pending.expires).toISOString() };
    },
    async completeRedirect(value) {
      if (typeof value !== 'string' || value.length > 16384) throw Error('브라우저 주소창의 전체 콜백 URL을 입력해 주세요.');
      const raw = value.trim();
      let url;
      try { url = new URL(raw); } catch { throw Error('브라우저 주소창의 전체 콜백 URL을 입력해 주세요.'); }
      if (!raw.startsWith(redirectUri + '?') || raw.includes('#') || url.origin + url.pathname !== redirectUri) {
        throw Error('이 MMS에서 시작한 ChatGPT 로그인의 콜백 주소를 확인해 주세요.');
      }
      const query = {};
      for (const key of ['state', 'code', 'client_id', 'error']) {
        const values = url.searchParams.getAll(key);
        if (values.length > 1) throw Error('중복된 인증 매개변수가 있습니다. 전체 콜백 URL을 다시 복사해 주세요.');
        if (values.length) query[key] = values[0];
      }
      await this.callback(query);
    },
    async callback(query) {
      if (!pending || pending.used || typeof query.state !== 'string' || query.state !== pending.state || Date.now() >= pending.expires) throw Error('로그인 요청이 만료되었거나 state가 일치하지 않습니다. 다시 시작해 주세요.');
      const attempt = pending; attempt.used = true;
      try {
        if (query.error) throw Error('ChatGPT 로그인이 취소되었거나 사용 권한이 승인되지 않았습니다.');
        const clientId = attempt.clientId === 'dynamic_agent_client' ? query.client_id : attempt.clientId;
        if (typeof clientId !== 'string' || !clientId || clientId === 'dynamic_agent_client' || (query.client_id && query.client_id !== clientId)) throw Error('발급된 OAuth client_id를 확인할 수 없습니다.');
        if (typeof query.code !== 'string' || !query.code) throw Error('OAuth 인증 코드가 없습니다.');
        const token = await exchange({ grant_type: 'authorization_code', client_id: clientId, code: query.code, code_verifier: attempt.verifier, redirect_uri: redirectUri });
        const { payload } = await verify(token.id_token, { issuer, audience: clientId, algorithms: ['RS256'], requiredClaims: ['exp', 'sub', 'nonce'] });
        if (payload.nonce !== attempt.nonce) throw Error('OAuth nonce 검증에 실패했습니다.');
        const registered = store.get('meta', 'oauth-registration');
        if (registered && registered.subject !== payload.sub) throw Error('기존 계정과 다른 계정입니다. 연결 해제 후 다시 로그인해 주세요.');
        const granted = String(token.scope || '').split(/\s+/);
        if (!granted.includes(requiredScope)) throw Error('ChatGPT 플랜 사용 권한이 승인되지 않았습니다.');
        if (pending !== attempt) throw Error('취소된 로그인 요청입니다.');
        await vault.set('openai', { accessToken: token.access_token, refreshToken: token.refresh_token, idToken: token.id_token, clientId, subject: payload.sub, email: payload.email, scopes: granted, expiresAt: Date.now() + token.expires_in * 1000 });
        if (pending !== attempt) {
          if (credential()?.accessToken === token.access_token) await vault.set('openai', null);
          throw Error('취소된 로그인 요청입니다.');
        }
        store.put('meta', { id: 'oauth-registration', clientId, subject: payload.sub });
        lastError = null;
      } catch (e) { if (pending === attempt) lastError = e.message; throw e; }
      finally { if (pending === attempt) pending = null; }
    },
    async accessToken() {
      const c = credential();
      if (!c?.scopes.includes(requiredScope)) throw Error('설정에서 ChatGPT OAuth로 로그인해 주세요.');
      if (c.expiresAt > Date.now() + 60000) return c.accessToken;
      if (!c.refreshToken) throw Error('ChatGPT 로그인이 만료되었습니다. 다시 연결해 주세요.');
      if (!refreshPromise) {
        const started = generation;
        refreshPromise = (async () => {
          try {
            const token = await exchange({ grant_type: 'refresh_token', client_id: c.clientId, refresh_token: c.refreshToken });
            const granted = token.scope ? String(token.scope).split(/\s+/) : c.scopes;
            if (!granted.includes(requiredScope)) throw Object.assign(Error('ChatGPT 플랜 사용 권한이 만료되었습니다.'),{invalidGrant:true});
            if (generation !== started) throw Error('ChatGPT 연결이 해제되었습니다.');
            await vault.set('openai', { ...c, accessToken: token.access_token, refreshToken: token.refresh_token || c.refreshToken, idToken: token.id_token || c.idToken, scopes: granted, expiresAt: Date.now() + token.expires_in * 1000 });
            return token.access_token;
          } catch (e) { lastError = e.message; if (generation === started && e.invalidGrant) await vault.set('openai', null); throw e; }
          finally { refreshPromise = null; }
        })();
      }
      return refreshPromise;
    },
    clearSession() { generation++; pending=null; lastError=null; },
    async disconnect() {
      generation++; pending = null; lastError = null;
      const c = credential();
      await vault.set('openai', null); store.remove('meta', 'oauth-registration');
      let revoked = !c;
      if (c) {
        try {
          const r = await fetcher(issuer + '/api/accounts/oauth/revoke', { method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: c.clientId, token: c.refreshToken || c.accessToken, token_type_hint: c.refreshToken ? 'refresh_token' : 'access_token' }), signal: AbortSignal.timeout(10000) });
          revoked = r.ok;
        } catch {}
      }
      return { ok: true, revoked };
    },
  };
}
