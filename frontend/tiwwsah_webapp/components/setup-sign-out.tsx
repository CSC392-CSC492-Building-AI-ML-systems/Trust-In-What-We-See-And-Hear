"use client";

// AI-assisted code (written with Codex), cited per the CSC398 AI policy.

import { LoaderCircle, LogOut } from "lucide-react";
import { useState } from "react";
import { clearLocalSession } from "@/lib/supabase/auth-session";

/** Keeps sign-out available while the sidebar is hidden during account setup. */
export function SetupSignOut() {
  const [isSigningOut, setIsSigningOut] = useState(false);

  async function handleSignOut() {
    if (isSigningOut) return;
    setIsSigningOut(true);
    try {
      await clearLocalSession();
    } finally {
      window.location.replace("/");
    }
  }

  return (
    <button className="onboarding-sign-out" type="button" onClick={() => void handleSignOut()} disabled={isSigningOut}>
      {isSigningOut ? <LoaderCircle className="spin" aria-hidden="true" /> : <LogOut aria-hidden="true" />}
      <span>Sign out</span>
    </button>
  );
}
