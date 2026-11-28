"use client";

// AI-assisted code (written with Codex), cited per the CSC398 AI policy.

import { apiFetch } from "@/lib/api-fetch";
import { formatCallDuration, useCallSession } from "@/components/call-session-provider";
import type { ActiveCall } from "@/components/call-session-provider";
import {
  Check,
  ChevronDown,
  CircleCheck,
  Clock3,
  LoaderCircle,
  Mic,
  MicOff,
  PhoneCall,
  PhoneIncoming,
  PhoneOff,
  Send,
  ShieldCheck,
  Sparkles,
  UserRound,
  UsersRound,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";

type PublicUser = {
  user_id: string;
  username: string;
  first_name: string;
  last_name: string;
  verified: boolean;
};

type Friend = PublicUser & { friends_since: string };
type Scenario = {
  id: string;
  built_in: boolean;
  title: string;
  category: string;
  difficulty: "easy" | "medium" | "hard";
  description: string;
  system_prompt: string | null;
  red_flags: string[];
  max_duration_seconds: number;
  created_at: string;
  updated_at: string;
};
type Consent = {
  id: string;
  direction: "incoming" | "outgoing";
  user: PublicUser;
  status: "pending" | "accepted" | "declined" | "revoked";
  requested_at: string;
  responded_at: string | null;
  expires_at: string | null;
  used_at: string | null;
  usable: boolean;
};
type Page<T> = { items: T[]; limit: number; offset: number };
type ApiError = { detail?: { code?: string; message?: string } };
type ScenarioFilter = "preset" | "custom";
type CallStartResponse = { id: string; ws_url: string };
type TranscriptMessage = { id: string; speaker: "caller" | "user"; text: string };
type LocalSpeechState = "idle" | "speaking" | "processing";
type CallConnectionState = "connecting" | "connected" | "ending" | "ended" | "error";
type PendingCall = Omit<ActiveCall, "id" | "wsUrl" | "startedAt"> & {
  consentId: string;
  scenarioId: string;
  personaUserId?: string;
};
type ServerMessage = {
  type: string;
  turn_id?: number;
  text?: string;
  audio?: string;
  code?: string;
  message?: string;
  reason?: string;
};

const API_URL = process.env.NEXT_PUBLIC_API_URL;
const PAGE_SIZE = 100;
const CALL_AMBIENCE_LEVEL = 0.024;
// Stable UUID sentinels for the backend's future generic test-caller path.
export const TEST_CALLER_USER_ID = "00000000-0000-0000-0000-000000000001";
export const TEST_CALLER_CONSENT_ID = "00000000-0000-0000-0000-000000000002";
const TEST_CALLER: PublicUser = {
  user_id: TEST_CALLER_USER_ID,
  username: "john-doe",
  first_name: "John",
  last_name: "Doe",
  verified: true,
};

async function readResponse<T>(response: Response): Promise<T> {
  if (response.ok) return response.json() as Promise<T>;
  const error = await response.json().catch(() => null) as ApiError | null;
  throw new Error(error?.detail?.message ?? `Request failed (${response.status}).`);
}

function displayName(user: PublicUser) {
  return `${user.first_name} ${user.last_name}`.trim();
}

function initials(user: PublicUser) {
  return `${user.first_name[0] ?? ""}${user.last_name[0] ?? ""}`.toUpperCase();
}

function categoryLabel(value: string) {
  return value.split("_").map((word) => word[0]?.toUpperCase() + word.slice(1)).join(" ");
}

function expiryLabel(value: string | null) {
  if (!value) return "Expiry unavailable";
  return `Available until ${new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(value))}`;
}

function pcm16At16K(samples: Float32Array, sourceRate: number) {
  const ratio = sourceRate / 16_000;
  const output = new Int16Array(Math.floor(samples.length / ratio));
  for (let index = 0; index < output.length; index += 1) {
    const start = Math.floor(index * ratio);
    const end = Math.min(samples.length, Math.floor((index + 1) * ratio));
    let sum = 0;
    for (let sourceIndex = start; sourceIndex < end; sourceIndex += 1) sum += samples[sourceIndex];
    const sample = Math.max(-1, Math.min(1, sum / Math.max(1, end - start)));
    output[index] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
  }
  return output;
}

function decodeBase64(value: string) {
  const binary = window.atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes.buffer;
}

function MicrophoneWaveform({ muted, stream }: { muted: boolean; stream: MediaStream | null }) {
  const barsRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!stream) return;
    let animationFrame = 0;
    const visualContext = new AudioContext();
    const source = visualContext.createMediaStreamSource(stream);
    const analyser = visualContext.createAnalyser();
    analyser.fftSize = 128;
    analyser.smoothingTimeConstant = 0.78;
    source.connect(analyser);
    const frequencies = new Uint8Array(analyser.frequencyBinCount);

    function draw() {
      analyser.getByteFrequencyData(frequencies);
      const bars = barsRef.current?.children;
      if (bars) {
        const center = (bars.length - 1) / 2;
        for (let index = 0; index < bars.length; index += 1) {
          const distanceFromCenter = Math.abs(index - center) / Math.max(1, center);
          const frequencyIndex = Math.min(frequencies.length - 1, Math.floor(distanceFromCenter * frequencies.length * 0.7));
          const strength = muted ? 0 : frequencies[frequencyIndex] / 255;
          const scale = Math.max(0.16, Math.min(1, 0.16 + strength * 1.45));
          (bars[index] as HTMLElement).style.transform = `scaleY(${scale})`;
          (bars[index] as HTMLElement).style.opacity = `${0.45 + strength * 0.55}`;
        }
      }
      animationFrame = window.requestAnimationFrame(draw);
    }
    draw();
    return () => {
      window.cancelAnimationFrame(animationFrame);
      source.disconnect();
      void visualContext.close();
    };
  }, [muted, stream]);

  return (
    <div className="microphone-visualizer">
      <div className={`call-waveform ${!stream ? "call-waveform-idle" : ""}`} ref={barsRef} role="img" aria-label={stream ? "Live microphone audio level" : "Connecting microphone"}>
        {Array.from({ length: 21 }, (_, index) => <span key={index} />)}
      </div>
      {!stream && <small>Connecting microphone…</small>}
    </div>
  );
}

