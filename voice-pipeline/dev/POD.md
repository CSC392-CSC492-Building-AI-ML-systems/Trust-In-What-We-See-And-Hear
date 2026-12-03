# Testing the voice pipeline on a GPU pod

The pipeline needs a large GPU, so we rent one from RunPod by the hour.
`pod.py` rents it, sets it up and gives you a link for test calls in the
browser. It works on Windows, macOS and Linux.

A pod with the default voice engine, Drama, needs an 80 GB card and costs
about $2.10 to $2.20 an hour on the team's account (`--engine ming` fits a
48 GB card, about $0.60 to $1.10 an hour). Setup
takes 5 to 25 minutes, depending on the machine RunPod gives you. It stops itself after 30 minutes without a call, but
run `stop` when you are done.

## Before the first time

1. Get your API key from me (Uyiosa). Keep it private.
2. Install Python 3.9 or newer (`py --version` on Windows, `python3 --version`
   on macOS).
3. Clone the repo.
4. Record a WAV file of your voice, at least 5 seconds long. The caller
   clones it.

The first run asks for the key and can save it for next time.

## Commands

Run these from the repo's top folder. On Windows use `py` and backslashes.

| Command | What it does |
|---|---|
| `python3 voice-pipeline/dev/pod.py start --voice path/to/voice.wav` | Rents a GPU, sets up and prints the call link |
| `python3 voice-pipeline/dev/pod.py status` | Shows whether a pod is running, its cost, setup progress and link |
| `python3 voice-pipeline/dev/pod.py logs` | Shows what the pod has been doing |
| `python3 voice-pipeline/dev/pod.py stop` | Terminates the pod so it stops billing |

You can close the window during setup and check on it later with `status`.

## Making a call

Open the link. To hear the caller in your own voice, record 10 to 20
seconds on the page first; otherwise it uses the `--voice` file. Press Call,
then Answer, and talk. Use headphones so the
caller does not hear itself. The score and feedback appear after you hang
up. The link may show a 404 for the first minute.

Anyone with the link can make calls. Keep the operator link and token private.

## Sharing the pod

The team shares one pod. If one is running, `start` gives you its link
instead of renting another. A call uses the voice recorded on the test
page, or else the `--voice` file of whoever started the pod.

## Options for `start`

| Option | Meaning |
|---|---|
| `--engine ming` | Use Ming-3.0-tts instead of Drama. It fits a 48 GB card (about $0.60 to $1.10/h), but it makes each chunk whole and slower than it plays, so the caller pauses between sentences |
| `--engine chatterbox` | Use the Chatterbox voice instead of Drama (48 GB) |
| `--max-price 1.5` | Highest hourly price to accept (default 2.50) |
| `--gpu L40S` | Only rent this GPU type (default: the cheapest that fits) |
| `--community` | Also try RunPod's cheaper, less reliable community cloud |
| `--idle-minutes 60` | Minutes without a call before it stops itself (default 30) |
| `--backend https://...` | Take calls from a backend instead of the test page (see below) |

## With the backend

For the team's hosted Supabase project, [`npm run demo`](../../README.md#demo-with-the-hosted-supabase-and-the-real-pipeline)
runs the app and the backend tunnel in Docker and starts the pod. Plain
`npm run docker` uses the mock pipeline.

`start --backend` runs the pod the way the app will use it. A call goes:

1. The app calls `POST /api/v1/calls`. The backend checks the consent and
   returns the pod's address with a one-time token.
2. The browser connects to the pod. The pod claims the call from the
   backend with the token and the shared secret. It gets the scenario and,
   if the real pipeline approved the persona's recording, a signed voice link.
3. The pod downloads the recording when it gets a link and uses its default
   voice otherwise. The call runs between the browser and the pod.
4. After the call, the pod sends the score to the backend, and the app
   reads it from `GET /api/v1/calls/<id>`.

There is no test page and no `--voice`. Calls start from the app, or from
`backend_call.py` below.

The pod is on RunPod's network, so it can't reach `localhost`. For a
backend on your computer, `tunnels.py` gives it two public addresses
through Cloudflare quick tunnels (free, no account; install `cloudflared`
with `brew install cloudflared` or `winget install Cloudflare.cloudflared`).
One goes to the backend. The other serves only the signed voice links from
the local Supabase, not the rest of its API.

