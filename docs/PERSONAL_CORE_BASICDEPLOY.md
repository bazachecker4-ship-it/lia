# LIA Personal Core — BasicDeploy

This branch adds a server-side Personal Core to the existing LIA application while preserving the current Gemini Live, camera, microphone, YOLO, spatial HUD and React UI paths.

## Included
- PostgreSQL-backed durable memory and conversation index.
- Owner-scoped memory records with PostgreSQL full-text search.
- Create, list, search and delete memory records; clear records for one owner.
- Conversation index endpoints.
- Provider capability registry for Gemini Live, OpenAI-compatible HTTP providers, OpenRouter free-model routing and remote MiniCPM-o.
- Server-side provider credentials; no provider key is exposed to browser code.
- Health and capability endpoints.
- BasicDeploy-compatible PORT=8080 and tsx production start command.

## Capability boundaries
- Gemini Live remains the existing WebSocket realtime audio/video provider.
- OpenAI-compatible, OpenRouter and MiniCPM-o are HTTP chat adapters in this release. OpenRouter can provide text and image chat through the free-model router, but not Gemini Live full-duplex audio/video.
- MiniCPM-o weights are not installed in this web container. Run inference on a separate GPU host and set MINICPM_BASE_URL.
- Semantic vector retrieval/embeddings are not enabled yet; memory search currently uses PostgreSQL full-text search.
- The browser memory engine now connects to authenticated PostgreSQL memory using an HttpOnly session cookie, migrates local notes on first connection, and supplies stored context to Gemini/OpenRouter chat. Local storage remains an offline fallback.

## Required environment
BasicDeploy provides DATABASE_URL automatically.
Set these secrets in the container environment before enabling Personal Core:
- LIA_ACCESS_TOKEN: random high-entropy bearer token used by /api/core/memory and /api/core/conversations.
- GEMINI_API_KEY: existing Gemini integration.
- Optional OPENROUTER_API_KEY (uses openrouter/free by default; text and image chat fallback when Gemini is absent).\n- Optional OPENROUTER_BASE_URL, OPENROUTER_MODEL, OPENROUTER_SITE_URL.\n- Optional OPENAI_BASE_URL, OPENAI_API_KEY, OPENAI_MODEL.
- Optional MINICPM_BASE_URL, MINICPM_API_KEY, MINICPM_MODEL.
Generate the access token locally with: openssl rand -hex 32. Never commit real credentials to Git.

## API
- GET /api/core/status — capabilities and configuration state.
- GET /api/core/providers — provider catalogue.
- GET /api/core/health — PostgreSQL readiness.
- POST /api/core/chat — HTTP chat for configured OpenAI-compatible or MiniCPM endpoint.
- GET /api/core/memory?q=... — list/search memory; requires Authorization: Bearer <LIA_ACCESS_TOKEN>.
- POST /api/core/memory — create memory; same auth.
- DELETE /api/core/memory/:id — delete one memory; same auth.
- DELETE /api/core/memory — clear the current owner's memory; same auth.
- GET /api/core/conversations and POST /api/core/conversations — conversation index; same auth.
Optional X-LIA-Owner header scopes records to an owner identifier. If omitted, the default scope is primary. Do not expose a shared owner identifier to untrusted clients.

## BasicDeploy deployment
1. Use a free container slot or upgrade/add capacity. Do not deploy over another app's container.
2. Deploy this branch's repository archive or clone this branch inside the selected container.
3. Install dependencies and build: npm install && npm run build.
4. Set the environment variables above.
5. Start with npm start; the server binds to 0.0.0.0:8080.
6. Verify /api/health and /api/core/health, then test authenticated memory CRUD.

The BasicDeploy Free account currently associated with this workspace has three containers already allocated, a 256 MB memory limit, and no Always-On add-on available. The app has therefore not been deployed from this branch. Do not overwrite or delete another container to make room without an explicit container selection.

## Local-first assistant and Cardboard stereo

- Browser-side COCO-SSD is loaded and warmed at application startup. The UI reports model preparation progress; model assets are reused from the browser HTTP cache when available.
- Local object tracking remains active independently of cloud calls and updates HUD markers at the device-adaptive inference cadence.
- If `MINICPM_BASE_URL` is configured and `LIA_LOCAL_MODEL_FIRST` is not set to `false`, text/image chat and camera analysis are routed to that OpenAI-compatible MiniCPM endpoint before Gemini. For a PC-local deployment, use the installer and instructions in [LOCAL_MINICPM_SETUP.md](./LOCAL_MINICPM_SETUP.md). The endpoint must be reachable from the LIA backend; `127.0.0.1` works only when LIA backend and llama-server run on the same machine.
- Gemini Live remains on `gemini-4-live`, the legacy BidiGenerateContent model retained for Free-tier projects. A comma/semicolon-separated `GEMINI_API_KEYS` pool is tried on Live session startup; quota/auth errors rotate the active key. Only newly rotated keys should be configured.
- `openrouter/free` is used only as an optional free-model HTTP fallback. It does not provide Gemini Live duplex audio.
- Cardboard mode renders separate left/right eye canvases. Object, OCR and HUD labels receive depth-dependent parallax and distance-based sizing. With a single camera, depth is an approximate monocular prior unless an external calibrated depth source is supplied; it is not true measured stereo depth and should not be used for physical measurements.
- BasicDeploy Free has no GPU allocation suitable for MiniCPM-o 4.5. The MiniCPM endpoint must run on a separate GPU host or on a capable local machine reachable from the deployed server.


## Local PC MiniCPM-o bootstrap

- Linux installer: `bash scripts/install-minicpm-o.sh --check-only`, then `bash scripts/install-minicpm-o.sh` if hardware passes the checks.
- It builds llama.cpp and downloads the official MiniCPM-o 4.5 Q4_K_M language GGUF plus F16 vision projector.
- The script does not install drivers or expose the inference server publicly. It binds the local llama-server to 127.0.0.1.
- The llama.cpp OpenAI-compatible endpoint provides a local text/image path; it is not the native full-duplex audio/video runtime.
- Hardware checks and limitations are documented in [LOCAL_MINICPM_SETUP.md](./LOCAL_MINICPM_SETUP.md).