function LiveTranscript({ messages, localSpeechState }: { messages: TranscriptMessage[]; localSpeechState: LocalSpeechState }) {
  const messagesRef = useRef<HTMLDivElement>(null);
  const stickToBottomRef = useRef(true);

  useEffect(() => {
    if (!stickToBottomRef.current) return;
    const scrollFrame = window.requestAnimationFrame(() => {
      const container = messagesRef.current;
      if (container) container.scrollTop = container.scrollHeight;
    });
    return () => window.cancelAnimationFrame(scrollFrame);
  }, [messages, localSpeechState]);

  return (
    <section className="live-transcript" aria-label="Live conversation transcript">
      <div
        className="transcript-messages"
        ref={messagesRef}
        aria-live="polite"
        onScroll={(event) => {
          const container = event.currentTarget;
          stickToBottomRef.current = container.scrollHeight - container.scrollTop - container.clientHeight < 24;
        }}
      >
        {messages.map((message) => (
          <div className={`transcript-message transcript-${message.speaker}-message`} key={message.id}>
            <small>{message.speaker === "user" ? "You" : "Caller"}</small><p>{message.text}</p>
          </div>
        ))}
        {localSpeechState !== "idle" && <div className="transcript-message transcript-user-message transcript-interim">
          <small>You · {localSpeechState}</small>
          <p>{localSpeechState === "speaking" ? "Listening…" : "Processing…"}</p>
        </div>}
      </div>
    </section>
  );
}

