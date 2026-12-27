# LIA deployment notes

## Runtime

- React/Vite production frontend served by the Express backend.
- Express listens on `0.0.0.0:8080` for BasicDeploy.
- Persistent settings and memory are stored under `data/nexus-store.json` in the container volume.
- `/api/memory/search?q=...` provides keyword-ranked memory retrieval.
- `/api/providers` reports configured model providers without exposing credentials.
- `/api/providers/chat` calls a configured OpenAI-compatible inference endpoint.
- `/ws/live` retains Gemini Live duplex audio/video and requires the same Basic Auth as the HTTP app.

## Environment

Set `LIA_ACCESS_PASSWORD` before exposing the app. Gemini Live requires `GEMINI_API_KEY`. Optional remote providers use `MINICPM_API_URL` / `MINICPM_API_KEY` / `MINICPM_MODEL` or `OPENAI_BASE_URL` / `OPENAI_API_KEY` / `OPENAI_MODEL`. Provider credentials remain server-side.

MiniCPM-o 4.5 is not installed in the BasicDeploy container. Use a remote GPU inference service exposing an OpenAI-compatible chat-completions endpoint. This container's 256 MB memory limit is suitable for the web app and lightweight APIs, not multimodal model weights.

## Existing NEXUS Probe Agent

The deployment shares the existing NEXUS Probe Agent container without deleting its data. LIA serves the root URL on port 8080; the probe process remains on internal port 8081 and is proxied through `/health` and `/probe`.