1. Start the local stack with `npm run dev` at the repository root (see the
   root README). It uses the mock pipeline until step 4.
2. In a second window, leave this running:
   `python3 voice-pipeline/dev/tunnels.py`
   With the hosted Supabase, add `--no-supabase`.
3. `python3 voice-pipeline/dev/pod.py start --backend <backend address it printed>`
4. When the pod is ready, copy its settings and the voice-link address
   from the two scripts into `backend/.env`. Replace the local mock values
   if `npm run setup` wrote them.

   | Setting | Value |
   |---|---|
   | `PIPELINE_WS_URL` | `wss://<pod id>-8001.proxy.runpod.net` |
   | `PIPELINE_HTTP_URL` | `https://<pod id>-8001.proxy.runpod.net` (the bare origin for voice checks) |
   | `PIPELINE_BACKEND_SECRET` | the secret `pod.py` names when the pod is ready: the contents of `~/.tiwwsah/pipeline-backend-secret.txt`, which it makes the first time, or your own `PIPELINE_BACKEND_SECRET`, if you set one when starting the pod |
   | `VOICE_CHECK_MOCK` | `false` |
   | `PIPELINE_SUPABASE_URL` | the voice-link address from `tunnels.py` (leave it out with `--no-supabase`) |

   Then stop `npm run dev` with Ctrl+C and start it again as
   `npm run dev -- --pipeline`. It forces `VOICE_CHECK_MOCK=false`. Shell
   settings take precedence over the file. A local mock WebSocket address
   stops startup. A missing HTTP origin or a literal local mock HTTP origin
   leaves calls available and voice enrollment unavailable.

5. To test a cloned voice, enroll it as the persona before the call. In
   the backend's `/docs`, authorize with the persona's Supabase access
   token and run `POST /api/v1/users/me/voice/script`. Record yourself
   reading the returned `text`, then send the file as `audio`, the returned
   `id` as `script_id`, and your `owner_consent=true` in the multipart form
   for `PUT /api/v1/users/me/voice`. Submit before `expires_at`. See the
   enrollment guide for consent, limits and retries.
   [Voice script check](../../docs/voice-script-check.md#frontend-handoff)

6. Make a call. Until the app can, from `backend/`:

   ```bash
   uv run python ../voice-pipeline/dev/backend_call.py \
       --email alice@example.com --password demo-password
   ```

   It starts a call, plays the three short replies in `dev/replies/` as
   your side of the conversation (or your own WAVs, 16 kHz mono 16-bit,
   listed after the options),
   hangs up and prints the score the backend stored. Local demo accounts
   use the default voice until they enroll with the real pipeline. Each
   call to a friend uses up one consent.

The tunnel addresses change every time `tunnels.py` starts, and a pod keeps
the backend address it was started with, so restart both together.

## Frontend testing

Use the pod ID and token from the link:

- WebSocket: `wss://<pod id>-8001.proxy.runpod.net/ws/calls/<any call id>?token=<token>`
- Result: `https://<pod id>-8001.proxy.runpod.net/api/v1/calls/<call id>?token=<token>`

The messages are in `../PROTOCOL.md`.

## Problems

| Message | Fix |
|---|---|
| "Every GPU that fits is taken right now" | Try again in a few minutes, or add `--community` |
| "`ssh` is not installed" (Windows) | Settings, System, Optional features, add OpenSSH Client |
| "is not really a WAV file inside" | Convert it: `afconvert -f WAVE -d LEI16@24000 -c 1 in.m4a voice.wav` (macOS) or `ffmpeg -i in.m4a -ar 24000 -ac 1 voice.wav` (Windows) |
| "unrecognized arguments" | Put quotes around a path with spaces |
| "Python could not check RunPod's HTTPS certificate" (Mac) | Run `Install Certificates.command` in the Python folder under Applications |
| "RunPod refused the API key (401)" | Ask me for a new key, then run `pod.py --new-key status` |
| Anything else | Send the output to the team chat |

Coding agents: only start or stop pods when the person asks, since each
start costs money.

AI-assisted documentation (written with Claude Code and Codex), cited per the CSC398
AI policy.
