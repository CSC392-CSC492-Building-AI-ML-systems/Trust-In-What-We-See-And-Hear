// AI-assisted code (written with Codex), cited per the CSC398 AI policy.
// AI-assisted changes (written with Claude Code), cited per the CSC398 AI policy.

import { useCallback, useEffect, useRef, useState } from "react";
import { LoaderCircle, Trash2 } from "lucide-react";
import { deleteVoice, getVoice, issueVoiceScript, uploadVoiceSample, type VoiceScript } from "../../../lib/voice-api";

type RecordingStatus =
    | "idle"
    | "loading-script"
    | "starting"
    | "recording"
    | "paused"
    | "ready"
    | "uploading"
    | "uploaded"
    | "error";

const MINUTE = 60_000;
const MAX_DURATION = 60;
const MIN_DURATION = 10;
const SCRIPT_REQUEST_FAILED = "Could not get a voice script. Please try again later.";
const UPLOAD_FAILED = "Could not finish uploading your recording. Please try again later.";

function scriptMinutesLeft(script: VoiceScript) {
    return Math.max(0, Math.ceil((Date.parse(script.expires_at) - Date.now()) / MINUTE));
}

async function requestVoiceScript(): Promise<VoiceScript | string> {
    const { data, error } = await issueVoiceScript();
    if (!error) return data;

    switch (error.code) {
        case "too_many_voice_scripts":
            return "Too many attempts. Please try again later.";
        case "script_changed":
            return "Another request changed your script. Please try starting again.";
        case "profile_required":
            return "Finish onboarding before recording your voice.";
        case "voice_check_unavailable":
            return "Voice checking is temporarily unavailable. Please try again later.";
        default:
            return SCRIPT_REQUEST_FAILED;
    }
}

function uploadErrorMessage(status: number, code: string | undefined) {
    switch (code) {
        case "owner_consent_required":
            return "Confirm that this is your own voice and you agree to let the app clone it.";
        case "audio_too_short":
            return "Record the same script again with at least 10 seconds of speech.";
        case "audio_too_long":
            return "Record the same script again in 60 seconds or less.";
        case "audio_too_quiet":
            return "Record again closer to the microphone and speak clearly.";
        case "script_mismatch":
            return "Your recording didn't match the script. Choose Record Again for a new one to read.";
        case "script_unusable":
            return "This script is no longer available. Record again for a new script.";
        case "voice_changed":
            return "Your saved voice changed during the upload. Record again for a new script.";
        case "profile_required":
            return "Finish onboarding before requesting a new script and recording again.";
        case "upload_in_progress":
            return "Another upload is still being processed. Wait for it to finish before trying again.";
        case "voice_check_unavailable":
            return "Voice checking is temporarily unavailable. Please try again shortly.";
        case "audio_processing_unavailable":
            return "Audio processing is temporarily unavailable. Please try again shortly.";
    }

    switch (status) {
        case 400:
        case 422:
            return "The recording could not be submitted. Check your consent and record again.";
        case 413:
            return "The recording is too large. Try making a shorter recording.";
        case 415:
            return "This audio format is unsupported. Try recording again in a different browser.";
        default:
            return UPLOAD_FAILED;
    }
}

async function getVoiceStatus(): Promise<{ message: string; hasVoice: boolean }> {
    const { data: voice, error } = await getVoice();
    if (error) {
        if (error.status === 404 && error.code === "voice_not_found") {
            return { message: "No voice recorded yet", hasVoice: false };
        }
        throw new Error("Unable to load voice status");
    }

    switch (voice.status) {
        case "ready":
            return { message: "Your voice is ready", hasVoice: true };
        case "failed":
            return { message: voice.error_message || "Your voice recording could not be processed. Please record again.", hasVoice: true };
        case "uploaded":
        case "training":
            return { message: "Your voice is pending", hasVoice: true };
        default:
            return { message: "Your voice status is currently unavailable.", hasVoice: true };
    }
}

// -------------------------------------
// Recording component
// -------------------------------------

