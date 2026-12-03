"use client";

// AI-assisted code (written with Codex), cited per the CSC398 AI policy.

import { createContext, ReactNode, useCallback, useContext, useEffect, useMemo, useState } from "react";

export type ActiveCall = {
  id: string;
  wsUrl: string;
  initialError?: string;
  startedAt: number | null;
  callerName: string;
  callerInitials: string;
  scenario: {
    title: string;
    difficulty: "easy" | "medium" | "hard";
    maxDurationSeconds: number;
  };
};

type CallSessionContextValue = {
  activeCall: ActiveCall | null;
  elapsedSeconds: number;
  startCall: (call: Omit<ActiveCall, "startedAt">) => void;
  startCallTimer: () => void;
  endCall: () => void;
};

const CallSessionContext = createContext<CallSessionContextValue | null>(null);

export function formatCallDuration(totalSeconds: number) {
  const minutes = Math.floor(totalSeconds / 60).toString().padStart(2, "0");
  const seconds = (totalSeconds % 60).toString().padStart(2, "0");
  return `${minutes}:${seconds}`;
}

export function CallSessionProvider({ children }: { children: ReactNode }) {
  const [activeCall, setActiveCall] = useState<ActiveCall | null>(null);
  const [now, setNow] = useState(0);

  useEffect(() => {
    if (!activeCall?.startedAt) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [activeCall?.startedAt]);

  const elapsedSeconds = activeCall?.startedAt
    ? Math.max(0, Math.floor((now - activeCall.startedAt) / 1000))
    : 0;
  const startCallTimer = useCallback(() => {
    const startedAt = Date.now();
    setNow(startedAt);
    setActiveCall((current) => current && current.startedAt === null
      ? { ...current, startedAt }
      : current);
  }, []);
  const value = useMemo<CallSessionContextValue>(() => ({
    activeCall,
    elapsedSeconds,
    startCall: (call) => {
      setNow(0);
      setActiveCall({ ...call, startedAt: null });
    },
    startCallTimer,
    endCall: () => setActiveCall(null),
  }), [activeCall, elapsedSeconds, startCallTimer]);

  return <CallSessionContext.Provider value={value}>{children}</CallSessionContext.Provider>;
}

export function useCallSession() {
  const context = useContext(CallSessionContext);
  if (!context) throw new Error("useCallSession must be used within CallSessionProvider.");
  return context;
}
