import { OnboardingForm } from "@/components/onboarding-form";
import { SetupSignOut } from "@/components/setup-sign-out";
import { ShieldCheck } from "lucide-react";

export default function OnboardingPage() {
  return (
    <main className="onboarding-page">
      <header className="onboarding-header">
        <div className="onboarding-brand">
          <ShieldCheck aria-hidden="true" />
          <span>ScamAI</span>
        </div>
        <SetupSignOut />
      </header>

      <section className="onboarding-content" aria-labelledby="onboarding-title">
        <div className="onboarding-intro">
          <h1 id="onboarding-title">Personalize your training</h1>
          <p>Tell us a little about yourself so future simulations can feel relevant.</p>
        </div>
        <OnboardingForm />
      </section>
    </main>
  );
}


// Onboarding questions:
// Age rage
// Interests
// technological literacy / how active on social media
// language / occupation?