export default function VoiceRecorder() {
    const [status, setStatus] = useState<RecordingStatus>("idle");
    const [duration, setDuration] = useState(0);
    const [audioUrl, setAudioUrl] = useState<string | null>(null);
    const [error, setError] = useState("");
    const [script, setScript] = useState<VoiceScript | null>(null);
    const [scriptMinutes, setScriptMinutes] = useState(0);
    const [ownerConsent, setOwnerConsent] = useState(false);
    const [retryUpload, setRetryUpload] = useState(false);
    const [recordingRejected, setRecordingRejected] = useState(false);
    const [voiceStatus, setVoiceStatus] = useState("Checking your voice status...");
    const [hasStoredVoice, setHasStoredVoice] = useState(false);
    const [isDeletingVoice, setIsDeletingVoice] = useState(false);

    const recorderRef = useRef<MediaRecorder | null>(null);
    const streamRef = useRef<MediaStream | null>(null);
    const chunksRef = useRef<Blob[]>([]);
    const audioBlobRef = useRef<Blob | null>(null);
    const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
    const durationRef = useRef(0);
    const audioUrlRef = useRef<string | null>(null);

    const busyRef = useRef(false);
    const mountedRef = useRef(false);
    const statusRequestRef = useRef(0);

    // -------------------------------------
    // Cleanup
    // -------------------------------------

    function stopTimer() {
        if (timerRef.current) {
            clearInterval(timerRef.current);
            timerRef.current = null;
        }
    }

    function releaseMicrophone() {
        streamRef.current?.getTracks().forEach(track => track.stop());
        streamRef.current = null;
    }

    function clearAudioUrl() {
        if (audioUrlRef.current) {
            URL.revokeObjectURL(audioUrlRef.current);
            audioUrlRef.current = null;
        }

        setAudioUrl(null);
    }

    const refreshVoiceStatus = useCallback(async () => {
        const request = ++statusRequestRef.current;
        const result = await getVoiceStatus().catch(() => ({
            message: "Could not check your voice status. Please try again later.",
            hasVoice: false,
        }));

        if (mountedRef.current && statusRequestRef.current === request) {
            setVoiceStatus(result.message);
            setHasStoredVoice(result.hasVoice);
        }
    }, []);

    useEffect(() => {
        mountedRef.current = true;
        void refreshVoiceStatus();

        return () => {
            mountedRef.current = false;
            recorderRef.current = null;
            stopTimer();
            releaseMicrophone();
            if (audioUrlRef.current) {
                URL.revokeObjectURL(audioUrlRef.current);
            }
        };
    }, [refreshVoiceStatus]);

    useEffect(() => {
        if (!script) return;

        const timer = setInterval(() => {
            setScriptMinutes(scriptMinutesLeft(script));
        }, 15_000);

        return () => clearInterval(timer);
    }, [script]);

    // -------------------------------------
    // Recording timer
    // -------------------------------------

    function startTimer() {
        stopTimer();

        timerRef.current = setInterval(() => {
            const next = durationRef.current + 1;

            durationRef.current = next;
            setDuration(next);

            if (next >= MAX_DURATION) {
                stopRecording();
            }
        }, 1000);
    }

    // -------------------------------------
    // Start recording
    // -------------------------------------

    async function startRecording() {
        if (busyRef.current) return;
        busyRef.current = true;

        try {
            setError("");
            clearAudioUrl();
            setOwnerConsent(false);
            setRetryUpload(false);
            setRecordingRejected(false);

            audioBlobRef.current = null;
            chunksRef.current = [];
            durationRef.current = 0;
            setDuration(0);

            if (!navigator.mediaDevices?.getUserMedia) {
                setError("Your browser does not support microphone recording.");
                setStatus("error");
                return;
            }

            if (!script || scriptMinutesLeft(script) === 0) {
                setScript(null);
                setStatus("loading-script");
                const nextScript = await requestVoiceScript().catch(() => SCRIPT_REQUEST_FAILED);
                if (!mountedRef.current) return;

                if (typeof nextScript === "string") {
                    setError(nextScript);
                    setStatus("idle");
                    return;
                }

                setScript(nextScript);
                setScriptMinutes(scriptMinutesLeft(nextScript));
            }

            setStatus("starting");
            const stream =
                await navigator.mediaDevices.getUserMedia({
                    audio: {
                        echoCancellation: true,
                        noiseSuppression: true,
                        autoGainControl: true,
                    },
                });

            if (!mountedRef.current) {
                stream.getTracks().forEach(track => track.stop());
                return;
            }

            streamRef.current = stream;

            const supportedTypes = [
                "audio/webm;codecs=opus",
                "audio/mp4",
                "audio/webm",
            ];

            const mimeType = supportedTypes.find(type =>
                MediaRecorder.isTypeSupported(type)
            );

            const recorder = mimeType
                ? new MediaRecorder(stream, { mimeType })
                : new MediaRecorder(stream);

            recorderRef.current = recorder;

            recorder.ondataavailable = event => {
                if (recorderRef.current === recorder && event.data.size > 0) {
                    chunksRef.current.push(event.data);
                }
            };

            recorder.onstop = () => {
                if (recorderRef.current !== recorder) return;
                recorderRef.current = null;
                stopTimer();

                const blob = new Blob(chunksRef.current, {
                    type: recorder.mimeType,
                });

                audioBlobRef.current = blob;

                const url = URL.createObjectURL(blob);
                audioUrlRef.current = url;
                setAudioUrl(url);

                releaseMicrophone();
                setStatus("ready");
            };

            recorder.onerror = () => {
                if (recorderRef.current !== recorder) return;
                recorderRef.current = null;
                setError("An error occurred while recording.");
                stopTimer();
                releaseMicrophone();
                setStatus("error");
            };

            recorder.start(1000);

            setStatus("recording");
            startTimer();

        } catch (err) {
            releaseMicrophone();
            setStatus("error");

            const name = err instanceof Error || err instanceof DOMException ? err.name : "";
            switch (name) {
                case "NotAllowedError":
                case "SecurityError":
                    setError("Unable to access the microphone. Check your browser permissions and try again.");
                    break;
                case "NotFoundError":
                    setError("No microphone found. Connect a microphone and try again.");
                    break;
                default:
                    setError("Could not start recording in this browser.");
            }
        } finally {
            busyRef.current = false;
        }
    }

    // -------------------------------------
    // Pause recording
    // -------------------------------------

    function pauseRecording() {
        if (recorderRef.current?.state === "recording") {
            recorderRef.current.pause();
            stopTimer();
            setStatus("paused");
        }
    }

    // -------------------------------------
    // Resume recording
    // -------------------------------------

    function resumeRecording() {
        if (recorderRef.current?.state === "paused") {
            recorderRef.current.resume();
            setStatus("recording");
            startTimer();
        }
    }

    // -------------------------------------
    // Stop recording
    // -------------------------------------

    function stopRecording() {
        const recorder = recorderRef.current;

        stopTimer();

        if (recorder && recorder.state !== "inactive") {
            recorder.stop();
        }
    }

    // -------------------------------------
    // Upload recording
    // -------------------------------------

    async function handleUpload() {
        if (busyRef.current || status !== "ready" || !ownerConsent || !script || recordingRejected) return;

        const blob = audioBlobRef.current;
        if (!blob || durationRef.current < MIN_DURATION) return;

        busyRef.current = true;
        setStatus("uploading");
        setError("");
        setRetryUpload(false);

        let uploaded = false;
        try {
            const { error } = await uploadVoiceSample(blob, script.id, ownerConsent);

            if (!error) {
                uploaded = true;
                setHasStoredVoice(true);
                return;
            }

            const { status: responseStatus, code } = error;
            if (code === "script_mismatch" || code === "script_unusable" ||
                code === "voice_changed" || code === "profile_required") {
                setScript(null);
            }
            if (code === "owner_consent_required") setOwnerConsent(false);
            if (code === "audio_too_short" || code === "audio_too_long" ||
                code === "audio_too_quiet" || responseStatus === 415) {
                setRecordingRejected(true);
            }

            setRetryUpload(responseStatus >= 500 || code === "upload_in_progress");
            setError(uploadErrorMessage(responseStatus, code));
        } catch {
            setRetryUpload(true);
            setError(UPLOAD_FAILED);
        } finally {
            await refreshVoiceStatus();
            if (mountedRef.current) {
                if (uploaded) setScript(null);
                setStatus(uploaded ? "uploaded" : "ready");
            }
            busyRef.current = false;
        }
    }

    async function removeStoredVoice() {
        if (isDeletingVoice || !window.confirm("Permanently remove your stored voice recording? This cannot be undone.")) return;
        setIsDeletingVoice(true);
        setError("");
        try {
            const { error: deleteError } = await deleteVoice();
            if (deleteError) {
                setError(deleteError.message ?? (deleteError.code === "voice_changed"
                    ? "Your voice changed during deletion. Please try again."
                    : "Unable to remove your stored voice right now."));
                return;
            }
            setHasStoredVoice(false);
            setVoiceStatus("No voice recorded yet");
            setScript(null);
        } catch {
            setError("Unable to remove your stored voice right now.");
        } finally {
            setIsDeletingVoice(false);
        }
    }

    // -------------------------------------
    // UI
    // -------------------------------------

    return (
        <section>

            <div className="mb-6">
                <h2 className="text-2xl font-bold text-gray-900">
                    Voice Recording
                </h2>
                <div className="voice-status-row">
                    <p role="status" className="mt-2 text-sm text-gray-500">{voiceStatus}</p>
                    {hasStoredVoice && <button className="voice-delete-inline" type="button" onClick={() => void removeStoredVoice()} disabled={isDeletingVoice}>
                        {isDeletingVoice ? <LoaderCircle className="spin" aria-hidden="true" /> : <Trash2 aria-hidden="true" />}
                        {isDeletingVoice ? "Removing…" : "Remove"}
                    </button>}
                </div>
            </div>

            <div>
                <b>Rules and Requirements:</b>
                <ul className="voice_rules">
                    <li>Speak clearly into your microphone in a quiet room.</li>
                    <li>Record at least 10 seconds of speech. Recording stops at 60 seconds.</li>
                    <li>When you start recording, read the displayed script aloud in your own voice.</li>
                    <li>You can record again before uploading.</li>
                </ul>
            </div>

            {script && (
                <div className="voice_script" aria-live="polite">
                    <h3 className="eyebrow">Read this script aloud</h3>
                    <p className="voice_script_text">{script.text}</p>
                    {scriptMinutes >= 1 && scriptMinutes <= 15 && (
                        <p className="voice_script_expiry">Expires in {scriptMinutes} min</p>
                    )}
                </div>
            )}

            {/* Timer */}

            <div className="mb-6 rounded-xl bg-gray-50 p-6 text-center">

                <p role="status" className="mt-2 text-sm text-gray-500">
                    {status === "loading-script" && "Getting your script..."}
                    {status === "starting" && "Opening microphone..."}
                    {status === "recording" && "Recording..."}
                    {status === "paused" && "Recording paused"}
                    {status === "ready" && "Recording complete"}
                    {status === "uploading" && "Uploading recording..."}
                    {status === "uploaded" && "Upload complete"}
                    {status === "idle" && "Ready to record"}
                    {status === "error" && "Recording error"}
                </p>

                <div className="voice_progress">
                    <div
                        className="voice_progress_bar"
                        style={{
                            width: `${(duration / MAX_DURATION) * 100}%`,
                        }}
                    />
                </div>

                <p className="mt-2 text-xs text-gray-400">
                    Minimum 10 seconds · Maximum 60 seconds
                </p>
            </div>

            {/* Recording controls */}

            <div className="voice_controls">

                {(status === "idle" || status === "error") && (
                    <button
                        onClick={startRecording}
                        className="video_buttons"
                    >
                        Start Recording
                    </button>
                )}

                {status === "recording" && (
                    <>
                        <button
                            onClick={pauseRecording}
                            className="video_buttons"
                        >
                            Pause
                        </button>

                        <button
                            onClick={stopRecording}
                            className="video_buttons"
                        >
                            Stop
                        </button>
                    </>
                )}

                {status === "paused" && (
                    <>
                        <button
                            onClick={resumeRecording}
                            className="video_buttons"
                        >
                            Resume
                        </button>

                        <button
                            onClick={stopRecording}
                            className="video_buttons"
                        >
                            Finish
                        </button>
                    </>
                )}

            </div>

            {/* Playback */}

            {audioUrl && (
                <div className="mt-6">
                    <h3 className="mb-3 font-semibold text-gray-800">
                        Listen to your recording
                    </h3>

                    <audio
                        controls
                        src={audioUrl}
                        className="w-full"
                    />
                </div>
            )}

            {/* Upload and retry */}

            {(status === "ready" || status === "uploading") && (
                <div className="voice_actions">
                    {script && !recordingRejected && (
                        <>
                            <label className="voice_consent">
                                <input
                                    type="checkbox"
                                    checked={ownerConsent}
                                    disabled={status === "uploading"}
                                    onChange={event => setOwnerConsent(event.target.checked)}
                                />
                                <span>
                                    This is my own voice, and I agree to let the app clone it for simulated scam calls.
                                    The app sends my prepared recording to its GPU service to check that I read the script.
                                    If it passes, the app stores the recording so it can be used in simulations I consent to.
                                    I can replace or delete my recording in the app.
                                </span>
                            </label>

                            <button
                                onClick={handleUpload}
                                disabled={!ownerConsent || duration < MIN_DURATION || status === "uploading"}
                                className="video_buttons"
                            >
                                {retryUpload && status === "ready" ? "Try again" : "Upload Voice Recording"}
                            </button>
                        </>
                    )}

                    <button
                        onClick={startRecording}
                        disabled={status === "uploading"}
                        className="video_buttons"
                    >
                        Record Again
                    </button>

                </div>
            )}

            {status === "uploaded" && (
                <div className="mt-6">
                    <p className="voice_notice voice_success">
                        Your recording passed the script check and was saved.
                    </p>

                    <button
                        onClick={startRecording}
                        className="video_buttons"
                    >
                        Record Another Sample
                    </button>
                </div>
            )}

            {/* Feedback */}

            {error && (
                <p role="alert" className="voice_notice voice_error">
                    {error}
                </p>
            )}

        </section>
    );
}

