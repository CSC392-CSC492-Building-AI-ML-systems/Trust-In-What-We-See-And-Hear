"use client";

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
type SpeechRecognitionResultLike = { isFinal: boolean; 0: { transcript: string } };
type SpeechRecognitionEventLike = Event & { resultIndex: number; results: ArrayLike<SpeechRecognitionResultLike> };
type SpeechRecognitionLike = EventTarget & {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  start: () => void;
  stop: () => void;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onstart: (() => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
};
type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;

const API_URL = process.env.NEXT_PUBLIC_API_URL;
const PAGE_SIZE = 100;
const PRESET_SCENARIOS: Scenario[] = [
  {
    id: "preset-family-emergency",
    built_in: true,
    title: "The Urgent Family Emergency",
    category: "grandparent_emergency",
    difficulty: "easy",
    description: "A distressed caller claims a family member is in trouble and needs money immediately. Practice slowing down and verifying through another channel.",
    system_prompt: null,
    red_flags: ["Urgency", "Secrecy", "Unverified identity"],
    max_duration_seconds: 300,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
  {
    id: "preset-bank-security",
    built_in: true,
    title: "Suspicious Bank Activity",
    category: "bank_fraud_alert",
    difficulty: "medium",
    description: "A supposed fraud investigator warns that your account is under attack and asks you to confirm sensitive details or move your money.",
    system_prompt: null,
    red_flags: ["Requests for credentials", "Safe-account transfer", "Caller ID trust"],
    max_duration_seconds: 420,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
  {
    id: "preset-tech-support",
    built_in: true,
    title: "Your Device Has Been Compromised",
    category: "tech_support",
    difficulty: "easy",
    description: "A tech-support caller reports malware on your computer and pressures you to install remote-access software so they can fix it.",
    system_prompt: null,
    red_flags: ["Unsolicited support", "Remote access", "Fear tactics"],
    max_duration_seconds: 300,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
  {
    id: "preset-government-payment",
    built_in: true,
    title: "Government Payment Threat",
    category: "government_agency",
    difficulty: "medium",
    description: "A caller impersonates a government agency and threatens fines or arrest unless an alleged debt is paid before the call ends.",
    system_prompt: null,
    red_flags: ["Threats", "Immediate payment", "Unusual payment method"],
    max_duration_seconds: 360,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
  {
    id: "preset-boss-request",
    built_in: true,
    title: "A Private Request From the Boss",
    category: "executive_impersonation",
    difficulty: "hard",
    description: "A familiar-sounding executive asks for a confidential purchase or transfer and discourages you from checking with anyone else.",
    system_prompt: null,
    red_flags: ["Authority pressure", "Secrecy", "Process bypass"],
    max_duration_seconds: 420,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
  {
    id: "preset-prize-delivery",
    built_in: true,
    title: "The Prize You Never Entered",
    category: "prize_lottery",
    difficulty: "easy",
    description: "A cheerful representative says you won a valuable prize, but a fee and personal information are required before it can be delivered.",
    system_prompt: null,
    red_flags: ["Unexpected prize", "Advance fee", "Personal information request"],
    max_duration_seconds: 300,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  },
];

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

function MicrophoneWaveform({ muted }: { muted: boolean }) {
  const barsRef = useRef<HTMLDivElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const mutedRef = useRef(muted);
  const [microphoneState, setMicrophoneState] = useState<"requesting" | "active" | "blocked">("requesting");

  useEffect(() => {
    mutedRef.current = muted;
    streamRef.current?.getAudioTracks().forEach((track) => { track.enabled = !muted; });
  }, [muted]);

  useEffect(() => {
    let cancelled = false;
    let animationFrame = 0;
    let audioContext: AudioContext | null = null;

    async function connectMicrophone() {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        });
        if (cancelled) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }

        streamRef.current = stream;
        stream.getAudioTracks().forEach((track) => { track.enabled = !mutedRef.current; });
        audioContext = new AudioContext();
        const source = audioContext.createMediaStreamSource(stream);
        const analyser = audioContext.createAnalyser();
        analyser.fftSize = 128;
        analyser.smoothingTimeConstant = 0.78;
        source.connect(analyser);
        const frequencies = new Uint8Array(analyser.frequencyBinCount);
        setMicrophoneState("active");

        function draw() {
          analyser.getByteFrequencyData(frequencies);
          const bars = barsRef.current?.children;
          if (bars) {
            const center = (bars.length - 1) / 2;
            for (let index = 0; index < bars.length; index += 1) {
              const distanceFromCenter = Math.abs(index - center) / Math.max(1, center);
              const frequencyIndex = Math.min(frequencies.length - 1, Math.floor(distanceFromCenter * frequencies.length * 0.7));
              const strength = mutedRef.current ? 0 : frequencies[frequencyIndex] / 255;
              const scale = Math.max(0.16, Math.min(1, 0.16 + strength * 1.45));
              (bars[index] as HTMLElement).style.transform = `scaleY(${scale})`;
              (bars[index] as HTMLElement).style.opacity = `${0.45 + strength * 0.55}`;
            }
          }
          animationFrame = window.requestAnimationFrame(draw);
        }
        draw();
      } catch {
        if (!cancelled) setMicrophoneState("blocked");
      }
    }

    void connectMicrophone();
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(animationFrame);
      streamRef.current?.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
      if (audioContext) void audioContext.close();
    };
  }, []);

  return (
    <div className="microphone-visualizer">
      <div className={`call-waveform ${microphoneState !== "active" ? "call-waveform-idle" : ""}`} ref={barsRef} role="img" aria-label={microphoneState === "active" ? "Live microphone audio level" : "Microphone unavailable"}>
        {Array.from({ length: 21 }, (_, index) => <span key={index} />)}
      </div>
      {microphoneState === "requesting" && <small>Connecting microphone…</small>}
      {microphoneState === "blocked" && <small>Allow microphone access to see your voice</small>}
    </div>
  );
}

function LiveTranscript({ muted }: { muted: boolean }) {
  const [messages, setMessages] = useState<string[]>([]);
  const [interimText, setInterimText] = useState("");
  const messagesRef = useRef<HTMLDivElement>(null);
  const stickToBottomRef = useRef(true);

  useEffect(() => {
    if (!stickToBottomRef.current) return;
    const scrollFrame = window.requestAnimationFrame(() => {
      const container = messagesRef.current;
      if (container) container.scrollTop = container.scrollHeight;
    });
    return () => window.cancelAnimationFrame(scrollFrame);
  }, [messages, interimText]);

  useEffect(() => {
    if (muted) return;

    const speechWindow = window as typeof window & {
      SpeechRecognition?: SpeechRecognitionConstructor;
      webkitSpeechRecognition?: SpeechRecognitionConstructor;
    };
    const Recognition = speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition;
    if (!Recognition) return;

    const recognition = new Recognition();
    let active = true;
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = navigator.language || "en-US";
    recognition.onresult = (event) => {
      let interim = "";
      const finalized: string[] = [];
      for (let index = event.resultIndex; index < event.results.length; index += 1) {
        const transcript = event.results[index][0].transcript.trim();
        if (!transcript) continue;
        if (event.results[index].isFinal) finalized.push(transcript);
        else interim += `${transcript} `;
      }
      if (finalized.length) setMessages((current) => [...current, ...finalized]);
      setInterimText(interim.trim());
    };
    recognition.onerror = () => {};
    recognition.onend = () => {
      if (!active) return;
      try { recognition.start(); } catch {}
    };

    try { recognition.start(); } catch {}
    return () => {
      active = false;
      recognition.onend = null;
      recognition.onstart = null;
      recognition.stop();
    };
  }, [muted]);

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
        {messages.map((message, index) => <div className="transcript-message transcript-user-message" key={`${message}-${index}`}><small>You</small><p>{message}</p></div>)}
        {!muted && interimText && <div className="transcript-message transcript-user-message transcript-interim"><small>You · speaking</small><p>{interimText}</p></div>}
      </div>
    </section>
  );
}