function useCallConnection({
  call,
  muted,
  speakerEnabled,
  onEnded,
}: {
  call: ActiveCall;
  muted: boolean;
  speakerEnabled: boolean;
  onEnded: (reason: string) => void;
}) {
  const [connectionState, setConnectionState] = useState<CallConnectionState>(call.initialError ? "error" : "connecting");
  const [connectionError, setConnectionError] = useState(call.initialError ?? "");
  const [messages, setMessages] = useState<TranscriptMessage[]>([]);
  const [microphoneStream, setMicrophoneStream] = useState<MediaStream | null>(null);
  const [localSpeechState, setLocalSpeechState] = useState<LocalSpeechState>("idle");
  const socketRef = useRef<WebSocket | null>(null);
  const inputContextRef = useRef<AudioContext | null>(null);
  const outputContextRef = useRef<AudioContext | null>(null);
  const ambienceGainRef = useRef<GainNode | null>(null);
  const playbackRef = useRef<Promise<void>>(Promise.resolve());
  const mutedRef = useRef(muted);
  const speakerRef = useRef(speakerEnabled);
  const endedRef = useRef(false);
  const speakingRef = useRef(false);
  const silentFramesRef = useRef(0);
  const onEndedRef = useRef(onEnded);

  useEffect(() => { mutedRef.current = muted; }, [muted]);
  useEffect(() => {
    speakerRef.current = speakerEnabled;
    const ambience = ambienceGainRef.current;
    const context = outputContextRef.current;
    if (ambience && context) {
      ambience.gain.cancelScheduledValues(context.currentTime);
      ambience.gain.setTargetAtTime(speakerEnabled ? CALL_AMBIENCE_LEVEL : 0, context.currentTime, 0.04);
    }
  }, [speakerEnabled]);
  useEffect(() => { onEndedRef.current = onEnded; }, [onEnded]);

  useEffect(() => {
    if (call.initialError) return;
    let disposed = false;
    let processor: ScriptProcessorNode | null = null;
    let microphoneSource: MediaStreamAudioSourceNode | null = null;
    let silentGain: GainNode | null = null;
    let stream: MediaStream | null = null;
    let socket: WebSocket | null = null;
    let ambienceSource: AudioBufferSourceNode | null = null;

    function send(message: object) {
      if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
    }

    function addCallerText(turnId: number, text: string) {
      const cleanText = text.trim();
      if (!cleanText) return;
      const id = `caller-${turnId}`;
      setMessages((current) => {
        const existing = current.find((message) => message.id === id);
        if (!existing) return [...current, { id, speaker: "caller", text: cleanText }];
        return current.map((message) => message.id === id
          ? { ...message, text: `${message.text} ${cleanText}`.trim() }
          : message);
      });
    }

    async function startCallAmbience() {
      if (disposed) return;
      const outputContext = outputContextRef.current ?? new AudioContext();
      outputContextRef.current = outputContext;
      if (outputContext.state === "suspended") await outputContext.resume();
      if (ambienceGainRef.current || disposed) return;

      // A quiet, telephone-band noise floor prevents generated clips from
      // switching abruptly between recorded room noise and digital silence.
      const seconds = 2;
      const noise = outputContext.createBuffer(1, outputContext.sampleRate * seconds, outputContext.sampleRate);
      const samples = noise.getChannelData(0);
      let previous = 0;
      for (let index = 0; index < samples.length; index += 1) {
        const white = Math.random() * 2 - 1;
        previous = previous * 0.86 + white * 0.14;
        samples[index] = previous;
      }
      const source = outputContext.createBufferSource();
      const highPass = outputContext.createBiquadFilter();
      const lowPass = outputContext.createBiquadFilter();
      const gain = outputContext.createGain();
      source.buffer = noise;
      source.loop = true;
      highPass.type = "highpass";
      highPass.frequency.value = 180;
      lowPass.type = "lowpass";
      lowPass.frequency.value = 3_400;
      gain.gain.setValueAtTime(0, outputContext.currentTime);
      gain.gain.linearRampToValueAtTime(speakerRef.current ? CALL_AMBIENCE_LEVEL : 0, outputContext.currentTime + 0.3);
      source.connect(highPass);
      highPass.connect(lowPass);
      lowPass.connect(gain);
      gain.connect(outputContext.destination);
      ambienceGainRef.current = gain;
      ambienceSource = source;
      source.start();
    }

    async function playChunk(encodedAudio: string) {
      if (!speakerRef.current || disposed) return;
      const outputContext = outputContextRef.current ?? new AudioContext();
      outputContextRef.current = outputContext;
      if (outputContext.state === "suspended") await outputContext.resume();
      const buffer = await outputContext.decodeAudioData(decodeBase64(encodedAudio));
      if (disposed || !speakerRef.current) return;
      await new Promise<void>((resolve) => {
        const source = outputContext.createBufferSource();
        const clipHighPass = outputContext.createBiquadFilter();
        const clipGain = outputContext.createGain();
        source.buffer = buffer;
        // A small scheduling lead gives Web Audio time to prepare the source,
        // avoiding a discontinuity on the exact frame playback begins.
        const startAt = outputContext.currentTime + 0.018;
        const endAt = startAt + buffer.duration;
        const fadeIn = Math.min(0.095, buffer.duration / 4);
        const fadeOut = Math.min(0.28, buffer.duration / 4);
        const curveSteps = 32;
        const fadeInCurve = new Float32Array(curveSteps);
        const fadeOutCurve = new Float32Array(curveSteps);
        for (let index = 0; index < curveSteps; index += 1) {
          const progress = index / (curveSteps - 1);
          fadeInCurve[index] = Math.sin(progress * Math.PI / 2);
          // Begin lowering the clip earlier and approach silence with a zero
          // slope, so its noise floor does not visibly "snap" off at the end.
          fadeOutCurve[index] = 1 - progress * progress * (3 - 2 * progress);
        }
        clipHighPass.type = "highpass";
        clipHighPass.frequency.value = 110;
        clipHighPass.Q.value = 0.7;
        clipGain.gain.setValueAtTime(0, startAt);
        clipGain.gain.setValueCurveAtTime(fadeInCurve, startAt, fadeIn);
        clipGain.gain.setValueAtTime(1, Math.max(startAt + fadeIn, endAt - fadeOut));
        clipGain.gain.setValueCurveAtTime(fadeOutCurve, endAt - fadeOut, fadeOut);
        source.connect(clipHighPass);
        clipHighPass.connect(clipGain);
        clipGain.connect(outputContext.destination);
        source.onended = () => resolve();
        source.start(startAt);
      });
    }

    async function startMicrophone() {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      if (disposed) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      setMicrophoneStream(stream);
      const inputContext = new AudioContext();
      inputContextRef.current = inputContext;
      await inputContext.resume();
      microphoneSource = inputContext.createMediaStreamSource(stream);
      processor = inputContext.createScriptProcessor(2048, 1, 1);
      silentGain = inputContext.createGain();
      silentGain.gain.value = 0;
      microphoneSource.connect(processor);
      processor.connect(silentGain);
      silentGain.connect(inputContext.destination);
      processor.onaudioprocess = (event) => {
        const samples = event.inputBuffer.getChannelData(0);
        if (mutedRef.current) {
          if (speakingRef.current) {
            speakingRef.current = false;
            setLocalSpeechState("idle");
          }
          return;
        }
        let energy = 0;
        for (let index = 0; index < samples.length; index += 1) energy += samples[index] * samples[index];
        const audible = Math.sqrt(energy / samples.length) >= 0.018;
        if (audible) {
          silentFramesRef.current = 0;
          if (!speakingRef.current) {
            speakingRef.current = true;
            setLocalSpeechState("speaking");
          }
        } else if (speakingRef.current) {
          silentFramesRef.current += 1;
          if (silentFramesRef.current >= 8) {
            speakingRef.current = false;
            setLocalSpeechState("processing");
          }
        }
        if (socket?.readyState !== WebSocket.OPEN) return;
        const pcm = pcm16At16K(samples, inputContext.sampleRate);
        socket.send(pcm.buffer);
      };
    }

    function handleMessage(event: MessageEvent) {
      if (disposed) return;
      if (typeof event.data !== "string") return;
      let message: ServerMessage;
      try {
        message = JSON.parse(event.data) as ServerMessage;
      } catch {
        setConnectionError("The call server sent an unreadable response.");
        return;
      }

      if (message.type === "ready") {
        void startMicrophone()
          .then(() => {
            if (disposed) return;
            void startCallAmbience();
            send({ type: "answered" });
            setConnectionState("connected");
          })
          .catch(() => {
            setConnectionState("error");
            setConnectionError("Microphone access is required for a simulation call.");
            send({ type: "hangup" });
          });
        return;
      }
      if (message.type === "speech_end") {
        speakingRef.current = false;
        setLocalSpeechState("processing");
        return;
      }
      if (message.type === "transcript" && message.turn_id !== undefined && message.text?.trim()) {
        setLocalSpeechState("idle");
        setMessages((current) => [...current, {
          id: `user-${message.turn_id}`,
          speaker: "user",
          text: message.text!.trim(),
        }]);
        return;
      }
      if (message.type === "audio" && message.turn_id !== undefined) {
        setLocalSpeechState("idle");
        if (message.text) addCallerText(message.turn_id, message.text);
        if (message.audio) {
          playbackRef.current = playbackRef.current
            .then(() => playChunk(message.audio!))
            .catch(() => setConnectionError("A caller audio segment could not be played."));
        }
        return;
      }
      if (message.type === "turn_done" && message.turn_id !== undefined) {
        const turnId = message.turn_id;
        playbackRef.current.then(() => send({ type: "played", turn_id: turnId }));
        return;
      }
      if (message.type === "error") {
        setConnectionError(message.message ?? "The call server reported an error.");
        return;
      }
      if (message.type === "call_ended") {
        endedRef.current = true;
        setConnectionState("ended");
        onEndedRef.current(message.reason ?? "completed");
      }
    }
    function handleError() {
      if (disposed) return;
      setConnectionState("error");
      setConnectionError("Unable to connect to the simulation call server.");
    }
    function handleClose(event: CloseEvent) {
      if (!disposed && !endedRef.current && event.code !== 1000) {
        setConnectionState("error");
        setConnectionError(event.code === 4401
          ? "This call link expired. Please start a new call."
          : "The simulation call disconnected unexpectedly.");
      }
    }

    // React replays effects once in development. Waiting one task prevents that
    // discarded mount from consuming the backend's one-use call token.
    const connectTimer = window.setTimeout(() => {
      if (disposed) return;
      socket = new WebSocket(call.wsUrl);
      socketRef.current = socket;
      socket.onmessage = handleMessage;
      socket.onerror = handleError;
      socket.onclose = handleClose;
    }, 0);

    return () => {
      disposed = true;
      window.clearTimeout(connectTimer);
      processor?.disconnect();
      microphoneSource?.disconnect();
      silentGain?.disconnect();
      stream?.getTracks().forEach((track) => track.stop());
      if (socket) {
        socket.onmessage = null;
        socket.onerror = null;
        socket.onclose = null;
        if (socket.readyState === WebSocket.OPEN && !endedRef.current) socket.send(JSON.stringify({ type: "hangup" }));
        socket.close();
      }
      if (socketRef.current === socket) socketRef.current = null;
      if (inputContextRef.current) void inputContextRef.current.close();
      try { ambienceSource?.stop(); } catch { /* The audio context may already be closed. */ }
      if (outputContextRef.current) void outputContextRef.current.close();
      ambienceGainRef.current = null;
    };
  }, [call.id, call.initialError, call.wsUrl]);

  const hangUp = useCallback(() => {
    if (connectionState === "ending" || connectionState === "ended") return;
    setConnectionState("ending");
    const socket = socketRef.current;
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "hangup" }));
    else onEndedRef.current("hangup");
  }, [connectionState]);

  return { connectionState, connectionError, messages, microphoneStream, localSpeechState, hangUp };
}

