# Voice contract

Goal: make voice the primary way to talk to Seen. Audio is captured in the
browser, transcribed locally by Hex, inserted into Ask, optionally auto-sent,
and replies can be spoken. Nothing leaves the machine.

Hex is already installed. Seen uses its CLI, not a cloud speech API.

## DTOs (already in `shared/types.ts`)

- `VoiceSettings`: `enabled`, `autoSend`, `speakReplies`, `hexCliPath`
- `VoiceModel`: `id`, `name`, `language`, `installed`
- `VoiceStatus`: `available`, `engine: "hex"`, `appVersion`, `model`, `cliPath`, `error`
- `TranscriptionResponse`: `text`, `engine: "hex"`, `model`, `ms`

`SeenConfig.voice`, `PublicSettings.voice` and `SettingsPatch.voice` are already
added. Defaults: enabled true, autoSend true, speakReplies false, hexCliPath "".

## Hex engine

`src/voice/hex.ts`:

- Resolve the CLI:
  1. `SEEN_HEX_CLI` environment variable
  2. `config.voice.hexCliPath`
  3. `/mnt/c/Users/*/AppData/Roaming/hex/bin/hex.com`
  4. `/mnt/c/Users/*/AppData/Roaming/hex/versions/*/hex.com`
- `hexStatus()` runs `hex status --json` with a 5 s timeout and maps
  `app_version` and `model` to `VoiceStatus`.
- `transcribeFile(wslPath, ext)`:
  - Convert to a Windows path when running in WSL.
  - Run `hex transcribe --json <windows-path>` with a 120 s timeout.
  - Parse the JSON `text` field. Return model from `hex status` when available.
  - Never shell-interpolate a path; pass it as an argument.
- Audio temp file lives in a Windows-accessible temp directory derived from the
  Hex user path, or `wslpath -w` for a POSIX temp. Delete it in a `finally`.
- Errors are safe codes: `hex_not_found`, `hex_unavailable`, `transcribe_failed`,
  `transcribe_timeout`, `empty_audio`, `audio_too_large`, `invalid_audio`.
- No audio is stored, logged, or included in the response.

## API

- `GET /api/voice/status` -> `VoiceStatus`
- `POST /api/voice/transcribe`
  - authenticated with the existing Bearer token
  - raw audio body, not JSON
  - accepted content types: `audio/webm`, `video/webm`, `audio/ogg`,
    `audio/wav`, `audio/x-wav`, `audio/mp4`, `audio/mpeg`, `audio/flac`
  - max 25 MB
  - 403 `voice_disabled` when `voice.enabled` is false
  - returns `TranscriptionResponse`
- `PATCH /api/settings` already accepts `voice` partial.

## Ask UI

- Mic button in the composer and a large voice invitation in the empty state.
- Click/tap the mic to start, click/tap again or press `Ctrl+Shift+Space` to stop.
- While recording: timer, animated level meter, clear stop control.
- On stop: POST the blob to `/api/voice/transcribe`. If `autoSend` and the
  transcript is non-empty, send it immediately; otherwise put it in the
  composer for editing.
- Show `Hex · Parakeet Unified English` from `/api/voice/status`, or a compact
  setup hint if unavailable. Do not block typing when voice is unavailable.
- TTS: browser `speechSynthesis` speaks assistant replies when
  `voice.speakReplies` is on. Add a speaker toggle in the chat header, persisted
  through `PATCH /api/settings` or local state. Add a read-aloud button on
  assistant messages. Stop speech when a new turn starts and on unmount.
- No auto-listen on load. Microphone permission is requested only on first use.
- `voice.autoSend` and `voice.speakReplies` are saved through settings.
- Audio never leaves the browser except to the local daemon; the daemon sends it
  only to local Hex.

## Write scopes

Backend: `src/voice/`, `src/api/routes.ts`, `tests/voice-*.test.ts`.

Frontend: `web/src/pages/Ask.tsx`, `web/src/lib/voice.ts` (new),
`web/src/lib/api.ts`, `web/src/styles.css`.

Lead owns `shared/types.ts`, `src/config.ts`, this contract, integration,
verification and deployment.
