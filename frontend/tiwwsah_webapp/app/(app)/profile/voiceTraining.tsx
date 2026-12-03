import { useEffect, useRef, useState } from "react";
import {apiFetch} from "../../../lib/api-fetch";

// AI-assisted code (written with ChatGPT), cited per the CSC398 AI policy.

type VoiceRecorderProps = {};

type RecordingStatus =
    | "idle"
    | "recording"
    | "paused"
    | "ready"
    | "uploading"
    | "uploaded"
    | "error";

// -------------------------------------
// Backend upload function
// -------------------------------------

async function uploadVoiceSample(audioBlob: Blob) {
    const [scriptId, setScriptId] = useState("");
    //const [script, setScript] = useState("");

    const formData = new FormData();
    //const scriptData = new FormData();

    const extension = audioBlob.type.includes("mp4")
        ? "mp4"
        : audioBlob.type.includes("ogg")
            ? "ogg"
            : "webm";

    formData.append(
        "audio",
        audioBlob,
        `voice-recording.${extension}`
    );

    //scriptData.append("id", scriptId);
    //scriptData.append("text", script);
    //scriptData.append("expires_at", "");

    //const response = await apiFetch(`${process.env.NEXT_PUBLIC_API_URL}/api/v1/users/me/voice/script`,
    //    "POST", scriptData);

    //if (!response.ok) {
        //const text = await response.text();

        //throw new Error(
            //`Upload failed (${response.status}): ${text}`
       //);
    //}

    //setScriptId(response.scriptId);
    //setScript(response.script);

    formData.append("owner_consent", "true");
    formData.append("script_id", scriptId);
    // TODO: Invalid hook call is currently getting printed
    const r = await apiFetch(`${process.env.NEXT_PUBLIC_API_URL}/api/v1/users/me/voice`,
        "PUT", formData);

    if (!r.ok) {
        const errorText = await r.text();
        if (r.status == 503){
            throw new Error(`Upload failed (${r.status}): Supabase is temporarily unavailable`);
        }
        else if (r.status == 400){
            throw new Error(`Upload failed (${r.status}): The audio is either too short, too long, or too quiet`);
        }
        else if (r.status == 429){
            throw new Error(`Upload failed (${r.status}): Another upload is in progress`);
        }
        else if (r.status == 409){
            throw new Error(`Upload failed (${r.status}): Profile doesn't exist or Another upload occurred simultaneously`);
        }
        else{
            throw new Error(`Upload failed (${r.status}): ${errorText}`);
        }
        //throw new Error("Unable to load profile");
    }

    const rText = await r.text();

    console.log("Response status:", r.status);
    console.log("Response body:", rText);

    if (!r.ok) {
        const responseText = await r.text();

        throw new Error(
            `Upload failed (${r.status}): ${responseText}`
        );
    }

    return rText ? JSON.parse(rText) : null;
}

// -------------------------------------
// Recording component
// -------------------------------------