function ActiveCallInterface({
  call,
  elapsedSeconds,
  muted,
  speakerEnabled,
  onMutedChange,
  onSpeakerChange,
  onEnded,
}: {
  call: ActiveCall;
  elapsedSeconds: number;
  muted: boolean;
  speakerEnabled: boolean;
  onMutedChange: () => void;
  onSpeakerChange: () => void;
  onEnded: (reason: string) => void;
}) {
  const { connectionState, connectionError, messages, microphoneStream, localSpeechState, hangUp } = useCallConnection({
    call,
    muted,
    speakerEnabled,
    onEnded,
  });

  return (
    <section className="page active-call-page">
      <header className="active-call-header">
        <div><p className="eyebrow">Live simulation</p><h1>Simulated Call</h1></div>
      </header>

      <div className="call-interface">
        <main className="call-stage">
          <div className="call-avatar">{call.callerInitials}</div>
          <p className="call-role">Simulated caller</p>
          <h2>{call.callerName}</h2>
          <p className="call-scenario">{call.scenario.title}</p>
          <time className="call-timer" aria-label={`Call duration ${formatCallDuration(elapsedSeconds)}`}>{formatCallDuration(elapsedSeconds)}</time>

          {connectionError && <p className="call-connection-error" role="alert">{connectionError}</p>}
          {connectionState === "connecting" && !connectionError && <p className="call-connection-status">Preparing the caller…</p>}
          <LiveTranscript messages={messages} localSpeechState={connectionState === "connected" ? localSpeechState : "idle"} />
          <MicrophoneWaveform muted={muted} stream={microphoneStream} />

          <div className="call-controls" aria-label="Call controls">
            <button type="button" className={muted ? "call-control-active" : ""} onClick={onMutedChange} aria-pressed={muted} disabled={connectionState !== "connected"}>
              {muted ? <MicOff aria-hidden="true" /> : <Mic aria-hidden="true" />}<span>{muted ? "Unmute" : "Mute"}</span>
            </button>
            <button type="button" className="end-call-button" onClick={hangUp} disabled={connectionState === "ending" || connectionState === "ended"}>
              <PhoneOff aria-hidden="true" /><span>{connectionState === "ending" ? "Ending…" : "End call"}</span>
            </button>
            <button type="button" className={!speakerEnabled ? "call-control-active" : ""} onClick={onSpeakerChange} aria-pressed={!speakerEnabled}>
              {speakerEnabled ? <Volume2 aria-hidden="true" /> : <VolumeX aria-hidden="true" />}<span>Speaker</span>
            </button>
          </div>
        </main>

        <aside className="call-context-panel">
          <p className="eyebrow">During the call</p>
          <h2>Stay alert</h2>
          <p>Respond naturally and notice moments that create urgency, fear, secrecy, or pressure.</p>
          <div className="call-context-item"><small>Scenario</small><strong>{call.scenario.title}</strong></div>
          <div className="call-context-item"><small>Difficulty</small><strong className={`difficulty difficulty-${call.scenario.difficulty}`}>{call.scenario.difficulty}</strong></div>
          <div className="call-context-item"><small>Maximum duration</small><strong>{Math.round(call.scenario.maxDurationSeconds / 60)} minutes</strong></div>
          <div className="call-safety-note"><ShieldCheck aria-hidden="true" /><p>You are in control. End the simulation whenever you feel uncomfortable.</p></div>
        </aside>
      </div>
    </section>
  );
}

