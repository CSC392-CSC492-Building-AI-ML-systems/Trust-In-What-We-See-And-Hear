"use client";

// AI-assisted code (written with Codex), cited per the CSC398 AI policy.

import { apiFetch } from "@/lib/api-fetch";
import {
  AlertTriangle,
  ArrowRight,
  BellRing,
  CheckCircle2,
  Clock3,
  Flame,
  History,
  Mic2,
  PhoneCall,
  ShieldCheck,
  Sparkles,
  Target,
  TrendingUp,
  UsersRound,
} from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";

type CallOutcome = "recognized_scam" | "partially_complied" | "fully_complied" | "inconclusive";
type CallStatus = "queued" | "in_progress" | "completed" | "failed" | "canceled";
type CallItem = {
  id: string;
  persona_name: string;
  scenario_title: string;
  status: CallStatus;
  outcome: CallOutcome | null;
  score: number | null;
  created_at: string;
  ended_at: string | null;
  duration_seconds: number | null;
  is_test: boolean;
};
type CallDetail = CallItem & {
  summary: { red_flags_missed: string[] } | null;
};
type Profile = {
  first_name: string;
  verified: boolean;
  voice_status: "uploaded" | "training" | "ready" | "failed" | null;
};
type Page<T> = { items: T[]; limit: number; offset: number };
type ApiError = { detail?: { message?: string } };
type DashboardData = {
  profile: Profile;
  calls: CallItem[];
  incomingFriends: number;
  incomingConsents: number;
  missedFlags: string[];
};

const API_URL = process.env.NEXT_PUBLIC_API_URL;
const OUTCOME_LABELS: Record<CallOutcome, string> = {
  recognized_scam: "Scam recognized",
  partially_complied: "Partially complied",
  fully_complied: "Fully complied",
  inconclusive: "Inconclusive",
};

async function readResponse<T>(response: Response): Promise<T> {
  if (response.ok) return response.json() as Promise<T>;
  const error = await response.json().catch(() => null) as ApiError | null;
  throw new Error(error?.detail?.message ?? `Request failed (${response.status}).`);
}

function formatDate(value: string) {
  return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(new Date(value));
}

function practiceStreak(calls: CallItem[]) {
  const days = [...new Set(calls.filter((call) => call.status === "completed").map((call) => {
    const date = new Date(call.ended_at ?? call.created_at);
    return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  }))].sort((a, b) => b - a);
  if (!days.length) return 0;
  const today = new Date();
  const todayStart = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  const day = 86_400_000;
  if (todayStart - days[0] > day) return 0;
  let streak = 1;
  for (let index = 1; index < days.length; index += 1) {
    if (days[index - 1] - days[index] !== day) break;
    streak += 1;
  }
  return streak;
}

function scoreCoordinates(scores: number[]) {
  return scores.map((score, index) => ({
    x: scores.length === 1 ? 260 : 42 + index * (438 / (scores.length - 1)),
    y: 125 - score * 1.05,
  }));
}

function DashboardSkeleton() {
  return <section className="page dashboard-page dashboard-skeleton" role="status" aria-label="Loading dashboard" aria-busy="true">
    <header className="dashboard-hero dashboard-skeleton-hero" aria-hidden="true">
      <div><span className="skeleton-block skeleton-eyebrow" /><span className="skeleton-block skeleton-title" /><span className="skeleton-block skeleton-copy" /></div>
      <div className="dashboard-hero-action"><span className="skeleton-block skeleton-action-title" /><span className="skeleton-block skeleton-action-button" /><span className="skeleton-block skeleton-action-copy" /></div>
    </header>

    <div className="dashboard-stats" aria-hidden="true">{Array.from({ length: 4 }, (_, index) => <article key={index}>
      <span className="skeleton-block skeleton-stat-icon" /><div><span className="skeleton-block skeleton-stat-label" /><span className="skeleton-block skeleton-stat-value" /></div>
    </article>)}</div>

    <div className="dashboard-main-grid" aria-hidden="true">
      <section className="dashboard-card dashboard-performance"><span className="skeleton-block skeleton-card-kicker" /><span className="skeleton-block skeleton-card-title" /><div className="skeleton-chart"><span /><span /><span /><span /></div></section>
      <section className="dashboard-card dashboard-attention"><span className="skeleton-block skeleton-card-kicker" /><span className="skeleton-block skeleton-card-title" /><div className="skeleton-attention-list">{Array.from({ length: 3 }, (_, index) => <span className="skeleton-block" key={index} />)}</div></section>
    </div>

    <div className="dashboard-lower-grid" aria-hidden="true"><section className="dashboard-card dashboard-recent">
      <span className="skeleton-block skeleton-card-kicker" /><span className="skeleton-block skeleton-card-title" />
      <div className="skeleton-recent-list">{Array.from({ length: 3 }, (_, index) => <div key={index}><span className="skeleton-block skeleton-recent-icon" /><span><i className="skeleton-block" /><i className="skeleton-block" /></span><i className="skeleton-block skeleton-recent-score" /></div>)}</div>
    </section></div>
  </section>;
}

