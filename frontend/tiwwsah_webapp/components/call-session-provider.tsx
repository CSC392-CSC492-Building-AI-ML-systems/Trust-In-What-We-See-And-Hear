"use client";

// AI-assisted code (written with Codex), cited per the CSC398 AI policy.

import { createContext, ReactNode, useContext, useEffect, useMemo, useState } from "react";

export type ActiveCall = {
  id: string;
  wsUrl: string;
  initialError?: string;
  startedAt: number;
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
    if (!activeCall) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [activeCall]);

  const elapsedSeconds = activeCall ? Math.max(0, Math.floor((now - activeCall.startedAt) / 1000)) : 0;
  const value = useMemo<CallSessionContextValue>(() => ({
    activeCall,
    elapsedSeconds,
    startCall: (call) => {
      const startedAt = Date.now();
      setNow(startedAt);
      setActiveCall({ ...call, startedAt });
    },
    endCall: () => setActiveCall(null),
  }), [activeCall, elapsedSeconds]);

  return <CallSessionContext.Provider value={value}>{children}</CallSessionContext.Provider>;
}

export function useCallSession() {
  const context = useContext(CallSessionContext);
  if (!context) throw new Error("useCallSession must be used within CallSessionProvider.");
  return context;
}
