# Dictation website

A small browser-based dictation client for Hermes. It records audio with the browser microphone, sends the audio to a configurable speech-to-text HTTP API, and posts the resulting transcript to a Hermes webhook.

## Run

Requirements: Node.js 20+ and a browser with microphone support. Microphone access requires localhost or HTTPS.

The server automatically loads `dictation/.env` at startup. A demo file is included with local demo endpoints; replace its values with your own STT and Hermes settings before use. Variables already set in your shell take precedence over the file.

You can start it directly after editing the file:

    npm run dictation

Or override individual values in your shell:

    export STT_API_URL="https://api.openai.com/v1/audio/transcriptions"
    export STT_API_KEY="your-stt-api-key"
    export STT_MODEL="whisper-1"
    export HERMES_WEBHOOK_URL="http://127.0.0.1:8644/webhooks/dictation"
    export HERMES_WEBHOOK_SECRET="your-hermes-webhook-secret"
    npm run dictation

Open http://127.0.0.1:3000. The server binds to 127.0.0.1 by default. Set HOST and PORT to change that.

The STT endpoint must accept a multipart form field named `file`. It may also receive `model` and `language`. It should return JSON with `text` or `transcript`. `STT_API_KEY` is optional for a local API that does not require authentication. `STT_LANGUAGE` and `STT_TIMEOUT_MS` are optional.

## Hermes webhook route

Enable the webhook platform in the Hermes gateway with `hermes gateway setup`, or use your existing webhook configuration. Then create a route with the same secret used by the website:

    hermes webhook subscribe dictation \
      --events "dictation" \
      --prompt "Dictated prompt from the website:

{prompt}" \
      --signature generic \
      --secret "$HERMES_WEBHOOK_SECRET"

The website sends `event_type: "dictation"`, `prompt`, and `transcript` fields. It signs each request using Hermes' generic V2 format: HMAC-SHA256 of `<timestamp>.<raw-body>`, with `X-Webhook-Timestamp` and `X-Webhook-Signature-V2` headers.

By default the agent response is logged by the webhook route. Add a delivery target such as `--deliver signal --deliver-chat-id "+..."` if you want a chat response as well.

## Configuration

- `STT_API_URL`: transcription endpoint (required).
- `STT_API_KEY`: optional bearer token for the STT endpoint.
- `STT_MODEL`: optional model field sent to the STT endpoint.
- `STT_LANGUAGE`: optional language field sent to the STT endpoint.
- `STT_TIMEOUT_MS`: STT request timeout, default 120000 ms.
- `HERMES_WEBHOOK_URL`: full Hermes webhook route URL (required).
- `HERMES_WEBHOOK_SECRET`: shared HMAC secret for that route (required).
- `HERMES_TIMEOUT_MS`: webhook request timeout, default 30000 ms.
- `HOST`: website bind address, default `127.0.0.1`.
- `PORT`: website port, default `3000`.

The server loads only `dictation/.env`; it does not read or modify the repository's existing root `.env` file. Shell environment variables take precedence over values in the file.

## Tests

    npm run test:dictation

The tests cover webhook signing, STT uploads, Hermes delivery, the HTTP transcription endpoint, static page serving, and `.env` loading.

## Security

Keep the default loopback bind unless you intentionally put the site behind authentication and HTTPS. The transcription endpoint can trigger an agent with tools, so do not expose this unauthenticated page to an untrusted network. Keep STT and webhook credentials in your environment or secret manager.
