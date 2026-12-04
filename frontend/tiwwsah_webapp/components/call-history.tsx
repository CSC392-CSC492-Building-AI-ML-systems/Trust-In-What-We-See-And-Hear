"use client";

// AI-assisted code (written with Codex), cited per the CSC398 AI policy.

import { formatCallDuration } from "@/components/call-session-provider";
import { apiFetch } from "@/lib/api-fetch";
import { AlertTriangle, CheckCircle2, ChevronRight, Clock3, History, LoaderCircle, ShieldCheck, Target, UserRound, X, XCircle } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

type CallOutcome = "recognized_scam" | "partially_complied" | "fully_complied" | "inconclusive";
type CallStatus = "queued" | "in_progress" | "completed" | "failed" | "canceled";
type CallSummary = {
  outcome: CallOutcome; score: number | null; summary: string;
  did_well: string[]; to_improve: string[]; red_flags_noticed: string[];
  red_flags_missed: string[]; sensitive_info_shared: boolean; duration_seconds: number | null;
};
type CallListItem = {
  id: string; consent_id: string | null; scenario_id: string | null;
  persona_name: string; scenario_title: string; status: CallStatus;
  outcome: CallOutcome | null; score: number | null; created_at: string;
  started_at: string | null; ended_at: string | null; duration_seconds: number | null;
  is_test: boolean;
};
type CallDetail = CallListItem & { summary: CallSummary | null; failure_reason: string | null };
type Page<T> = { items: T[]; limit: number; offset: number };
type ApiError = { detail?: { message?: string } };
const API_URL = process.env.NEXT_PUBLIC_API_URL;
const OUTCOME_LABELS: Record<CallOutcome, string> = {
  recognized_scam: "Scam recognized", partially_complied: "Partially complied",
  fully_complied: "Fully complied", inconclusive: "Inconclusive",
};
const STATUS_LABELS: Record<CallStatus, string> = {
  queued: "Connecting", in_progress: "In progress", completed: "Completed",
  failed: "Failed", canceled: "Canceled",
};

async function readResponse<T>(response: Response): Promise<T> {
  if (response.ok) return response.json() as Promise<T>;
  const error = await response.json().catch(() => null) as ApiError | null;
  throw new Error(error?.detail?.message ?? `Request failed (${response.status}).`);
}

function formatDate(value: string) {
  return new Intl.DateTimeFormat(undefined, {
    month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit",
  }).format(new Date(value));
}

function formatScore(score: number | null) {
  return score === null ? "—" : `${score}/100`;
}

function OutcomeIcon({ outcome }: { outcome: CallOutcome | null }) {
  if (outcome === "recognized_scam") return <CheckCircle2 aria-hidden="true" />;
  if (outcome === "inconclusive" || outcome === null) return <AlertTriangle aria-hidden="true" />;
  return <XCircle aria-hidden="true" />;
}

