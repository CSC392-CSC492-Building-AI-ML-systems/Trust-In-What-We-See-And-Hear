"use client";

import { createClient } from "@/lib/supabase/client";
import { getValidAccessToken } from "@/lib/supabase/auth-session";
import { usePathname, useRouter } from "next/navigation";
import { useEffect } from "react";
import { accountProgressPath, getAccountProgress } from "@/lib/account-progress";

const publicPaths = new Set(["/", "/auth/confirm"]);

export function AuthGuard() {
  const pathname = usePathname();
  const router = useRouter();

  useEffect(() => {
    if (publicPaths.has(pathname)) return;

    const supabase = createClient();
    let active = true;

    async function checkSession() {
      const accessToken = await getValidAccessToken();
      if (!active) return;
      if (!accessToken) {
        router.replace("/");
        return;
      }

      try {
        const progress = await getAccountProgress();
        if (!active) return;

        const isOnboarding = pathname === "/onboarding" || pathname.startsWith("/onboarding/");
        const isVerification = pathname === "/verify-identity";
        const isSetupPage = isOnboarding || isVerification;
        const requiredPath = accountProgressPath(progress);

        if (progress === "ready") {
          if (isSetupPage) router.replace(requiredPath);
        } else if (pathname !== requiredPath && !(progress === "needs_onboarding" && isOnboarding)) {
          router.replace(requiredPath);
        }
      } catch {
        // Keep the current page available during a temporary backend outage.
        // Individual pages surface their own request errors where applicable.
      }
    }

    checkSession();

    const { data: { subscription } } = supabase.auth.onAuthStateChange(
      (_event, session) => {
        if (!session) router.replace("/");
      },
    );

    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, [pathname, router]);

  return null;
}
