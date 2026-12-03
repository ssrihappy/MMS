export function createMailSync({ connector, store, settings, emit = () => {}, afterSync = () => {}, now = Date.now }) {
  const saved = store.get('meta', 'mail-sync') || {};
  const state = { running: false, lastAt: saved.lastAt || null, error: null, errorCode: null, added: saved.added || 0, scanned: saved.scanned || 0, remaining: saved.remaining || 0, failures: 0, nextAt: null };
  let lastAttempt = saved.lastAt ? Date.parse(saved.lastAt) : null;
  const delay = () => {
    const interval = settings().pollMinutes * 60000;
    return state.failures ? Math.min(Math.max(interval, 30 * 60000), interval * 2 ** Math.min(state.failures, 5)) : interval;
  };
  const notify = () => { state.nextAt = lastAttempt === null ? null : new Date(lastAttempt + delay()).toISOString(); emit(); };
  let inFlight;
  function synchronize() {
    if (state.running) return Promise.reject(Error('동기화가 진행 중입니다.'));
    inFlight=collect().finally(()=>{inFlight=null;});
    return inFlight;
  }
  async function collect() {
    lastAttempt = now();
    Object.assign(state, { running: true, error: null, errorCode: null, added: 0 }); notify();
    try {
      const result = await connector.collect(store, settings());
      Object.assign(state, result, { lastAt: new Date(now()).toISOString(), failures: 0 });
      store.put('meta', { id: 'mail-sync', lastAt: state.lastAt, added: state.added, scanned: state.scanned, remaining: state.remaining });
      return state;
    } catch (error) {
      state.error = error.message; state.errorCode = error.code || null; state.failures++;
      throw error;
    } finally { state.running = false; notify(); afterSync(state); }
  }
  return {
    state, synchronize,
    resetFailures() { state.failures = 0; state.error = null; state.errorCode = null; lastAttempt = null; notify(); },
    async tick({join=false}={}) {
      if (join && inFlight) return inFlight;
      const mail = connector.status();
      if (state.running || mail.busy || !mail.sessionAvailable || mail.open || mail.status === 'login_required' || state.errorCode === 'mail_login_required') return;
      if (lastAttempt !== null && now() - lastAttempt < delay()) return;
      await synchronize();
    },
  };
}
