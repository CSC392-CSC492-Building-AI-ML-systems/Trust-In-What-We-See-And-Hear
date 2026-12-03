"use client";

// AI-assisted code (written with Codex), cited per the CSC398 AI policy.

import { apiFetch } from "@/lib/api-fetch";
import { ArrowRight, Camera, CircleCheck, Clock3, ExternalLink, FileCheck2, LoaderCircle, RefreshCw, ShieldAlert, ShieldCheck } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";

type VerificationStatus = "not_started" | "in_progress" | "in_review" | "awaiting_user" | "resubmitted" | "approved" | "declined" | "expired" | "abandoned" | "kyc_expired";
type VerificationSummary = { id: string; status: VerificationStatus; created_at: string; updated_at: string };
type VerificationState = { verified: boolean; verification: VerificationSummary | null };
type VerificationStart = { verification_id: string; status: VerificationStatus; url: string };
type ApiError = { detail?: { code?: string; message?: string } };

const API_URL = process.env.NEXT_PUBLIC_API_URL;
const VERIFICATION_URL = `${API_URL}/api/v1/users/me/verification`;
const POLL_INTERVAL_MS = 3_000;
const MAX_POLL_ATTEMPTS = 40;
const UNFINISHED = new Set<VerificationStatus>(["not_started", "in_progress", "awaiting_user", "resubmitted"]);
const checks = [
  { icon: FileCheck2, title: "Government-issued ID", description: "Use an eligible identity document to confirm who you are." },
  { icon: Camera, title: "Selfie and liveness check", description: "Didit compares a live capture with your identity document." },
];

async function apiError(response: Response) {
  return await response.json().catch(() => null) as ApiError | null;
}

