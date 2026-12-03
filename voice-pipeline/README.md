# Voice pipeline

The service that runs a simulated call: speech in, the caller's speech out.
It runs separately from the backend API because it needs a GPU.

- [PROTOCOL.md](PROTOCOL.md): the call WebSocket, message by message.
- [BACKEND.md](BACKEND.md): what the pipeline needs from the backend to start
  a call, hand back its result and check an enrollment recording.
- `mock_server.py`: implements the protocol with no GPU and no models.
- `pipeline/`: the real server. Same WebSocket, real models.

## Run the mock

`npm run dev` and `npm run docker` at the repository root start the mock along with everything
else, and point the backend at it (see [Local development](../README.md#local-development)).

To run it on its own: it only needs FastAPI, so the backend's environment works:

```bash
cd backend
uv run uvicorn --app-dir ../voice-pipeline mock_server:app --port 8001
```

Then `POST http://localhost:8001/api/v1/calls` gives a call `id` and a
`ws_url` to connect to (or connect straight to
`ws://localhost:8001/ws/calls/anything?token=dev`). After the call ends,
`GET http://localhost:8001/api/v1/calls/<id>` returns a canned call result
(see "Call results" in PROTOCOL.md).

What the mock does differently from the real pipeline:

- the caller's voice is a tone, and its lines are fixed
- the transcript is a placeholder, not what was said
- speech is detected by loudness, so it needs a quiet room
- any call ID and any non-empty token are accepted
- `completed` is sent without waiting for the last turn to be played
- call results are canned, not scored from the call

Settings are environment variables, listed at the top of `mock_server.py`.
For example, `MOCK_MAX_SECONDS=20` to see the `time_limit` ending, or
`MOCK_END_AFTER_TURNS=3` to see `completed`.

For enrollment testing, `POST /voice-check` validates the script and WAV and
returns a canned score without authentication. Set `MOCK_VOICE_CHECK_SCORE`,
`MOCK_VOICE_CHECK_DELAY` or `MOCK_VOICE_CHECK_ERROR` to exercise different
responses (see [BACKEND.md](BACKEND.md#5-checking-an-enrollment-recording-post-voice-check)).

## The real pipeline

Run twice on a GPU (2026-11-12 on an L40, 2026-11-16 on an A40), the second
time with a person on the call and a real recorded voice. The caller's
instructions and grading were changed after that second run and evaluated
locally with Qwen3 8B through Ollama. The voice recording clean-up has
automated tests but still needs a GPU listening comparison. The latest
changes have not run on a GPU. Most tests use fake models.

```
microphone -> segmenter -> speech to text -> LLM -> chunker -> voice
```

| File | Does |
|---|---|
| `session.py` | Call protocol, turn-taking, endings, and the voice check route |
| `models.py` | Runs the models in threads, one GPU job at a time |
| `voice_check.py` | Validates enrollment requests and scores script matches |
| `segmenter.py` | Finds where the user stops talking (Silero VAD) |
| `stt.py` | Speech to text (faster-whisper), rejects noise |
| `llm.py` | Streams the reply from vLLM |
| `prompt.py` | The caller's instructions, built from the call context |
| `chunker.py`, `reply_filter.py` | Cut the reply into speakable chunks, keep it to three sentences, filter repeated sentences, and clean it |
| `tts/chatterbox.py` | The voice (Chatterbox). Other engines plug in here, see `parts.py` |
| `tts/voice_prep.py` | Shortens pauses in a voice recording and fixes its level before cloning |
| `tts/served.py` | Ming-3.0-tts and Fish Audio Drama 3, which run as their own server (`TTS_ENGINE=ming` or `drama`) |
| `calls.py` | Where a call's context and voice recording come from, and where its result goes |
| `scoring.py` | Scores a finished call with the LLM and checks the answer |
| `server.py` | Loads the models and starts the server |

Things it guarantees:

- The conversation is held in memory for the call only. It is never written
  to disk or to logs. When the call ends it is scored, and then cleared.
- The score and summary are checked before they leave: they cannot carry an
  email, website or phone number that was said on the call.
- The persona's voice is loaded from their recording for each call and
  dropped when the call ends.
- Any email, website or phone number the caller says is rewritten to a fake
  one (`@example.com`, `555-01xx`).

For test calls on a rented GPU, `dev/` has a development tool that sets
everything up with one command (guide: [dev/POD.md](dev/POD.md)). By hand,
on a GPU machine that already exists:

```bash
bash voice-pipeline/pod/setup.sh   # once: installs everything, starts the LLM
PIPELINE_DEV_TOKEN=... PIPELINE_DEV_VOICE=/path/to/voice.wav \
  bash voice-pipeline/pod/run.sh   # the call server, on port 8000
```

Run like that, every call uses that one token, that one voice recording and
the backend's sample call context, and its result can be read from
`GET /api/v1/calls/<id>?token=...` on the same server. With `PIPELINE_BACKEND_URL` and
`PIPELINE_BACKEND_SECRET` set instead, each call is checked with the backend
(BACKEND.md), and the backend can use the same secret to check an enrollment
WAV at `POST /voice-check`. The check compares the recognized words to the
issued script in memory and returns only the score and model version.
Keep the operator tool's link and token private. Other settings are
environment variables, listed at the top of each module.

## GPU runs so far

As of 2026-12-02.

- 2026-11-16 (A40): a person called it with their own recorded voice; first
  audio about 1.2 s, scoring about 4 s, the `completed` ending worked. Found
  there: the cloned voice sounded little like the speaker, replies ran 10 to
  12 s, the caller changed its story and kept pushing after a yes, and every
  call was graded `recognized_scam` 90.
- 2026-11-17 (L40, then L40S): the caller prompt, reply limits and grading
  `score-v2` worked in calls with a person, on Qwen3-8B and then
  Qwen3-14B-FP8. Qwen3-32B does not fit beside the speech models on 48 GB;
  `pod/setup.sh` now refuses a model that cannot fit.
- Voice: on an H100, Ming-3.0-tts-0.5B and Fish Audio Drama 3 both sounded
  much closer to the speaker than Chatterbox (one listener). Ming was
  preferred then (until 2026-12-02), for its size. Both are wired in as `TTS_ENGINE=ming` and
  `drama` (`tts/served.py`, `pod/voice_engine.sh`, `pod/ming_server.py`).
  Drama 3 needs an 80 GB card.
- 2026-12-02: the team uses Drama, now `pod.py`'s default. On an L40S, Ming
  took about twice as long to make each chunk as the chunk lasts, so the
  caller paused 1 to 4 s between sentences. Drama on an A100 SXM started
  speaking 0.8 to 1 s after the user stopped, and each later chunk was ready
  before the previous one ended.
- `calls.BackendCalls` has not run against the real backend yet; only
  `DevCalls` has.

## Grading checks

The grader extracts the final decision, completed payment, disclosed detail
kinds and observed tactics. Code derives the outcome and clamps the score.
Completed payment or credential disclosure takes precedence over a later
refusal. Missing or malformed evidence triggers a retry. These checks do
not guarantee that the LLM extracted the facts correctly.

For a repeatable check with ten invented calls, including payment followed
by refusal and a request for full marks, run from the repo root where the
pipeline dependencies are installed:

```bash
LLM_URL=http://localhost:11434/v1/chat/completions LLM_MODEL=qwen3:8b \
  python voice-pipeline/eval_grading.py 3
```

This uses an existing Ollama server, prints results and exits unsuccessfully
if any outcome differs from the expected one. It uses synthetic examples
only. Ollama's quantized model and runtime differ from the GPU deployment,
so this does not replace a GPU run.

## Tests

No GPU needed:

```bash
cd backend
uv run --with numpy --with soundfile python -m pytest ../voice-pipeline/tests
```

The backend's environment has no numpy or soundfile, so the `--with` flags add
them for this run; without them the served-engine tests (Ming and Drama) are
skipped. Use `python -m pytest`: plain `pytest` there can miss the added
packages.

AI-assisted documentation (written with Claude Code and Codex), cited per the CSC398 AI
policy.
