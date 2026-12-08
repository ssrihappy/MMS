// Preloaded only in update integration tests, including forked server processes.
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

const actual = globalThis.fetch;
globalThis.fetch = async (input, options) => {
  const url = String(input);
  if (url === 'https://api.github.com/repos/ssrihappy/MMS/releases/latest') {
    const version = process.env.MMS_FIXTURE_VERSION;
    const bytes = await readFile(process.env.MMS_FIXTURE_PACKAGE);
    const name = 'mms-mail-secretary-' + version + '.tgz';
    return Response.json({ tag_name: 'v' + version, assets: [{ name, size: bytes.length,
      digest: 'sha256:' + createHash('sha256').update(bytes).digest('hex'),
      browser_download_url: 'https://github.com/ssrihappy/MMS/releases/download/v' + version + '/' + name }] });
  }
  if (url.startsWith('https://github.com/ssrihappy/MMS/releases/download/')) {
    return new Response(await readFile(process.env.MMS_FIXTURE_PACKAGE));
  }
  return actual(input, options);
};
