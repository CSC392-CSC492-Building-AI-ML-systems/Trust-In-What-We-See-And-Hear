// AI-assisted code (written with Codex), cited per the CSC398 AI policy.

import {apiFetch} from "./api-fetch";

export type VoiceScript = {
    id: string;
    text: string;
    expires_at: string;
};

type VoiceResponse = {
    status: "uploaded" | "training" | "ready" | "failed";
    error_message: string | null;
};

type VoiceError = {
    status: number;
    code?: string;
    message?: string;
};

type VoiceResult<T> = { data: T; error?: never } | { data?: never; error: VoiceError };

const VOICE_URL = `${process.env.NEXT_PUBLIC_API_URL}/api/v1/users/me/voice`;

async function readVoiceResponse<T>(response: Response): Promise<VoiceResult<T>> {
    if (response.ok) return { data: await response.json() };

    const body = await response.json().catch(() => null);
    const detail = body?.detail;
    return {
        error: {
            status: response.status,
            code: typeof detail?.code === "string" ? detail.code : undefined,
            message: typeof detail?.message === "string" ? detail.message : undefined,
        },
    };
}

export async function issueVoiceScript() {
    const url = `${VOICE_URL}/script`;
    const result = await readVoiceResponse<VoiceScript>(await apiFetch(url, "POST"));
    if (result.error?.status === 409 && result.error.code === "script_changed") {
        return readVoiceResponse<VoiceScript>(await apiFetch(url, "POST"));
    }
    return result;
}

export async function uploadVoiceSample(audioBlob: Blob, scriptId: string, ownerConsent: boolean) {
    const formData = new FormData();

    const extension = audioBlob.type.includes("mp4")
        ? "mp4"
        : audioBlob.type.includes("ogg")
            ? "ogg"
            : "webm";

    formData.append("audio", audioBlob, `voice-recording.${extension}`);
    formData.append("script_id", scriptId);
    formData.append("owner_consent", String(ownerConsent));

    return readVoiceResponse<VoiceResponse>(await apiFetch(VOICE_URL, "PUT", formData));
}

export async function getVoice() {
    return readVoiceResponse<VoiceResponse>(await apiFetch(VOICE_URL, "GET"));
}

export async function deleteVoice() {
    const response = await apiFetch(VOICE_URL, "DELETE");
    if (response.ok) return { data: null } as VoiceResult<null>;

    const body = await response.json().catch(() => null);
    const detail = body?.detail;
    return {
        error: {
            status: response.status,
            code: typeof detail?.code === "string" ? detail.code : undefined,
            message: typeof detail?.message === "string" ? detail.message : undefined,
        },
    } as VoiceResult<null>;
}
