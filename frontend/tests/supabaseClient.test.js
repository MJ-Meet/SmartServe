import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendRoot = path.resolve(__dirname, '..');

test('supabaseClient initializes cleanly when VITE_SUPABASE_* env vars are absent', async () => {
  const vite = await createServer({
    root: frontendRoot,
    envDir: os.tmpdir(), // Isolated empty envDir so local frontend/.env is never loaded
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  });

  try {
    const mod = await vite.ssrLoadModule('/src/services/supabaseClient.js');
    assert.equal(mod.isSupabaseConfigured, false);
    assert.equal(mod.supabase, null);
    assert.equal(await mod.getAccessToken(), null);
  } finally {
    await vite.close();
  }
});