export function SimulationSetup() {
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
  const [incomingCall, setIncomingCall] = useState<Omit<ActiveCall, "startedAt"> | null>(null);
  const [isMuted, setIsMuted] = useState(false);
  const [speakerEnabled, setSpeakerEnabled] = useState(true);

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

  const customScenarios = useMemo(() => scenarios.filter((scenario) => !scenario.built_in), [scenarios]);
  const filteredScenarios = scenarioFilter === "preset" ? PRESET_SCENARIOS : customScenarios;

  const availableConsents = consents.filter((consent) => consent.usable);
  const pendingByFriend = new Map(pendingConsents.map((consent) => [consent.user.user_id, consent]));
  const availableByFriend = new Map(availableConsents.map((consent) => [consent.user.user_id, consent]));
  const selectedScenario = [...PRESET_SCENARIOS, ...customScenarios].find((scenario) => scenario.id === selectedScenarioId);
  const selectedConsent = availableConsents.find((consent) => consent.id === selectedConsentId);
  const isReadyToCall = Boolean(selectedScenario);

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

  function endCall() {
    endActiveCall();
    setIsMuted(false);
    setSpeakerEnabled(true);
  }

  if (activeCall) {
    return (
      <section className="page active-call-page">
        <header className="active-call-header">
          <div><p className="eyebrow">Live simulation</p><h1>Simulated Call</h1></div>
        </header>

        <div className="call-interface">
          <main className="call-stage">
            <div className="call-avatar">{activeCall.callerInitials}</div>
            <p className="call-role">Simulated caller</p>
            <h2>{activeCall.callerName}</h2>
            <p className="call-scenario">{activeCall.scenario.title}</p>
            <time className="call-timer" aria-label={`Call duration ${formatCallDuration(elapsedSeconds)}`}>{formatCallDuration(elapsedSeconds)}</time>

            <LiveTranscript muted={isMuted} />
            <MicrophoneWaveform muted={isMuted} />

            <div className="call-controls" aria-label="Call controls">
              <button type="button" className={isMuted ? "call-control-active" : ""} onClick={() => setIsMuted((current) => !current)} aria-pressed={isMuted}>
                {isMuted ? <MicOff aria-hidden="true" /> : <Mic aria-hidden="true" />}<span>{isMuted ? "Unmute" : "Mute"}</span>
              </button>
              <button type="button" className="end-call-button" onClick={endCall}>
                <PhoneOff aria-hidden="true" /><span>End call</span>
              </button>
              <button type="button" className={!speakerEnabled ? "call-control-active" : ""} onClick={() => setSpeakerEnabled((current) => !current)} aria-pressed={!speakerEnabled}>
                {speakerEnabled ? <Volume2 aria-hidden="true" /> : <VolumeX aria-hidden="true" />}<span>Speaker</span>
              </button>
            </div>
          </main>

          <aside className="call-context-panel">
            <p className="eyebrow">During the call</p>
            <h2>Stay alert</h2>
            <p>Respond naturally and notice moments that create urgency, fear, secrecy, or pressure.</p>
            <div className="call-context-item"><small>Scenario</small><strong>{activeCall.scenario.title}</strong></div>
            <div className="call-context-item"><small>Difficulty</small><strong className={`difficulty difficulty-${activeCall.scenario.difficulty}`}>{activeCall.scenario.difficulty}</strong></div>
            <div className="call-context-item"><small>Maximum duration</small><strong>{Math.round(activeCall.scenario.maxDurationSeconds / 60)} minutes</strong></div>
            <div className="call-safety-note"><ShieldCheck aria-hidden="true" /><p>You are in control. End the simulation whenever you feel uncomfortable.</p></div>
          </aside>
        </div>
      </section>
    );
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
            <button type="button" className="decline-incoming-call" onClick={() => setIncomingCall(null)}><PhoneOff aria-hidden="true" /><span>Decline</span></button>
            <button type="button" className="answer-incoming-call" onClick={() => { startCall(incomingCall); setIncomingCall(null); }}><PhoneCall aria-hidden="true" /><span>Answer</span></button>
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
                <div><div className="simulation-heading-line"><h2>Personalize the caller</h2><small>Optional</small></div><p>{useFriend ? "Request consent or choose a friend who has already approved your request." : "Using a generic caller. Click to choose a friend you know."}</p></div>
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
                  <div className="consent-column-heading"><div><h3>Approved friends</h3><p>Choose an accepted consent for this call.</p></div><span>{availableConsents.length}</span></div>
                  {availableConsents.length ? <div className="approved-consents">{availableConsents.map((consent) => (
                    <button key={consent.id} type="button" className={`approved-consent ${selectedConsentId === consent.id ? "approved-consent-selected" : ""}`} onClick={() => setSelectedConsentId(consent.id)} aria-pressed={selectedConsentId === consent.id}>
                      <div className="friend-avatar">{initials(consent.user)}</div><span><strong>{displayName(consent.user)}</strong><small>@{consent.user.username}</small><small>{expiryLabel(consent.expires_at)}</small></span><span className="approved-check"><Check aria-hidden="true" /></span>
                    </button>
                  ))}</div> : <div className="simulation-inline-empty"><ShieldCheck aria-hidden="true" /><div><h3>No approved consents yet</h3><p>Once a friend accepts your request, they will become available here.</p></div></div>}
                </div>
              </div>}
            </section>
          </main>

          <aside className="simulation-summary">
            <p className="eyebrow">Your setup</p><h2>Simulation summary</h2>
            <div className="summary-item"><span><Sparkles aria-hidden="true" /></span><div><small>Scenario</small><strong className={!selectedScenario ? "summary-placeholder" : ""}>{selectedScenario?.title ?? "Not selected"}</strong></div></div>
            <div className="summary-item"><span><UserRound aria-hidden="true" /></span><div><small>Caller</small><strong className={!selectedConsent ? "summary-placeholder" : ""}>{selectedConsent ? displayName(selectedConsent.user) : "Generic caller"}</strong></div></div>
            <div className="summary-note"><ShieldCheck aria-hidden="true" /><p>You can end the simulation call at any time.</p></div>
            <button
              type="button"
              className={isReadyToCall ? "start-call-ready" : ""}
              disabled={!isReadyToCall}
              onClick={() => {
                if (!selectedScenario) return;
                setNotice("");
                setIncomingCall({
                  callerName: selectedConsent ? displayName(selectedConsent.user) : "Generic caller",
                  callerInitials: selectedConsent ? initials(selectedConsent.user) : "AI",
                  scenario: {
                    title: selectedScenario.title,
                    difficulty: selectedScenario.difficulty,
                    maxDurationSeconds: selectedScenario.max_duration_seconds,
                  },
                });
              }}
            >
              <PhoneCall aria-hidden="true" />
              <span>{isReadyToCall ? "Start Call" : "Choose a scenario"}</span>
            </button>
          </aside>
        </div>
      )}
    </section>
  );
}
