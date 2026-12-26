'use strict';
const fs = require('fs');
const path = require('path');

// Zero-dependency .env loader (never overrides shell/CI environment variables)
(function loadEnvFile() {
  const envPath = path.join(__dirname, '.env');
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = val;
  }
})();

const http = require('http');
const express = require('express');
const { WebSocketServer } = require('ws');
require('./src/db'); // initializes schema on boot
const routes = require('./src/routes');
const hub = require('./src/hub');
const { startSimulator } = require('./src/simulator');
const { ensureAdminUser } = require('./src/auth');
const { handleConnection } = require('./src/ws');

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '64kb' }));
app.use('/api', routes);
app.use(express.static(path.join(__dirname, 'public'), {
  maxAge: 0,
  setHeaders(res, filePath) {
    if (path.extname(filePath).toLowerCase() === '.avif') {
      res.setHeader('Content-Type', 'image/avif');
    }
  },
}));
app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });
wss.on('connection', (ws, req) => handleConnection(ws, req));

async function main() {
  const { llmStatus } = require('./src/llm');
  const ai = llmStatus();
  await hub.init();
  await ensureAdminUser();
  startSimulator();
  const port = Number(process.env.PORT || 5500);
  console.log(`[krikbuzz] AI mode: ${ai.configured ? `${ai.provider} / ${ai.model} (with local fallback)` : 'local fallback (no LLM_API_KEY set)'}`);
  server.listen(port, () => console.log(`[krikbuzz] live at http://localhost:${port}`));
}

if (require.main === module) {
  main().catch(e => { console.error(e); process.exit(1); });
}

module.exports = { app, server, main };
