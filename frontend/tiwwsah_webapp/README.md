# ScamAi frontend

Next.js frontend for the browser-based scam-awareness simulator.

## Run locally

To run the whole stack (frontend, backend, mock voice pipeline and local Supabase), follow
[Local development](../../README.md#local-development) in the root README.

To run only the frontend, from this folder:

```bash
npm ci
npm run dev
```

It needs `.env.local` (copy `.env.example`, or let the root `npm run setup` create it). Then open
[http://localhost:3000](http://localhost:3000).

## Docs

- [Identity verification](docs/identity-verification.md): the verification endpoints, the
  `/verify-identity` page and what the frontend needs to implement.

## Mock calls

To exercise the full browser call flow without the GPU pipeline, run the mock
server and point the frontend at it:

```bash
cd ../../backend
uv run uvicorn --app-dir ../voice-pipeline mock_server:app --port 8001
```

```env
NEXT_PUBLIC_MOCK_CALL_API_URL=http://127.0.0.1:8001
```

Restart Next.js after changing the environment. Leave this variable unset to
create authenticated calls through `NEXT_PUBLIC_API_URL` in production.

## Supabase login