export function IdentityVerification() {
  const router = useRouter();
  const [state, setState] = useState<VerificationState | null>(null);
  const [isLoading, setIsLoading] = useState(Boolean(API_URL));
  const [isStarting, setIsStarting] = useState(false);
  const [error, setError] = useState(API_URL ? "" : "NEXT_PUBLIC_API_URL is not configured.");

  const loadState = useCallback(async () => {
    if (!API_URL) return null;
    const response = await apiFetch(VERIFICATION_URL, "GET");
    if (response.status === 404) {
      router.replace("/onboarding/privacy");
      return null;
    }
    if (!response.ok) {
      const body = await apiError(response);
      throw new Error(body?.detail?.message ?? "Unable to check your verification status.");
    }
    return response.json() as Promise<VerificationState>;
  }, [router]);

  useEffect(() => {
    let active = true;
    let pollTimer: number | null = null;
    let attempts = 0;

    async function refresh() {
      try {
        const nextState = await loadState();
        if (!active || !nextState) return;
        setState(nextState);
        setError("");
        setIsLoading(false);
        const status = nextState.verification?.status;
        if (!nextState.verified && status && UNFINISHED.has(status) && attempts < MAX_POLL_ATTEMPTS) {
          attempts += 1;
          pollTimer = window.setTimeout(() => { void refresh(); }, POLL_INTERVAL_MS);
        }
      } catch (loadError) {
        if (!active) return;
        setError(loadError instanceof Error ? loadError.message : "Unable to check your verification status.");
        setIsLoading(false);
      }
    }

    void refresh();
    return () => {
      active = false;
      if (pollTimer !== null) window.clearTimeout(pollTimer);
    };
  }, [loadState]);

  async function startVerification() {
    if (!API_URL || isStarting) return;
    setIsStarting(true);
    setError("");
    try {
      const response = await apiFetch(VERIFICATION_URL, "POST");
      if (response.status === 202) {
        const started = await response.json() as VerificationStart;
        window.location.assign(started.url);
        return;
      }
      const body = await apiError(response);
      const code = body?.detail?.code;
      if (code === "profile_not_found") {
    
    // move to privacy instead of onboarding form
    router.replace("/onboarding/privacy");
        return;
      }
      if (code === "already_verified" || code === "verification_in_review") {
        const nextState = await loadState();
        if (nextState) setState(nextState);
        return;
      }
      if (code === "verification_unavailable") {
        setError("Identity verification is unavailable right now. Please try again later.");
        return;
      }
      setError(body?.detail?.message ?? "Unable to start identity verification.");
    } catch (startError) {
      setError(startError instanceof Error ? startError.message : "Unable to start identity verification.");
    } finally {
      setIsStarting(false);
    }
  }

  if (isLoading) return <div className="verification-card verification-loading" role="status"><LoaderCircle className="spin" aria-hidden="true" /><h2>Checking your verification…</h2><p>This should only take a moment.</p></div>;

  const status = state?.verification?.status;
  const isUnfinished = Boolean(status && UNFINISHED.has(status));
  const isTimedOut = status === "expired" || status === "abandoned";
  const canRetry = status === "declined" || isTimedOut || status === "kyc_expired";
  let statusTitle = "Confirm your identity";
  let statusMessage = "Verification helps protect profile and voice features from misuse.";
  let StatusIcon = ShieldCheck;
  let tone = "intro";

  if (state?.verified) {
    statusTitle = "You’re verified";
    statusMessage = "Your identity has been confirmed. You can continue into ScamAI.";
    StatusIcon = CircleCheck;
    tone = "success";
  } else if (status === "in_review") {
    statusTitle = "Your ID is being reviewed";
    statusMessage = "A reviewer is checking your submission. We’ll show the result here when it is ready.";
    StatusIcon = Clock3;
    tone = "review";
  } else if (isUnfinished) {
    statusTitle = "Checking your result…";
    statusMessage = "Finish any remaining steps with Didit, or wait while your result is processed.";
    StatusIcon = LoaderCircle;
    tone = "progress";
  } else if (status === "declined") {
    statusTitle = "We couldn’t verify your identity";
    // Didit declines when the ID's name doesn't match the account's (backend verification README).
    statusMessage = "The name on your ID must match the first and last name on your account. You can start a new attempt; for your privacy, no other decline details are shown here.";
    StatusIcon = ShieldAlert;
    tone = "error";
  } else if (isTimedOut) {
    statusTitle = "Your verification timed out";
    statusMessage = "The previous session was not completed in time. Start a new attempt when you’re ready.";
    StatusIcon = Clock3;
    tone = "error";
  } else if (status === "kyc_expired") {
    statusTitle = "Your verified ID has expired";
    statusMessage = "Please complete verification again with a current identity document.";
    StatusIcon = ShieldAlert;
    tone = "error";
  }

  return <div className="verification-card">
    <div className={`verification-status verification-status-${tone}`} role="status">
      <span><StatusIcon className={isUnfinished ? "spin" : ""} aria-hidden="true" /></span>
      <div><strong>{statusTitle}</strong><p>{statusMessage}</p></div>
    </div>

    {!state?.verified && status !== "in_review" && <div className="verification-checks">{checks.map(({ icon: Icon, title, description }) => <div className="verification-check" key={title}>
      <span><Icon aria-hidden="true" /></span><div><h2>{title}</h2><p>{description}</p></div>
    </div>)}</div>}

    <div className="verification-privacy"><ShieldCheck aria-hidden="true" /><p><strong>Your privacy matters:</strong> Your document and selfie are handled by Didit. ScamAI receives the verification result, not your ID images or document details.</p></div>
    {error && <div className="verification-error" role="alert"><ShieldAlert aria-hidden="true" /><span>{error}</span></div>}

    <div className="verification-actions">
      {state?.verified ? <button className="verification-continue" type="button" onClick={() => router.replace("/dashboard")}>Continue to dashboard<ArrowRight aria-hidden="true" /></button>
        : status === "in_review" ? <button className="verification-secondary" type="button" onClick={() => window.location.reload()}><RefreshCw aria-hidden="true" />Check again</button>
          : <button className="verification-continue" type="button" onClick={() => void startVerification()} disabled={!API_URL || isStarting}>
            {isStarting ? <LoaderCircle className="spin" aria-hidden="true" /> : isUnfinished ? <ExternalLink aria-hidden="true" /> : canRetry ? <RefreshCw aria-hidden="true" /> : <ShieldCheck aria-hidden="true" />}
            {isStarting ? "Opening Didit…" : isUnfinished ? "Continue verification" : canRetry ? "Try again" : "Verify my identity"}
          </button>}
    </div>
  </div>;
}
