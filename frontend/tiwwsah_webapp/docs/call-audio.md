# Live call audio

The live simulation UI in `components/simulation-setup.tsx` connects directly
to the call WebSocket returned by `POST /api/v1/calls`. The complete WebSocket
contract and audio formats remain defined in `voice-pipeline/PROTOCOL.md`.
This page records frontend-specific playback behaviour and tuning values.

## Microphone input

After the server sends `ready`, the browser requests microphone permission and
sends 16 kHz PCM audio through the call WebSocket. Browser echo cancellation,
noise suppression and automatic gain control are enabled for microphone input.
These settings do not change the volume of audio received from the caller.

## Caller audio playback

Caller audio arrives in `audio` messages. A model may send a complete response
as one audio segment or stream a response as several segments. Fish Audio
Drama 3 uses the latter behaviour.

The frontend decodes segments in WebSocket order and schedules them on one Web
Audio timeline. Scheduling is separate from playback completion, allowing the
next segment to be prepared while the preceding segment is still playing. The
segments are played directly back-to-back with no per-segment filters, fades or
overlap. Applying a fade to every streamed segment caused repeating volume
changes, while waiting for each segment's `ended` event caused audible gaps.

The first segment of every caller turn receives a 180 ms scheduling lead. This
small prebuffer gives subsequent Drama segments time to arrive and decode,
avoiding an underrun near the beginning of a response. Ming and other engines
can use the same path safely; a single-segment response simply starts 180 ms
later.

The frontend waits for all scheduled audio in a turn to finish before sending
the protocol's `played` acknowledgement.

## Call ambience

The interface generates a quiet, looping telephone-band noise floor so pauses
between generated speech do not switch to complete digital silence. Its volume
is controlled near the top of `components/simulation-setup.tsx`:

```ts
const CALL_AMBIENCE_LEVEL = 0.024;
```

Lower values make it quieter and `0` disables it. The generated noise is
filtered between approximately 180 Hz and 3,400 Hz in `startCallAmbience()`.
The Speaker control mutes both caller audio and ambience.

## Tuning and troubleshooting

- Repeating volume swells normally indicate gain automation or fades being
  applied independently to streamed segments.
- A click at every segment boundary normally indicates a gap, overlap or
  discontinuity between segments.
- A click only near the second word of a response normally indicates that the
  second segment was not ready when the first ended. Adjust the initial
  prebuffer before changing the audio samples themselves.
- If audio sounds correct in the pipeline development client but not in the
  app, compare browser scheduling and processing before changing the voice
  engine.

Any larger protocol or audio-format change should be made against
`voice-pipeline/PROTOCOL.md`, rather than inferred in the frontend.

AI-assisted documentation (written with Codex), cited per the CSC398 AI policy.
