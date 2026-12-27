import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { signWebhook, transcribeAudio, sendTranscriptToHermes, createDictationServer, loadEnvFile } from '../server.mjs';

test('signWebhook creates the timestamp-bound generic V2 signature', () => {
  const body = JSON.stringify({ prompt: 'hello' });
  const timestamp = '1700000000';
  const expected = createHmac('sha256', 'test-secret')
    .update(`${timestamp}.${body}`)
    .digest('hex');

  assert.deepEqual(signWebhook(body, 'test-secret', timestamp), {
    'X-Webhook-Timestamp': timestamp,
    'X-Webhook-Signature-V2': expected,
  });
});

test('transcribeAudio uploads audio and returns the STT transcript', async () => {
  let request;
  const fetchImpl = async (url, options) => {
    request = { url, options };
    return new Response(JSON.stringify({ text: '  hello world  ' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  const transcript = await transcribeAudio({
    audio: Buffer.from('audio bytes'),
    contentType: 'audio/webm',
    env: {
      STT_API_URL: 'https://stt.example/transcribe',
      STT_API_KEY: 'stt-key',
      STT_MODEL: 'whisper-1',
    },
    fetchImpl,
  });

  assert.equal(transcript, 'hello world');
  assert.equal(request.url, 'https://stt.example/transcribe');
  assert.equal(request.options.method, 'POST');
  assert.equal(request.options.headers.Authorization, 'Bearer stt-key');
  assert.ok(request.options.body instanceof FormData);
  assert.equal(request.options.body.get('model'), 'whisper-1');
  assert.equal(request.options.body.get('file').type, 'audio/webm');
});

test('sendTranscriptToHermes posts a signed prompt webhook', async () => {
  let request;
  const fetchImpl = async (url, options) => {
    request = { url, options };
    return new Response(JSON.stringify({ status: 'ok' }), { status: 200 });
  };

  const result = await sendTranscriptToHermes({
    transcript: 'hello Hermes',
    timestamp: '1700000000',
    env: {
      HERMES_WEBHOOK_URL: 'http://127.0.0.1:8644/webhooks/dictation',
      HERMES_WEBHOOK_SECRET: 'webhook-secret',
    },
    fetchImpl,
  });

  assert.equal(result.status, 200);
  assert.equal(request.url, 'http://127.0.0.1:8644/webhooks/dictation');
  const body = request.options.body;
  const payload = JSON.parse(body);
  assert.equal(payload.event_type, 'dictation');
  assert.equal(payload.prompt, 'hello Hermes');
  assert.equal(payload.transcript, 'hello Hermes');
  const expected = createHmac('sha256', 'webhook-secret')
    .update(`1700000000.${body}`)
    .digest('hex');
  assert.equal(request.options.headers['X-Webhook-Timestamp'], '1700000000');
  assert.equal(request.options.headers['X-Webhook-Signature-V2'], expected);
});

test('POST /api/transcribe transcribes audio and delivers the prompt', async (t) => {
  const calls = [];
  const server = createDictationServer({
    transcribe: async ({ audio, contentType }) => {
      calls.push({ audio: audio.toString(), contentType });
      return 'dictated prompt';
    },
    deliver: async ({ transcript }) => {
      calls.push({ transcript });
      return { status: 200 };
    },
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/transcribe`, {
    method: 'POST',
    headers: { 'Content-Type': 'audio/webm' },
    body: Buffer.from('audio bytes'),
  });

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    ok: true,
    transcript: 'dictated prompt',
    delivered: true,
  });
  assert.deepEqual(calls, [
    { audio: 'audio bytes', contentType: 'audio/webm' },
    { transcript: 'dictated prompt' },
  ]);
});

test('GET / serves the dictation website', async (t) => {
  const server = createDictationServer({
    transcribe: async () => 'unused',
    deliver: async () => ({}),
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const response = await fetch(`http://127.0.0.1:${server.address().port}/`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /text\/html/);
  assert.match(await response.text(), /Dictate a prompt/);
});

test('loadEnvFile loads values without overriding existing environment variables', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'dictation-env-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, '.env');
  await writeFile(file, [
    '# demo configuration',
    'STT_API_URL=http://127.0.0.1:9099/transcribe',
    'STT_MODEL=whisper-1',
    'PORT=3000',
    '',
  ].join('\n'));
  const env = { PORT: '3100' };

  assert.equal(loadEnvFile(file, env), true);
  assert.deepEqual(env, {
    PORT: '3100',
    STT_API_URL: 'http://127.0.0.1:9099/transcribe',
    STT_MODEL: 'whisper-1',
  });
});