export function Dashboard() {
  const [data, setData] = useState<DashboardData | null>(null);
  const [error, setError] = useState(API_URL ? "" : "NEXT_PUBLIC_API_URL is not configured.");

  useEffect(() => {
    if (!API_URL) return;
    let active = true;
    const params = "limit=100&offset=0";
    void Promise.all([
      apiFetch(`${API_URL}/api/v1/users/me`, "GET"),
      apiFetch(`${API_URL}/api/v1/calls?${params}`, "GET"),
      apiFetch(`${API_URL}/api/v1/friend-requests?direction=incoming&${params}`, "GET"),
      apiFetch(`${API_URL}/api/v1/consents/requests?direction=incoming&${params}`, "GET"),
    ]).then(async ([profileResponse, callsResponse, friendsResponse, consentsResponse]) => {
      const [profile, callPage, friendPage, consentPage] = await Promise.all([
        readResponse<Profile>(profileResponse),
        readResponse<Page<CallItem>>(callsResponse),
        readResponse<Page<unknown>>(friendsResponse),
        readResponse<Page<unknown>>(consentsResponse),
      ]);
      const recentCompleted = callPage.items.filter((call) => call.status === "completed").slice(0, 5);
      const details = await Promise.all(recentCompleted.map(async (call) => {
        try {
          return await readResponse<CallDetail>(await apiFetch(`${API_URL}/api/v1/calls/${call.id}`, "GET"));
        } catch {
          return null;
        }
      }));
      if (!active) return;
      setData({
        profile,
        calls: callPage.items,
        incomingFriends: friendPage.items.length,
        incomingConsents: consentPage.items.length,
        missedFlags: details.flatMap((detail) => detail?.summary?.red_flags_missed ?? []),
      });
    }).catch((loadError: unknown) => {
      if (active) setError(loadError instanceof Error ? loadError.message : "Unable to load your dashboard.");
    });
    return () => { active = false; };
  }, []);

  const completed = useMemo(() => data?.calls.filter((call) => call.status === "completed") ?? [], [data]);
  const scored = completed.filter((call) => call.score !== null);
  const averageScore = scored.length ? Math.round(scored.reduce((sum, call) => sum + (call.score ?? 0), 0) / scored.length) : null;
  const recognized = completed.filter((call) => call.outcome === "recognized_scam").length;
  const streak = practiceStreak(completed);
  const chartCalls = scored.slice(0, 7).reverse();
  const chartScores = chartCalls.map((call) => call.score ?? 0);
  const chartCoordinates = scoreCoordinates(chartScores);
  const flagCounts = data?.missedFlags.reduce<Record<string, number>>((counts, flag) => {
    const key = flag.trim().toLowerCase();
    if (key) counts[key] = (counts[key] ?? 0) + 1;
    return counts;
  }, {}) ?? {};
  const mostMissed = Object.entries(flagCounts).sort((a, b) => b[1] - a[1])[0];
  const recentCalls = data?.calls.slice(0, 3) ?? [];

  if (error) return <section className="page dashboard-page"><div className="dashboard-state dashboard-error"><AlertTriangle aria-hidden="true" /><h1>Unable to load dashboard</h1><p>{error}</p><button type="button" onClick={() => window.location.reload()}>Try again</button></div></section>;
  if (!data) return <DashboardSkeleton />;

  const attention = [
    data.incomingFriends ? { icon: UsersRound, text: `${data.incomingFriends} incoming friend ${data.incomingFriends === 1 ? "request" : "requests"}`, href: "/friends" } : null,
    data.incomingConsents ? { icon: ShieldCheck, text: `${data.incomingConsents} consent ${data.incomingConsents === 1 ? "request" : "requests"} to review`, href: "/friends" } : null,
    data.profile.voice_status !== "ready" ? { icon: Mic2, text: "Add your profile voice", href: "/history" } : null,
  ].filter(Boolean) as Array<{ icon: typeof UsersRound; text: string; href: string }>;

  return <section className="page dashboard-page">
    <header className="dashboard-hero">
      <div><p className="eyebrow">Your training hub</p><h1>Welcome back, {data.profile.first_name}</h1><p>Keep building the instincts to recognize pressure, urgency, and impersonation.</p></div>
      <div className="dashboard-hero-action">
        <Target aria-hidden="true" />
        <div className="dashboard-hero-action-heading"><small>Continue improving</small><strong>{mostMissed ? `Practice spotting ${mostMissed[0]}` : "Build your scam awareness"}</strong></div>
        <Link href="/simulations/new"><PhoneCall aria-hidden="true" />Practice now</Link>
        <span className="dashboard-hero-action-description">{mostMissed ? `You missed this warning sign in ${mostMissed[1]} recent ${mostMissed[1] === 1 ? "call" : "calls"}. Try another scenario and watch for it.` : "Complete another simulation to receive personalized guidance."}</span>
      </div>
    </header>

    <div className="dashboard-stats">
      <article><span><History aria-hidden="true" /></span><div><small>Completed calls</small><strong>{completed.length}</strong></div></article>
      <article><span><TrendingUp aria-hidden="true" /></span><div><small>Average score</small><strong>{averageScore ?? "—"}</strong></div></article>
      <article><span><ShieldCheck aria-hidden="true" /></span><div><small>Scams recognized</small><strong>{recognized}</strong></div></article>
      <article><span><Flame aria-hidden="true" /></span><div><small>Practice streak</small><strong>{streak}<em>{streak === 1 ? " day" : " days"}</em></strong></div></article>
    </div>

    <div className="dashboard-main-grid">
      <section className="dashboard-card dashboard-performance">
        <div className="dashboard-card-heading"><div><p className="eyebrow">Recent performance</p><h2>Call scores over time</h2><p className="dashboard-chart-description">Your last {chartScores.length || 0} scored {chartScores.length === 1 ? "call" : "calls"}, measured from 0 to 100.</p></div>{chartScores.length > 1 && <span className={chartScores.at(-1)! >= chartScores.at(-2)! ? "trend-up" : "trend-down"}>{chartScores.at(-1)! >= chartScores.at(-2)! ? "+" : ""}{chartScores.at(-1)! - chartScores.at(-2)!} pts</span>}</div>
        {chartScores.length ? <div className="dashboard-chart">
          <svg viewBox="0 0 500 145" role="img" aria-label={`Call scores from oldest to newest: ${chartScores.join(", ")} out of 100`}>
            {[100, 75, 50, 25, 0].map((value) => { const y = 125 - value * 1.05; return <g className="dashboard-chart-grid" key={value}><text x="3" y={y + 3}>{value}</text><line x1="34" y1={y} x2="490" y2={y} /></g>; })}
            <polyline points={chartCoordinates.map(({ x, y }) => `${x},${y}`).join(" ")} />
            {chartCoordinates.map(({ x, y }, index) => <g className="dashboard-chart-point" key={chartCalls[index].id}>
              <circle cx={x} cy={y} r="4" />
              <text x={x} y={Math.max(12, y - 9)}>{chartScores[index]}</text>
              <title>{`${formatDate(chartCalls[index].ended_at ?? chartCalls[index].created_at)}: ${chartScores[index]} out of 100`}</title>
            </g>)}
          </svg>
          <div>{chartCalls.map((call) => <span key={call.id}>{formatDate(call.ended_at ?? call.created_at)}</span>)}</div>
        </div> : <div className="dashboard-chart-empty"><TrendingUp aria-hidden="true" /><p>Complete a scored call to begin tracking your progress.</p></div>}
      </section>

      <section className={`dashboard-card dashboard-attention ${attention.length ? "dashboard-attention-active" : ""}`}>
        <div className="dashboard-card-heading"><div><p className="eyebrow">Needs attention</p><h2>Account checklist</h2></div><div className="dashboard-attention-indicator"><BellRing aria-hidden="true" /><span>{attention.length}</span></div></div>
        {attention.length ? <div className="dashboard-attention-list">{attention.map(({ icon: Icon, text, href }) => <Link href={href} key={text}><span><Icon aria-hidden="true" /></span><strong>{text}</strong><ArrowRight aria-hidden="true" /></Link>)}</div> : <div className="dashboard-all-clear"><CheckCircle2 aria-hidden="true" /><strong>You’re all caught up</strong><p>No requests or account tasks need attention.</p></div>}
      </section>
    </div>

    <div className="dashboard-lower-grid">
      <section className="dashboard-card dashboard-recent">
        <div className="dashboard-card-heading"><div><p className="eyebrow">Latest activity</p><h2>Recent calls</h2></div><Link href="/history">View all<ArrowRight aria-hidden="true" /></Link></div>
        {recentCalls.length ? <div className="dashboard-recent-list">{recentCalls.map((call) => <Link href={`/history?call=${encodeURIComponent(call.id)}`} key={call.id}>
          <span className={`dashboard-call-icon outcome-${call.outcome ?? "inconclusive"}`}>{call.outcome === "recognized_scam" ? <CheckCircle2 aria-hidden="true" /> : <Clock3 aria-hidden="true" />}</span>
          <span><strong>{call.scenario_title}</strong><small>{call.persona_name} · {formatDate(call.created_at)}</small></span>
          <span className="dashboard-call-score">{call.score ?? "—"}<small>score</small></span>
          <em className={`outcome-${call.outcome ?? "inconclusive"}`}>{call.outcome ? OUTCOME_LABELS[call.outcome] : call.status.replaceAll("_", " ")}</em>
        </Link>)}</div> : <div className="dashboard-recent-empty"><Sparkles aria-hidden="true" /><p>Your latest simulations will appear here.</p></div>}
      </section>
    </div>
  </section>;
}