export default function VoiceRecorder({}: VoiceRecorderProps) {
    const [status, setStatus] = useState<RecordingStatus>("idle");
    const [duration, setDuration] = useState(0);
    const [audioUrl, setAudioUrl] = useState<string | null>(null);
    const [error, setError] = useState("");
    const [successMessage, setSuccessMessage] = useState("");

    const recorderRef = useRef<MediaRecorder | null>(null);
    const streamRef = useRef<MediaStream | null>(null);
    const chunksRef = useRef<Blob[]>([]);
    const audioBlobRef = useRef<Blob | null>(null);
    const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
    const durationRef = useRef(0);
    const audioUrlRef = useRef<string | null>(null);

    const MAX_DURATION = 60;
    const MIN_DURATION = 10;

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

    useEffect(() => {
        return () => {
            stopTimer();
            releaseMicrophone();
            if (audioUrlRef.current) {
                URL.revokeObjectURL(audioUrlRef.current);
            }
        };
    }, []);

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
        try {
            setError("");
            setSuccessMessage("");
            clearAudioUrl();

            audioBlobRef.current = null;
            chunksRef.current = [];
            durationRef.current = 0;
            setDuration(0);

            if (!navigator.mediaDevices?.getUserMedia) {
                throw new Error(
                    "Your browser does not support microphone recording."
                );
            }

            const stream =
                await navigator.mediaDevices.getUserMedia({
                    audio: {
                        echoCancellation: true,
                        noiseSuppression: true,
                        autoGainControl: true,
                    },
                });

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
                if (event.data.size > 0) {
                    chunksRef.current.push(event.data);
                }
            };

            recorder.onstop = () => {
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
            setError(
                err instanceof Error
                    ? err.message
                    : "Unable to access microphone."
            );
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

    // Stop recording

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
        const blob = audioBlobRef.current;

        if (!blob) {
            setError("No recording available.");
            return;
        }

        if (durationRef.current < MIN_DURATION) {
            setError(
                "Please record for at least 10 seconds before uploading."
            );
            return;
        }

        try {
            setStatus("uploading");
            setError("");
            setSuccessMessage("");

            await uploadVoiceSample(blob);

            setStatus("uploaded");
            setSuccessMessage("Your voice recording was uploaded successfully.");

        } catch (err) {
            setStatus("ready");
            setError(
                err instanceof Error
                    ? err.message
                    : "Upload failed. Please try again."
            );
        }
    }

    // -------------------------------------
    // Retry recording
    // -------------------------------------

    function retryRecording() {
        clearAudioUrl();

        audioBlobRef.current = null;
        chunksRef.current = [];
        durationRef.current = 0;

        setDuration(0);
        setError("");
        setSuccessMessage("");
        setStatus("idle");
    }

    // -------------------------------------
    // Format timer
    // -------------------------------------

    function formatTime(seconds: number) {
        const minutes = Math.floor(seconds / 60);
        const remaining = seconds % 60;

        if (remaining < 10){ return `${minutes}:0${remaining}`; }
        else { return `${minutes}:${remaining}`; }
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
            </div>

            <div>
                <b>Rules and Requirements:</b>
                <ul className="voice_rules">
                    <li>Please record your audio in a quiet environment and with a clear voice and microphone, as there
                    might be unpredictable outcomes if these steps aren't followed. </li>
                    <li>The audio must be between 10-60 seconds long, otherwise the audio will not be
                    accepted or will be cut at the 59 seconds</li>
                    <li>When you press record, you will be prompted a script to read from within the given
                    time frame </li>
                    <li>Redo the audio as many times as you want until you're ready to upload the audio</li>
                </ul>
                <b>Script:</b>
                <p className="voice_rules">
                As the rain tapped gently against the window, he sat there, wrapped in the warmth of an old knitted sweater.
                He watched as each drop made its own little journey along the pane, meandering and merging, before
                finally disappearing into the window sill.
                </p>
            </div>

            {/* Timer */}

            <div className="mb-6 rounded-xl bg-gray-50 p-6 text-center">

                <div className="text-4xl font-bold tabular-nums text-gray-900">
                    {formatTime(duration)}
                </div>

                <p className="mt-2 text-sm text-gray-500">
                    {status === "recording" && "Recording..."}
                    {status === "paused" && "Recording paused"}
                    {status === "ready" && "Recording complete"}
                    {status === "uploading" && "Uploading recording..."}
                    {status === "uploaded" && "Upload complete"}
                    {status === "idle" && "Ready to record"}
                    {status === "error" && "Recording error"}
                </p>

                <div className="mt-4 h-2 overflow-hidden rounded-full bg-gray-200">
                    <div
                        className="h-full rounded-full bg-blue-600 transition-all"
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

            <div className="flex flex-wrap justify-center gap-3">

                {status === "idle" && (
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

            {status === "ready" && (
                <div className="mt-6 flex flex-col gap-3">

                    <button
                        onClick={handleUpload}
                        disabled={duration < MIN_DURATION}
                        className="video_buttons disabled:cursor-not-allowed disabled:opacity-40"
                    >
                        Upload Voice Recording
                    </button>

                    <button
                        onClick={retryRecording}
                        className="video_buttons"
                    >
                        Record Again
                    </button>

                </div>
            )}

            {status === "uploaded" && (
                <div className="mt-6">
                    <p className="mb-4 rounded-lg bg-green-50 p-3 text-sm text-green-700">
                        {successMessage}
                    </p>

                    <button
                        onClick={retryRecording}
                        className="video_buttons"
                    >
                        Record Another Sample
                    </button>
                </div>
            )}

            {/* Feedback */}

            {error && (
                <p className="mt-4 rounded-lg bg-red-50 p-3 text-sm text-red-700">
                    {error}
                </p>
            )}

        </section>
    );
}

