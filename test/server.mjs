import { createHmac, randomUUID } from 'node:crypto';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const PUBLIC_FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
};

export function loadEnvFile(file = new URL('./.env', import.meta.url), env = process.env) {
  let contents;
  try {
    contents = readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }

  for (const rawLine of contents.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!match) continue;

    let value = match[2].trim();
    const quoted = value.length >= 2 && (
      (value.startsWith('"') && value.endsWith('"'))
      || (value.startsWith("'") && value.endsWith("'"))
    );
    if (quoted) value = value.slice(1, -1);
    else value = value.replace(/\s+#.*$/, '').trim();

    if (env[match[1]] === undefined) env[match[1]] = value;
  }
  return true;
}

export function signWebhook(body, secret, timestamp) {
  const signature = createHmac('sha256', secret)
    .update(`${timestamp}.${body}`)
    .digest('hex');

  return {
    'X-Webhook-Timestamp': timestamp,
    'X-Webhook-Signature-V2': signature,
  };
}

export async function transcribeAudio({
  audio,
  contentType = 'audio/webm',
  env = process.env,
  fetchImpl = globalThis.fetch,
}) {
  if (!env.STT_API_URL) {
    throw new Error('STT_API_URL is not configured');
  }

  const form = new FormData();
  const extension = contentType.includes('mp4') ? 'm4a' : 'webm';
  form.append('file', new Blob([audio], { type: contentType }), `dictation.${extension}`);
  if (env.STT_MODEL) form.append('model', env.STT_MODEL);
  if (env.STT_LANGUAGE) form.append('language', env.STT_LANGUAGE);

  const headers = {};
  if (env.STT_API_KEY) headers.Authorization = `Bearer ${env.STT_API_KEY}`;
  const response = await fetchImpl(env.STT_API_URL, {
    method: 'POST',
    headers,
    body: form,
    signal: AbortSignal.timeout(Number(env.STT_TIMEOUT_MS) || 120000),
  });

  if (!response.ok) {
    throw new Error(`STT request failed with status ${response.status}`);
  }

  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error('STT returned invalid JSON');
  }
  const transcript = result.text ?? result.transcript;
  if (typeof transcript !== 'string' || !transcript.trim()) {
    throw new Error('STT returned an empty transcript');
  }
  return transcript.trim();
}

export async function sendTranscriptToHermes({
  transcript,
  timestamp = String(Math.floor(Date.now() / 1000)),
  env = process.env,
  fetchImpl = globalThis.fetch,
}) {
  if (!env.HERMES_WEBHOOK_URL || !env.HERMES_WEBHOOK_SECRET) {
    throw new Error('HERMES_WEBHOOK_URL and HERMES_WEBHOOK_SECRET must be configured');
  }

  const body = JSON.stringify({
    event_type: 'dictation',
    id: randomUUID(),
    source: 'dictation-web',
    prompt: transcript,
    transcript,
  });
  const response = await fetchImpl(env.HERMES_WEBHOOK_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...signWebhook(body, env.HERMES_WEBHOOK_SECRET, timestamp),
    },
    body,
    signal: AbortSignal.timeout(Number(env.HERMES_TIMEOUT_MS) || 30000),
  });

  if (!response.ok) {
    throw new Error(`Hermes webhook failed with status ${response.status}`);
  }
  return { status: response.status };
}

async function readAudio(req, maxBytes) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) {
      const error = new Error(`Audio exceeds the ${maxBytes}-byte limit`);
      error.status = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  if (size === 0) {
    const error = new Error('No audio was uploaded');
    error.status = 400;
    throw error;
  }
  return Buffer.concat(chunks);
}

export function createDictationServer({
  transcribe = transcribeAudio,
  deliver = sendTranscriptToHermes,
  maxAudioBytes = 25 * 1024 * 1024,
} = {}) {
  return http.createServer(async (req, res) => {
    const pathname = new URL(req.url, 'http://localhost').pathname;
    if (req.method === 'POST' && pathname === '/api/transcribe') {
      let transcript;
      try {
        const audio = await readAudio(req, maxAudioBytes);
        transcript = await transcribe({
          audio,
          contentType: req.headers['content-type'] || 'audio/webm',
        });
        await deliver({ transcript });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, transcript, delivered: true }));
      } catch (error) {
        res.writeHead(error.status || 502, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          ok: false,
          error: error.message,
          ...(transcript ? { transcript } : {}),
        }));
      }
      return;
    }

    if (req.method === 'GET' && PUBLIC_FILES[pathname]) {
      const [filename, contentType] = PUBLIC_FILES[pathname];
      try {
        const content = await readFile(new URL(`./public/${filename}`, import.meta.url));
        res.writeHead(200, { 'Content-Type': contentType, 'Cache-Control': 'no-store' });
        res.end(content);
      } catch {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('Not found');
      }
      return;
    }

    if (req.method === 'GET' && pathname === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not found');
  });
}

export function startDictationServer(options = {}) {
  const envFileLoaded = options.loadEnv === false ? false : loadEnvFile();
  const server = createDictationServer(options);
  const host = options.host || process.env.HOST || '127.0.0.1';
  const port = options.port ?? Number(process.env.PORT || 3000);
  server.listen(port, host, () => {
    console.log(`Dictation website listening on http://${host}:${port}${envFileLoaded ? ' [dictation/.env loaded]' : ''}`);
  });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  startDictationServer();
}