export function CallHistory() {
  const requestedCallId = useSearchParams().get("call");
  const [calls, setCalls] = useState<CallListItem[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedCall, setSelectedCall] = useState<CallDetail | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isLoadingDetail, setIsLoadingDetail] = useState(false);
  const [error, setError] = useState("");
  const appliedRequestedCallRef = useRef<string | null>(null);

  const loadCalls = useCallback(async (showLoading = true) => {
    if (!API_URL) { setError("NEXT_PUBLIC_API_URL is not configured."); setIsLoading(false); return; }
    if (showLoading) setIsLoading(true);
    try {
      const response = await apiFetch(`${API_URL}/api/v1/calls?limit=100&offset=0`, "GET");
      const page = await readResponse<Page<CallListItem>>(response);
      setCalls(page.items);
      if (requestedCallId && appliedRequestedCallRef.current !== requestedCallId) {
        appliedRequestedCallRef.current = requestedCallId;
        setSelectedId(requestedCallId);
      }
      setError("");
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Unable to load call history.");
    } finally {
      if (showLoading) setIsLoading(false);
    }
  }, [requestedCallId]);

  useEffect(() => {
    const initialLoad = window.setTimeout(() => { void loadCalls(); }, 0);
    return () => window.clearTimeout(initialLoad);
  }, [loadCalls]);
  useEffect(() => {
    if (!calls.some((call) => call.status === "queued" || call.status === "in_progress")) return;
    const refresh = window.setInterval(() => { void loadCalls(false); }, 5_000);
    return () => window.clearInterval(refresh);
  }, [calls, loadCalls]);

  const selectedStatus = calls.find((call) => call.id === selectedId)?.status;
  useEffect(() => {
    if (!selectedId || !API_URL) return;
    let active = true;
    const detailLoad = window.setTimeout(() => {
      setIsLoadingDetail(true);
      void apiFetch(`${API_URL}/api/v1/calls/${selectedId}`, "GET")
        .then((response) => readResponse<CallDetail>(response))
        .then((call) => { if (active) setSelectedCall(call); })
        .catch((detailError: unknown) => {
          if (active) setError(detailError instanceof Error ? detailError.message : "Unable to load call feedback.");
        })
        .finally(() => { if (active) setIsLoadingDetail(false); });
    }, 0);
    return () => { active = false; window.clearTimeout(detailLoad); };
  }, [selectedId, selectedStatus]);

  const completedCount = useMemo(() => calls.filter((call) => call.status === "completed").length, [calls]);
  const summary = selectedCall?.summary;

  return <section className="page history-page">
    <header className="page-header">
      <div><p className="eyebrow">Practice results</p><h1>Call History</h1><p>Review completed simulations and the warning signs you encountered.</p></div>
      <div className="history-total"><History aria-hidden="true" /><span><strong>{completedCount}</strong> completed {completedCount === 1 ? "call" : "calls"}</span></div>
    </header>

    {error && <div className="friends-alert friends-alert-error simulation-alert" role="alert"><X aria-hidden="true" /><p>{error}</p><button type="button" onClick={() => void loadCalls()}>Try again</button></div>}

    {isLoading ? <div className="history-empty"><span><LoaderCircle className="spin" aria-hidden="true" /></span><h2>Loading call history…</h2></div> : !calls.length ? (
      <div className="history-empty"><span><Clock3 aria-hidden="true" /></span><h2>No calls yet</h2><p>Complete a simulation and its results will appear here after scoring.</p></div>
    ) : <div className="history-layout">
      <div className="history-list">{calls.map((call) => {
        const outcomeClass = call.outcome ? `outcome-${call.outcome}` : "outcome-inconclusive";
        return <button type="button" className={`history-row ${selectedId === call.id ? "history-row-selected" : ""}`} key={call.id} onClick={() => setSelectedId(call.id)}>
          <span className={`history-outcome-icon ${outcomeClass}`}><OutcomeIcon outcome={call.outcome} /></span>
          <span className="history-row-main"><strong>{call.scenario_title}</strong><small>{call.persona_name} · {formatDate(call.created_at)}</small></span>
          <span className="history-row-result"><strong>{formatScore(call.score)}</strong><small>score</small></span>
          <span className={`history-outcome ${outcomeClass}`}>{call.outcome ? OUTCOME_LABELS[call.outcome] : STATUS_LABELS[call.status]}</span>
          <ChevronRight aria-hidden="true" />
        </button>;
      })}</div>

      <aside className="history-detail">
        {isLoadingDetail ? <div className="history-detail-placeholder"><LoaderCircle className="spin" aria-hidden="true" /><h2>Loading feedback…</h2></div> : selectedCall && summary ? <>
          <div className="history-detail-heading">
            <div><p className="eyebrow">Call feedback</p><h2>{selectedCall.scenario_title}</h2><span>{formatDate(selectedCall.ended_at ?? selectedCall.created_at)} · {formatCallDuration(summary.duration_seconds ?? 0)}</span><span className="history-detail-caller"><UserRound aria-hidden="true" />Caller: <strong>{selectedCall.persona_name}</strong></span></div>
            <div className={`history-score outcome-${summary.outcome}`}><strong>{formatScore(summary.score)}</strong><small>Score</small></div>
          </div>
          <p className="history-summary">{summary.summary}</p>
          <div className="history-feedback-grid">
            <section><h3><ShieldCheck aria-hidden="true" />What you did well</h3>{summary.did_well.length ? <ul>{summary.did_well.map((item) => <li key={item}>{item}</li>)}</ul> : <p>No feedback recorded.</p>}</section>
            <section><h3><Target aria-hidden="true" />What to improve</h3>{summary.to_improve.length ? <ul>{summary.to_improve.map((item) => <li key={item}>{item}</li>)}</ul> : <p>No feedback recorded.</p>}</section>
          </div>
          <div className="history-flags">
            <section><h3>Red flags noticed</h3><div>{summary.red_flags_noticed.length ? summary.red_flags_noticed.map((flag) => <span key={flag}>{flag}</span>) : <small>None recorded</small>}</div></section>
            <section><h3>Red flags missed</h3><div>{summary.red_flags_missed.length ? summary.red_flags_missed.map((flag) => <span className="missed" key={flag}>{flag}</span>) : <small>None</small>}</div></section>
          </div>
        </> : selectedCall ? <div className="history-detail-placeholder"><AlertTriangle aria-hidden="true" /><h2>{STATUS_LABELS[selectedCall.status]}</h2><p>{selectedCall.failure_reason ? `The call ended with: ${selectedCall.failure_reason.replaceAll("_", " ")}.` : "Feedback will appear after the pipeline finishes scoring this call."}</p></div> : <div className="history-detail-placeholder"><History aria-hidden="true" /><h2>Select a call</h2><p>Choose a simulation to review its status and feedback.</p></div>}
      </aside>
    </div>}
  </section>;
}
