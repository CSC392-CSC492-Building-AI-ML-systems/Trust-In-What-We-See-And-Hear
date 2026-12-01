// AI-assisted code (written with Codex), cited per the CSC398 AI policy.

import { IdentityVerification } from "@/components/identity-verification";
import { SetupSignOut } from "@/components/setup-sign-out";
import { ShieldCheck } from "lucide-react";

export default function VerifyIdentityPage() {
  return (
    <main className="verification-page">
      <header className="onboarding-header">
        <div className="onboarding-brand">
          <ShieldCheck aria-hidden="true" />
          <span>ScamAI</span>
        </div>
        <SetupSignOut />
      </header>

      <section className="verification-content" aria-labelledby="verification-title">
        <div className="verification-intro">
          <p className="verification-kicker">Identity and consent</p>
          <h1 id="verification-title">Verify your identity</h1>
          <p>Complete a secure document and liveness check with Didit to protect personalized and voice-enabled features.</p>
        </div>
        <IdentityVerification />
      </section>
    </main>
  );
}

