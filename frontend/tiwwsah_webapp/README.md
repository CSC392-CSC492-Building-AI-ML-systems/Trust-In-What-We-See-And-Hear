# ScamAi frontend

Next.js frontend for the browser-based scam-awareness simulator.

## Run locally

```bash
#to get started first install packages and run nextjs server with:
npm install
npm run dev
```

Then open [http://localhost:3000](http://localhost:3000).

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
