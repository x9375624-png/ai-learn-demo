import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'vite';
import config from '../vite.config.js';

test('Vite watches source while excluding report, database and Office temporary files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ai-learn-watch-'));
  let server;
  try {
    for (const path of ['docs/report/reference-render', 'data', 'src']) await mkdir(join(root, path), { recursive: true });
    for (const path of ['docs/report/reference-render/mso5053.tmp', 'data/ai-learn.db', 'src/mso5053.tmp', 'src/~$report.docx', 'src/main.js']) await writeFile(join(root, path), 'test');
    server = await createServer({ ...config, configFile: false, root, server: { ...config.server, middlewareMode: true, ws: false } });
    const deadline = Date.now() + 3000;
    while (!Object.values(server.watcher.getWatched()).some(names => names.includes('main.js')) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 30));
    const watched = Object.entries(server.watcher.getWatched()).flatMap(([dir, names]) => names.map(name => join(dir, name)));
    assert.ok(watched.includes(join(root, 'src/main.js')), 'source must remain watched');
    for (const path of ['docs/report/reference-render/mso5053.tmp', 'data/ai-learn.db', 'src/mso5053.tmp', 'src/~$report.docx']) assert.ok(!watched.includes(join(root, path)), path + ' must not be watched');
  } finally {
    await server?.close();
    await rm(root, { recursive: true, force: true });
  }
});
