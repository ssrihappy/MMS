import manifest from '../package.json' with { type: 'json' };
import { latestRelease, repository, stageRelease, updateDirectory } from './release-update.js';

export function registerUpdates(app, dataDirectory, shutdown) {
  const managed = process.env.MMS_MANAGED === '1' && !!process.send;
  let active = !managed;
  let applying = false;
  if (managed) {
    process.on('message', message => {
      if (message?.type === 'active') active = true;
      if (message?.type === 'stop') shutdown();
    });
    process.on('disconnect', shutdown);
  }
  app.get('/api/updates', (req, res) => res.set('Cache-Control','no-store').json({
    current: manifest.version, managed, active, repository, notice: process.env.MMS_UPDATE_NOTICE || '',
  }));
  app.post('/api/updates/check', async (req, res) => {
    const { version, available } = await latestRelease(manifest.version);
    res.json({ version, available });
  });
  app.post('/api/updates/apply', async (req, res) => {
    if (!managed || !active || applying) return res.status(409).json({ error: '지금은 업데이트를 시작할 수 없습니다.' });
    if (!req.is('application/json') || !req.body?.version) return res.status(400).json({ error: '설치할 버전을 먼저 확인하세요.' });
    applying = true;
    try {
      const release = await latestRelease(manifest.version);
      if (!release.available || release.version !== req.body.version) {
        applying = false;
        return res.status(409).json({ error: '릴리스가 변경되었습니다. 최신 버전을 다시 확인하세요.' });
      }
      await stageRelease(updateDirectory(dataDirectory), release);
      res.status(202).json({ version: release.version });
      process.send({ type: 'restart', version: release.version }, () => shutdown());
    } catch (error) { applying = false; throw error; }
  });
}
