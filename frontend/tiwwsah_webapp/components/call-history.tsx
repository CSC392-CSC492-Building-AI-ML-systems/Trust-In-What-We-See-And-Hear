"use client";

import { formatCallDuration } from "@/components/call-session-provider";
import { readMockCallHistory } from "@/lib/mock-call-history";
import type { CallOutcome, MockCallHistoryItem } from "@/lib/mock-call-history";
import { AlertTriangle, CheckCircle2, ChevronRight, Clock3, History, ShieldCheck, Target, XCircle } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

const OUTCOME_LABELS: Record<CallOutcome, string> = {
  recognized_scam: "Scam recognized",
  partially_complied: "Partially complied",
  fully_complied: "Fully complied",
  inconclusive: "Inconclusive",
};

function formatDate(timestamp: number) {
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(timestamp));
}

function OutcomeIcon({ outcome }: { outcome: CallOutcome }) {
  if (outcome === "recognized_scam") return <CheckCircle2 aria-hidden="true" />;
  if (outcome === "inconclusive") return <AlertTriangle aria-hidden="true" />;
  return <XCircle aria-hidden="true" />;
}

export function CallHistory() {
  const [calls, setCalls] = useState<MockCallHistoryItem[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  useEffect(() => {
    const refresh = () => setCalls(readMockCallHistory());
    refresh();
    window.addEventListener("storage", refresh);
    window.addEventListener("mock-call-history-updated", refresh);
    return () => {
      window.removeEventListener("storage", refresh);
      window.removeEventListener("mock-call-history-updated", refresh);
    };
  }, []);

  const selectedCall = useMemo(() => calls.find((call) => call.id === selectedId) ?? null, [calls, selectedId]);

  return (
    <section className="page history-page">
      <header className="page-header">
        <div><p className="eyebrow">Practice results</p><h1>Call History</h1><p>Review completed simulations and the warning signs you encountered.</p></div>
        <div className="history-total"><History aria-hidden="true" /><span><strong>{calls.length}</strong> completed {calls.length === 1 ? "call" : "calls"}</span></div>
      </header>

      {!calls.length ? (
        <div className="history-empty">
          <span><Clock3 aria-hidden="true" /></span>
          <h2>No completed calls yet</h2>
          <p>Finish a mock simulation and its summary will appear here after a few seconds.</p>
        </div>
      ) : (
        <div className="history-layout">
          <div className="history-list">
            {calls.map((call) => (
              <button type="button" className={`history-row ${selectedId === call.id ? "history-row-selected" : ""}`} key={call.id} onClick={() => setSelectedId(call.id)}>
                <span className={`history-outcome-icon outcome-${call.summary.outcome}`}><OutcomeIcon outcome={call.summary.outcome} /></span>
                <span className="history-row-main"><strong>{call.scenarioTitle}</strong><small>{call.callerName} · {formatDate(call.endedAt)}</small></span>
                <span className="history-row-result"><strong>{call.summary.score === null ? "—" : call.summary.score}</strong><small>score</small></span>
                <span className={`history-outcome outcome-${call.summary.outcome}`}>{OUTCOME_LABELS[call.summary.outcome]}</span>
                <ChevronRight aria-hidden="true" />
              </button>
            ))}
          </div>

          <aside className="history-detail">
            {selectedCall ? (
              <>
                <div className="history-detail-heading">
                  <div><p className="eyebrow">Call feedback</p><h2>{selectedCall.scenarioTitle}</h2><span>{formatDate(selectedCall.endedAt)} · {formatCallDuration(selectedCall.summary.duration_seconds ?? 0)}</span></div>
                  <div className={`history-score outcome-${selectedCall.summary.outcome}`}><strong>{selectedCall.summary.score ?? "—"}</strong><small>Score</small></div>
                </div>
                <p className="history-summary">{selectedCall.summary.summary}</p>
                <div className="history-feedback-grid">
                  <section><h3><ShieldCheck aria-hidden="true" />What you did well</h3>{selectedCall.summary.did_well.length ? <ul>{selectedCall.summary.did_well.map((item) => <li key={item}>{item}</li>)}</ul> : <p>No feedback recorded.</p>}</section>
                  <section><h3><Target aria-hidden="true" />What to improve</h3>{selectedCall.summary.to_improve.length ? <ul>{selectedCall.summary.to_improve.map((item) => <li key={item}>{item}</li>)}</ul> : <p>No feedback recorded.</p>}</section>
                </div>
                <div className="history-flags">
                  <section><h3>Red flags noticed</h3><div>{selectedCall.summary.red_flags_noticed.length ? selectedCall.summary.red_flags_noticed.map((flag) => <span key={flag}>{flag}</span>) : <small>None recorded</small>}</div></section>
                  <section><h3>Red flags missed</h3><div>{selectedCall.summary.red_flags_missed.length ? selectedCall.summary.red_flags_missed.map((flag) => <span className="missed" key={flag}>{flag}</span>) : <small>None</small>}</div></section>
                </div>
              </>
            ) : (
              <div className="history-detail-placeholder"><History aria-hidden="true" /><h2>Select a call</h2><p>Choose a completed simulation to review its feedback.</p></div>
            )}
          </aside>
        </div>
      )}
    </section>
  );
}
