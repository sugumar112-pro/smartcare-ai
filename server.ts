import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { createServer as createViteServer } from 'vite';
import { createApiApp } from './src/server/app.ts';
import { createDatabase } from './src/server/db.ts';
import { startOperationsScheduler } from './src/server/scheduler.ts';
import { ensureVoiceShoppingCatalog, seedDatabase } from './src/server/seed.ts';

async function startServer() {
  const db = createDatabase();
  seedDatabase(db);
  ensureVoiceShoppingCatalog(db);
  startOperationsScheduler(db);

  const app = createApiApp(db);
  const port = Number(process.env.PORT || 3000);
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexHtml = path.join(distDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Build output not found. Run npm run build first.');
      }
    });
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`SMARTCARE AI server listening on http://0.0.0.0:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start SMARTCARE AI server:', err);
  process.exit(1);
});