export function SimulationSetup() {
  const router = useRouter();
  const { activeCall, elapsedSeconds, startCall, endCall: endActiveCall } = useCallSession();
  const [scenarios, setScenarios] = useState<Scenario[]>([]);
  const [friends, setFriends] = useState<Friend[]>([]);
  const [consents, setConsents] = useState<Consent[]>([]);
  const [pendingConsents, setPendingConsents] = useState<Consent[]>([]);
  const [scenarioFilter, setScenarioFilter] = useState<ScenarioFilter>("preset");
  const [selectedScenarioId, setSelectedScenarioId] = useState("");
  const [scenarioOpen, setScenarioOpen] = useState(false);
  const [selectedConsentId, setSelectedConsentId] = useState("");
  const [useFriend, setUseFriend] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [busyFriendId, setBusyFriendId] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [incomingCall, setIncomingCall] = useState<PendingCall | null>(null);
  const [isStartingCall, setIsStartingCall] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [speakerEnabled, setSpeakerEnabled] = useState(true);
  const [isGeneratingSummary, setIsGeneratingSummary] = useState(false);
  const summaryRedirectTimerRef = useRef<number | null>(null);

  useEffect(() => () => {
    if (summaryRedirectTimerRef.current !== null) window.clearTimeout(summaryRedirectTimerRef.current);
  }, []);

  const loadSetup = useCallback(async () => {
    if (!API_URL) throw new Error("NEXT_PUBLIC_API_URL is not configured.");
    setIsLoading(true);
    setError("");
    try {
      const params = `limit=${PAGE_SIZE}&offset=0`;
      const responses = await Promise.all([
        apiFetch(`${API_URL}/api/v1/scenarios?${params}`, "GET"),
        apiFetch(`${API_URL}/api/v1/friends?${params}`, "GET"),
        apiFetch(`${API_URL}/api/v1/consents?${params}`, "GET"),
        apiFetch(`${API_URL}/api/v1/consents/requests?direction=outgoing&${params}`, "GET"),
      ]);
      const [scenarioPage, friendPage, consentPage, pendingPage] = await Promise.all([
        readResponse<Page<Scenario>>(responses[0]),
        readResponse<Page<Friend>>(responses[1]),
        readResponse<Page<Consent>>(responses[2]),
        readResponse<Page<Consent>>(responses[3]),
      ]);
      setScenarios(scenarioPage.items);
      setFriends(friendPage.items);
      setConsents(consentPage.items);
      setPendingConsents(pendingPage.items);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Unable to load simulation options.");
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    const loadTimer = window.setTimeout(() => { void loadSetup(); }, 0);
    return () => window.clearTimeout(loadTimer);
  }, [loadSetup]);

  const presetScenarios = useMemo(() => scenarios.filter((scenario) => scenario.built_in), [scenarios]);
  const customScenarios = useMemo(() => scenarios.filter((scenario) => !scenario.built_in), [scenarios]);
  const filteredScenarios = scenarioFilter === "preset" ? presetScenarios : customScenarios;

  const availableConsents = consents.filter((consent) => consent.usable);
  const pendingByFriend = new Map(pendingConsents.map((consent) => [consent.user.user_id, consent]));
  const availableByFriend = new Map(availableConsents.map((consent) => [consent.user.user_id, consent]));
  const selectedScenario = scenarios.find((scenario) => scenario.id === selectedScenarioId);
  const selectedConsent = availableConsents.find((consent) => consent.id === selectedConsentId);
  const isTestCallerSelected = selectedConsentId === TEST_CALLER_CONSENT_ID;
  const selectedCaller = isTestCallerSelected ? TEST_CALLER : selectedConsent?.user;
  const isReadyToCall = Boolean(selectedScenario && selectedCaller);

  async function requestConsent(friend: Friend) {
    if (!API_URL) return;
    setBusyFriendId(friend.user_id);
    setError("");
    setNotice("");
    try {
      const response = await apiFetch(`${API_URL}/api/v1/consents`, "POST", { consenter_user_id: friend.user_id });
      const consent = await readResponse<Consent>(response);
      setPendingConsents((current) => [consent, ...current]);
      setNotice(`Consent request sent to ${displayName(friend)}.`);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Unable to request consent.");
    } finally {
      setBusyFriendId("");
    }
  }

  async function answerIncomingCall() {
    if (!API_URL || !incomingCall || isStartingCall) return;
    setIsStartingCall(true);
    setError("");
    try {
      const response = await apiFetch(`${API_URL}/api/v1/calls`, "POST", {
        consent_id: incomingCall.consentId,
        scenario_id: incomingCall.scenarioId,
        ...(incomingCall.personaUserId ? { persona_user_id: incomingCall.personaUserId } : {}),
      });
      const createdCall = await readResponse<CallStartResponse>(response);
      startCall({
        id: createdCall.id,
        wsUrl: createdCall.ws_url,
        callerName: incomingCall.callerName,
        callerInitials: incomingCall.callerInitials,
        scenario: incomingCall.scenario,
      });
      setIncomingCall(null);
    } catch (startError) {
      const message = startError instanceof Error ? startError.message : "Unable to start the simulation call.";
      if (incomingCall.personaUserId === TEST_CALLER_USER_ID) {
        startCall({
          id: `test-caller-${Date.now()}`,
          wsUrl: "",
          initialError: message,
          callerName: incomingCall.callerName,
          callerInitials: incomingCall.callerInitials,
          scenario: incomingCall.scenario,
        });
      } else {
        setError(message);
      }
      setIncomingCall(null);
    } finally {
      setIsStartingCall(false);
    }
  }

  function finishCall(reason: string) {
    const completedCallId = activeCall?.id;
    setIsMuted(false);
    setSpeakerEnabled(true);
    setSelectedConsentId("");
    if (completedCallId && reason !== "hangup" && reason !== "error") {
      setIsGeneratingSummary(true);
      summaryRedirectTimerRef.current = window.setTimeout(() => {
        endActiveCall();
        router.push(`/history?call=${encodeURIComponent(completedCallId)}`);
      }, 5_000);
      return;
    }
    endActiveCall();
    setNotice(reason === "error"
      ? "The simulation ended because the call server encountered an error."
      : "The simulation has ended. Your results will be available in call history shortly.");
    void loadSetup();
  }

  if (activeCall) {
    return <>
      <ActiveCallInterface
        call={activeCall}
        elapsedSeconds={elapsedSeconds}
        muted={isMuted}
        speakerEnabled={speakerEnabled}
        onMutedChange={() => setIsMuted((current) => !current)}
        onSpeakerChange={() => setSpeakerEnabled((current) => !current)}
        onEnded={finishCall}
      />
      {isGeneratingSummary && <section className="summary-generation-page">
        <div className="summary-generation-card" role="status" aria-live="polite">
          <span className="summary-generation-icon"><Check aria-hidden="true" /></span>
          <p className="eyebrow">Simulation complete</p>
          <h1>Call ended</h1>
          <div className="summary-generation-progress"><LoaderCircle className="spin" aria-hidden="true" /><span>Generating your summary…</span></div>
          <p>We’re reviewing the conversation and preparing your personalized feedback.</p>
        </div>
      </section>}
    </>;
  }

  return (
    <section className="page simulation-page">
      <header className="page-header simulation-header">
        <div>
          <p className="eyebrow">Practice safely</p>
          <h1>New Simulation</h1>
          <p>Choose a scam scenario and an approved friend profile. You can review everything before a call begins.</p>
        </div>
        <div className="simulation-safety"><ShieldCheck aria-hidden="true" /><span><strong>Consent first</strong>Friends stay in control of how their identity is used.</span></div>
      </header>

      {error && <div className="friends-alert friends-alert-error simulation-alert" role="alert"><X aria-hidden="true" /><p>{error}</p><button type="button" onClick={() => void loadSetup()}>Try again</button></div>}
      {notice && <div className="friends-alert friends-alert-success simulation-alert" role="status"><CircleCheck aria-hidden="true" /><p>{notice}</p></div>}

      {incomingCall && <div className="incoming-call-backdrop" role="presentation">
        <section className="incoming-call-popup" role="dialog" aria-modal="true" aria-labelledby="incoming-call-title">
          <div className="incoming-call-icon"><PhoneIncoming aria-hidden="true" /></div>
          <p>Incoming simulation call</p>
          <h2 id="incoming-call-title">{incomingCall.callerName}</h2>
          <span>{incomingCall.scenario.title}</span>
          <div className="incoming-call-actions">
            <button type="button" className="decline-incoming-call" onClick={() => setIncomingCall(null)} disabled={isStartingCall}><PhoneOff aria-hidden="true" /><span>Decline</span></button>
            <button type="button" className="answer-incoming-call" onClick={() => void answerIncomingCall()} disabled={isStartingCall}>{isStartingCall ? <LoaderCircle className="spin" aria-hidden="true" /> : <PhoneCall aria-hidden="true" />}<span>{isStartingCall ? "Connecting…" : "Answer"}</span></button>
          </div>
        </section>
      </div>}

      {isLoading ? <div className="simulation-loading"><LoaderCircle className="spin" aria-hidden="true" /><h2>Preparing your simulation options…</h2></div> : (
        <div className="simulation-layout">
          <main className="simulation-main">
            <section className="simulation-card">
              <button type="button" className="simulation-section-heading simulation-section-toggle" aria-expanded={scenarioOpen} onClick={() => setScenarioOpen((current) => !current)}>
                <span>1</span>
                <div><div className="simulation-heading-line"><h2>Choose a scenario</h2><small className="required-step">Required</small></div><p>{selectedScenario ? `Selected: ${selectedScenario.title}` : "Select a preset or one of the custom scenarios you created."}</p></div>
                <ChevronDown className="simulation-toggle-chevron" aria-hidden="true" />
              </button>
              {scenarioOpen && <div className="scenario-dropdown-content">
                <div className="scenario-filters" role="tablist" aria-label="Scenario type">
                  {(["preset", "custom"] as const).map((filter) => <button key={filter} type="button" role="tab" aria-selected={scenarioFilter === filter} className={scenarioFilter === filter ? "scenario-filter-active" : ""} onClick={() => setScenarioFilter(filter)}>{filter === "preset" ? "Presets" : "My scenarios"}</button>)}
                </div>
                {filteredScenarios.length ? <div className="scenario-grid">{filteredScenarios.map((scenario) => (
                  <button key={scenario.id} type="button" className={`scenario-option ${selectedScenarioId === scenario.id ? "scenario-option-selected" : ""}`} onClick={() => setSelectedScenarioId(scenario.id)} aria-pressed={selectedScenarioId === scenario.id}>
                    <div className="scenario-option-top"><span className="scenario-type"><Sparkles aria-hidden="true" />{scenario.built_in ? "Preset" : "Custom"}</span><span className={`difficulty difficulty-${scenario.difficulty}`}>{scenario.difficulty}</span></div>
                    <h3>{scenario.title}</h3><p>{scenario.description}</p>
                    <div className="scenario-meta"><span>{categoryLabel(scenario.category)}</span><span>{Math.round(scenario.max_duration_seconds / 60)} min max</span></div>
                    <span className="scenario-check"><Check aria-hidden="true" /></span>
                  </button>
                ))}</div> : <div className="simulation-inline-empty"><Sparkles aria-hidden="true" /><div><h3>No custom scenarios yet</h3><p>Your scenarios will appear here after you create them from the Scenarios tab.</p></div></div>}
              </div>}
            </section>

            <section className="simulation-card">
              <button
                type="button"
                className="simulation-section-heading simulation-section-toggle"
                aria-expanded={useFriend}
                onClick={() => { const nextValue = !useFriend; setUseFriend(nextValue); if (!nextValue) setSelectedConsentId(""); }}
              >
                <span>2</span>
                <div><div className="simulation-heading-line"><h2>Choose your caller</h2><small className="required-step">Required</small></div><p>{useFriend ? "Request consent or choose a friend who has already approved your request." : "Choose an approved friend before starting the call."}</p></div>
                <ChevronDown className="simulation-toggle-chevron" aria-hidden="true" />
              </button>
              {useFriend && <div className="consent-columns">
                <div className="consent-column">
                  <div className="consent-column-heading"><div><h3>Request consent</h3><p>Friends you can ask to join a simulation.</p></div><span>{friends.length}</span></div>
                  {friends.length ? <div className="simulation-friend-list">{friends.map((friend) => {
                    const pending = pendingByFriend.get(friend.user_id);
                    const available = availableByFriend.get(friend.user_id);
                    return <article className="simulation-friend-row" key={friend.user_id}>
                      <div className="friend-avatar">{initials(friend)}</div><div className="friend-identity"><h3>{displayName(friend)}</h3><p>@{friend.username}</p></div>
                      {available ? <span className="consent-state consent-state-approved"><CircleCheck aria-hidden="true" />Approved</span> : pending ? <span className="consent-state"><Clock3 aria-hidden="true" />Pending</span> : <button className="request-consent-button" type="button" disabled={busyFriendId !== ""} onClick={() => void requestConsent(friend)}>{busyFriendId === friend.user_id ? <LoaderCircle className="spin" aria-hidden="true" /> : <Send aria-hidden="true" />}{busyFriendId === friend.user_id ? "Sending…" : "Request"}</button>}
                    </article>;
                  })}</div> : <div className="simulation-inline-empty"><UsersRound aria-hidden="true" /><div><h3>No friends available</h3><p>Add friends from the Friends tab before requesting consent.</p></div></div>}
                </div>
                <div className="consent-column">
                  <div className="consent-column-heading"><div><h3>Approved friends</h3><p>Choose an accepted consent or the generic test caller.</p></div><span>{availableConsents.length + 1}</span></div>
                  <div className="approved-consents">
                    <button type="button" className={`approved-consent ${isTestCallerSelected ? "approved-consent-selected" : ""}`} onClick={() => setSelectedConsentId(TEST_CALLER_CONSENT_ID)} aria-pressed={isTestCallerSelected}>
                      <div className="friend-avatar">JD</div><span><strong>John Doe</strong><small>Generic test voice</small><small>Always available · no consent required</small></span><span className="approved-check"><Check aria-hidden="true" /></span>
                    </button>
                    {availableConsents.map((consent) => (
                    <button key={consent.id} type="button" className={`approved-consent ${selectedConsentId === consent.id ? "approved-consent-selected" : ""}`} onClick={() => setSelectedConsentId(consent.id)} aria-pressed={selectedConsentId === consent.id}>
                      <div className="friend-avatar">{initials(consent.user)}</div><span><strong>{displayName(consent.user)}</strong><small>@{consent.user.username}</small><small>{expiryLabel(consent.expires_at)}</small></span><span className="approved-check"><Check aria-hidden="true" /></span>
                    </button>
                  ))}</div>
                </div>
              </div>}
            </section>
          </main>

          <aside className="simulation-summary">
            <p className="eyebrow">Your setup</p><h2>Simulation summary</h2>
            <div className="summary-item"><span><Sparkles aria-hidden="true" /></span><div><small>Scenario</small><strong className={!selectedScenario ? "summary-placeholder" : ""}>{selectedScenario?.title ?? "Not selected"}</strong></div></div>
            <div className="summary-item"><span><UserRound aria-hidden="true" /></span><div><small>Caller</small><strong className={!selectedCaller ? "summary-placeholder" : ""}>{selectedCaller ? displayName(selectedCaller) : "Not selected"}</strong></div></div>
            <div className="summary-note"><ShieldCheck aria-hidden="true" /><p>You can end the simulation call at any time.</p></div>
            <button
              type="button"
              className={isReadyToCall ? "start-call-ready" : ""}
              disabled={!isReadyToCall}
              onClick={() => {
                if (!selectedScenario || !selectedCaller) return;
                setNotice("");
                setIncomingCall({
                  consentId: isTestCallerSelected ? TEST_CALLER_CONSENT_ID : selectedConsent!.id,
                  scenarioId: selectedScenario.id,
                  ...(isTestCallerSelected ? { personaUserId: TEST_CALLER_USER_ID } : {}),
                  callerName: displayName(selectedCaller),
                  callerInitials: initials(selectedCaller),
                  scenario: {
                    title: selectedScenario.title,
                    difficulty: selectedScenario.difficulty,
                    maxDurationSeconds: selectedScenario.max_duration_seconds,
                  },
                });
              }}
            >
              <PhoneCall aria-hidden="true" />
              <span>{isReadyToCall ? "Start Call" : selectedScenario ? "Choose a caller" : "Choose a scenario"}</span>
            </button>
          </aside>
        </div>
      )}
    </section>
  );
}
