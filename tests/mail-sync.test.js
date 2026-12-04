import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMailSync } from '../server/mail-sync.js';

function fixture() {
  const entries = new Map();
  let time = Date.UTC(2026, 10, 11), calls = 0, failure = false;
  const mail = { status: 'closed', sessionAvailable: true, open: false, busy: false };
  const settings = { pollMinutes: 0.5 };
  const store = { get: (kind, id) => entries.get(id), put: (kind, value) => entries.set(value.id, value) };
  const connector = { status: () => mail, async collect() { calls++; if (failure) throw Error('일시적인 연결 오류'); return { added: 1, scanned: 30, remaining: 10 }; } };
  const make = () => createMailSync({ connector, store, settings: () => settings, now: () => time });
  return { make, mail, settings, connector, calls: () => calls, fail: value => failure = value, advance: minutes => time += minutes * 60000 };
}

test('mail sync resumes a dormant saved session and retains successful status after restart', async () => {
  const f = fixture(), sync = f.make();
  await sync.tick(); assert.equal(f.calls(), 1);
  assert.equal(sync.state.scanned, 30);
  await sync.tick(); assert.equal(f.calls(), 1);
  f.advance(0.499); await sync.tick({join:true}); assert.equal(f.calls(), 1);
  f.advance(0.001); await sync.tick(); assert.equal(f.calls(), 2);
  const restarted = f.make();
  assert.equal(restarted.state.lastAt, sync.state.lastAt);
  assert.equal(restarted.state.scanned, 30);
  await restarted.tick(); assert.equal(f.calls(), 2);
  f.advance(5); await restarted.tick(); assert.equal(f.calls(), 3);
});

test('automatic sync keeps retrying beyond three failures on the next scheduled poll and recovers', async () => {
  const f = fixture(), sync = f.make(); f.fail(true);
  for (let i = 0; i < 6; i++) {
    await assert.rejects(() => sync.tick(), /연결 오류/);
    assert.equal(sync.state.failures, i + 1);
    const calls = f.calls(); await sync.tick(); assert.equal(f.calls(), calls);
    f.advance(0.5);
  }
  f.fail(false); await sync.tick();
  assert.equal(f.calls(), 7); assert.equal(sync.state.failures, 0); assert.equal(sync.state.error, null);
  f.advance(5); await sync.tick(); assert.equal(f.calls(), 8);
});

test('automatic sync waits for login, a disabled connection or an active login window', async () => {
  const f = fixture(), sync = f.make();
  f.mail.status = 'login_required'; await sync.tick(); assert.equal(f.calls(), 0);
  f.mail.status = 'closed'; f.mail.sessionAvailable = false; await sync.tick(); assert.equal(f.calls(), 0);
  f.mail.sessionAvailable = true; f.mail.open = true; await sync.tick(); assert.equal(f.calls(), 0);
  f.mail.open = false; f.mail.busy = true; await sync.tick(); assert.equal(f.calls(), 0);
  f.mail.busy = false; await sync.tick(); assert.equal(f.calls(), 1);
  f.settings.pollMinutes = 60; f.advance(30); await sync.tick(); assert.equal(f.calls(), 1);
  f.advance(30); await sync.tick(); assert.equal(f.calls(), 2);
});

test('manual and scheduled sync cannot overlap or lose the need to log in', async () => {
  const f = fixture(), sync = f.make(); let release;
  f.connector.collect = () => new Promise(resolve => { release = resolve; });
  const active = sync.synchronize();
  await assert.rejects(() => sync.synchronize(), /진행 중/);
  await sync.tick();
  release({ added: 0, scanned: 30, remaining: 0 }); await active;
  f.connector.collect = async () => { throw Object.assign(Error('다시 로그인해 주세요.'), { code: 'mail_login_required' }); };
  await assert.rejects(() => sync.synchronize(), /로그인/);
  assert.equal(sync.state.errorCode, 'mail_login_required'); assert.equal(sync.state.running, false);
});
