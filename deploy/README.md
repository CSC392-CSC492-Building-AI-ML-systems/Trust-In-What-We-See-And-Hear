# Deploying the app

How to put the app online as a web application you can share by link. The app isn't deployed yet; these steps deploy it from scratch, with no servers to look after:

| Part | Runs on | Address |
|---|---|---|
| Frontend (Next.js) | [Vercel](https://vercel.com) | `https://<project>.vercel.app` |
| Backend API (FastAPI) | [Google Cloud Run](https://cloud.google.com/run) | `https://tiwwsah-api-….run.app` |
| Voice pipeline, mock | Google Cloud Run | `https://tiwwsah-pipeline-mock-….run.app` |
| Database, sign-in, voice recordings | [Supabase](https://supabase.com) (hosted) | `https://<project-ref>.supabase.co` |

The deployment uses the **mock voice pipeline**: calls work end to end, but the caller speaks with a tone and fixed lines (see [What the mock does](#what-the-mock-does)). The real pipeline needs a GPU; see [The real voice pipeline](#the-real-voice-pipeline).

To run the app on your own computer instead, follow
[Local development](../README.md#local-development) in the root README.

## Why Cloud Run

Cloud Run runs the backend's existing Docker image as it is, including ffmpeg for voice uploads. It scales to zero when nobody is using the app, so you pay only while requests are being handled, and its free tier covers light use ([pricing](https://cloud.google.com/run/pricing)). It also keeps WebSocket connections open, which a call needs.

AWS Lambda would need the app rewritten around an adapter, ffmpeg packaged as a layer, and a
separate API Gateway WebSocket service for calls.

Scaling to zero has one cost: the first request after the app has been idle waits a few seconds while an instance starts.

## Files

| File | What it is |
|---|---|
| [`deploy-cloud-run.sh`](deploy-cloud-run.sh) | Builds the backend and mock pipeline images, pushes them to Google Cloud, and deploys them to Cloud Run |
| [`.env.example`](.env.example) | The script's settings; copy it to `deploy/.env` |
| [`../backend/Dockerfile`](../backend/Dockerfile) | Its `api-prod` stage is the backend image, and `pipeline-mock-prod` the mock pipeline's |

The frontend needs no files: Vercel builds it from `frontend/tiwwsah_webapp`.

## What you need

- Accounts:
  - **Google Cloud**, with billing enabled (Cloud Run requires it, even within the free tier);
  - **Vercel**, signed in with GitHub, with access to this repository;
  - access to the team's **Supabase** project;
  - **Didit**, for identity verification (free to sign up).
- On your computer:
  - [**gcloud**](https://cloud.google.com/sdk/docs/install), the Google Cloud command line;
  - **Docker**, running;
  - **git** and a copy of this repository.

The deploy script runs on macOS, Linux, or Windows through WSL.

## 1. Supabase

The team's hosted project already has the schema: merging into `main` applies new migrations
through the Supabase GitHub integration ([supabase/README.md](../supabase/README.md)).

1. From **Project Settings → API Keys**, note:
   - the project URL, `https://<project-ref>.supabase.co`;
   - the **publishable** key, `sb_publishable_…`;
   - the **secret** key, `sb_secret_…`. It bypasses every access rule: it goes only in
     `deploy/.env`, never in Vercel or anywhere public.
2. Check **Authentication → Sign In / Providers** and the email templates are set up as in
   [section 1 of docs/authentication.md](../docs/authentication.md).
3. **Set up your own email sender before anyone outside the team signs up.** Supabase's built-in
   sender only sends to the email addresses of the project's team members; anyone else's sign-up
   fails with "Email address not authorized". It also sends only a few emails an hour. Add an email
   provider under **Authentication → Emails → SMTP Settings** (for example Resend or SendGrid; both
   have free plans). Custom SMTP starts at 30 emails an hour, which can be raised under
   **Authentication → Rate Limits**.

The Site URL and Redirect URLs are set in step 3, once the frontend has an address.

Starting from a new Supabase project instead? Apply the schema from the repository root with
`npx --yes supabase@3.1.0 login`, then `link --project-ref <project-ref>`, then `db push`.

## 2. Didit

Every new user verifies their identity after onboarding: the frontend doesn't let them into the
rest of the app until they have. So Didit is required, not optional.

1. Create the Didit application, the **Basic KYC** workflow and an API key as in
   ["Setting up Didit"](../backend/app/modules/verification/README.md#setting-up-didit), its
   steps 1 and 2. The deploy script sets the return URL itself.
2. Note the API key and the workflow's ID, both from the same environment:
   - **Sandbox** (`sk_test_…`, free): no real checks run, and Didit's page lets each user pick
     their own result, so anyone can approve themselves. Fine for trying the deployment or a demo.
   - **Live** (`sk_live_…`): real ID and face checks, about $0.33 each after the free monthly
     credit. Use it once real people use the link.

   [Sandbox and live](../backend/app/modules/verification/README.md#sandbox-and-live) has the
   details.

## 3. Create the frontend on Vercel

1. In Vercel, **Add New → Project**, and import this GitHub repository.
2. Set **Root Directory** to `frontend/tiwwsah_webapp`. Vercel detects Next.js; leave the build
   settings as they are.
3. Under **Environment Variables**, add:

   | Name | Value |
   |---|---|
   | `NEXT_PUBLIC_SUPABASE_URL` | The Supabase project URL |
   | `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | The publishable key |
   | `NEXT_PUBLIC_API_URL` | `https://placeholder.invalid` for now; step 5 sets it |

4. **Deploy.** When it finishes, note the production address, such as
   `https://tiwwsah.vercel.app` (**Settings → Domains**). This is the link you share.
5. In Supabase, **Authentication → URL Configuration**:
   - **Site URL**: the Vercel address;
   - **Redirect URLs**: add the Vercel address followed by `/**`.

## 4. Deploy the backend to Cloud Run

1. In the [Google Cloud console](https://console.cloud.google.com), create a project and link a
   billing account to it. Note the **project ID** (not the name).
2. Sign in from your computer:

   ```bash
   gcloud auth login
   ```

3. From the repository root, create the settings file:

   ```bash
   cp deploy/.env.example deploy/.env
   openssl rand -hex 32     # prints a value for PIPELINE_BACKEND_SECRET
   ```

   and fill in `deploy/.env`:

   | Setting | Value |
   |---|---|
   | `GCP_PROJECT` | The project ID |
   | `GCP_REGION` | Leave as `northamerica-northeast1` (Montreal), or [another region](https://cloud.google.com/run/docs/locations) |
   | `APP_URL` | The Vercel address from step 3 |
   | `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY` | From step 1 |
   | `PIPELINE_BACKEND_SECRET` | The value `openssl` printed |
   | `PIPELINE_WS_URL` | Leave empty (deploys the mock) |
   | `DIDIT_API_KEY`, `DIDIT_WORKFLOW_ID` | From step 2 |
   | `ADMIN_USER_IDS` | Optional. Who can list user reports: a JSON list of Supabase user IDs, e.g. `["<uuid>"]`. Set it here, because each deploy replaces every setting |

   `deploy/.env` holds secrets. Git ignores it; don't share it.

4. Deploy:

   ```bash
   bash deploy/deploy-cloud-run.sh
   ```

   The first run enables Cloud Run and Artifact Registry and takes several minutes. It ends by
   checking that both services answer publicly and printing the backend's address. If a check
   fails, it stops with an error instead of reporting success.

## 5. Connect the frontend to the backend

1. In Vercel, **Settings → Environment Variables**: set `NEXT_PUBLIC_API_URL` to the backend address
   the script printed (`https://tiwwsah-api-….run.app`, no trailing slash).
2. **Deployments → ⋯ → Redeploy** the latest deployment. `NEXT_PUBLIC_*` values are built into the
   frontend, so changing one always needs a redeploy.

## 6. Check it and share it

Open the Vercel address. The quickest check needs one account:

1. **Sign up**, then open the link in the confirmation email. It brings you back to the sign-in
   page: sign in.
2. **Onboarding**: accept the privacy policy, then answer the onboarding questions.
3. **Identity verification**: the app sends you to it next, and won't let you into the rest of the
   app until it's approved. Follow Didit's steps; with a Sandbox key, choose **Approved** when
   Didit asks for a result. Back in the app, the page checks the result; once it shows you're
   verified, press **Continue to dashboard**. ("In review" or "Declined" keeps you on the
   verification page.)
4. Under **Scenarios**, create a scenario if there are none.
5. Under **New Simulation**, pick the test friend ("River"), who needs no consent or voice, choose
   the scenario and start the call. Allow the microphone when the browser asks.

The Vercel address is now the link to share. A call from a real friend's voice also needs:

1. A second account that has done steps 1 to 3, and the two of you friends (under **Friends**).
2. A voice sample from the friend: on their **profile page** (their name on the account card at
   the bottom of the sidebar, or **Add your profile voice** on the dashboard), record and upload it.
   The recorder accepts 10 to 60 seconds, but the backend counts only speech, with silences
   trimmed, and needs at least 10 seconds of it, so record 20 to 30 seconds of steady talking.
3. The friend's consent: under **New Simulation → Request consent**, press **Request** beside the
   friend; they accept it under **Friends**. Each consent covers one call.

### What the mock does

The mock speaks the real call protocol without any AI models:

- the caller's voice is a tone with fixed lines, not the friend's cloned voice;
- it detects speech by loudness, so a quiet room works best;
- it never reports a result, so every call later shows as **failed (timed out)** in the call
  history.

Everything else (accounts, friends, consents, voice uploads, scenarios, starting calls, history)
works as it would with the real pipeline.

## Updating

| What changed | What to do |
|---|---|
| Frontend code | Nothing: Vercel deploys every push to `main` (and makes a preview for other branches) |
| Backend or mock code | `bash deploy/deploy-cloud-run.sh` from an up-to-date `main` |
| A backend setting in `deploy/.env` | `bash deploy/deploy-cloud-run.sh` |
| A migration | Nothing: merging into `main` applies it |
| The Vercel address | Update `APP_URL` and rerun the script, and update Supabase's URL Configuration |
| Didit from Sandbox to Live | Put the Live key and the Live workflow's ID in `deploy/.env` and rerun the script |

Vercel's preview deployments have their own addresses. The backend only accepts browser requests
from `APP_URL`, so previews can show pages but can't load data.

Logs: in the Google Cloud console, **Cloud Run → tiwwsah-api → Logs**, or
`gcloud run services logs read tiwwsah-api --region northamerica-northeast1`. Frontend logs are
under the Vercel project's **Logs**.

## The real voice pipeline

The real pipeline clones the friend's voice and scores the call, but needs a large NVIDIA GPU, which
costs money every hour it runs: 80 GB (such as an H100) for the default voice engine, Drama, or
48 GB (such as an L40S) with `--engine ming`. Keeping one running for everyone with the link
is expensive, so the team rents one only when needed, with `voice-pipeline/dev/pod.py`
([guide](../voice-pipeline/dev/POD.md)). To use one with this deployment:

1. Start a pod that reports to the deployed backend, with the same secret as `deploy/.env`:

   ```bash
   PIPELINE_BACKEND_SECRET=<the value in deploy/.env> \
     python3 voice-pipeline/dev/pod.py start --backend <backend address>
   ```

2. When it's ready, point the backend at it. This changes one setting without rebuilding anything:

   ```bash
   gcloud run services update tiwwsah-api --region northamerica-northeast1 \
     --update-env-vars PIPELINE_WS_URL=wss://<pod id>-8001.proxy.runpod.net
   ```

   Calls now go to the pod.
3. When you're done, **stop the pod** (`python3 voice-pipeline/dev/pod.py stop`), then rerun
   `bash deploy/deploy-cloud-run.sh` to go back to the mock (it resets every setting to
   `deploy/.env`).

The pod also stops itself after 30 minutes without a call (`--idle-minutes`). From then on, calls
fail until you switch back to the mock as in step 3.

## Costs and limits

- **Vercel**: the Hobby plan is free.
- **Cloud Run**: free within its monthly free tier, then billed by use. The script caps the backend
  at 3 instances and the mock at 1, so a traffic spike can't run up a large bill. To remove the
  cold-start wait, add `--min-instances 1` to the backend's `deploy` line in the script; that
  instance is then billed all the time.
- **Artifact Registry**: each deployment stores new images. Delete old ones under **Artifact
  Registry → tiwwsah** now and then to stay within the free storage.
- **Didit**: Sandbox is free. Live checks cost about $0.33 each after the free monthly credit.
- **Supabase**: the free plan pauses a project after a week without activity; resume it from the
  dashboard.
- **Secrets**: the backend's settings, including the Supabase secret key, are Cloud Run environment
  variables. Anyone with access to the Google Cloud project can read them, so add only people who
  need it. [Secret Manager](https://cloud.google.com/run/docs/configuring/services/secrets) can hide
  them further.

## Troubleshooting

| Problem | Likely cause |
|---|---|
| The script stops at `services enable` or `run deploy` with a billing error | Billing isn't linked to the project (step 4.1). |
| `run deploy` warns "Setting IAM policy failed", then the script stops because the health check fails or the mock isn't public | The service couldn't be made public: an organization policy forbids it, which happens with school or work Google accounts. Use a personal account's project. |
| Every page that loads data shows an error, and the browser console shows a CORS error | `APP_URL` doesn't exactly match the Vercel address in the browser, or `NEXT_PUBLIC_API_URL` wasn't set and redeployed (step 5). |
| Signing in fails, or every request returns 401 | The Supabase URL or keys in Vercel and `deploy/.env` are from different projects, or wrong. |
| Sign-up fails with "Email address not authorized" | The built-in email sender only sends to the team's addresses: set up SMTP (step 1.3). |
| The confirmation email never arrives | The email rate limit has been reached: raise it, or set up SMTP (step 1.3). |
| The email link opens a broken page | The Site URL and Redirect URLs in Supabase (step 3.5), or the email templates (step 1.2). |
| The verification page says verification is unavailable, or Didit answers `403` | `DIDIT_API_KEY` and `DIDIT_WORKFLOW_ID` are empty, wrong, or from different Didit environments (step 2). |
| The microphone is blocked | The browser's site permissions; the page itself is always HTTPS. |
| Starting a call with a friend fails | A step in [Check it and share it](#6-check-it-and-share-it) is missing, such as the consent or the voice sample. The error says which. |
| The first request after a while is slow | Cloud Run is starting an instance; see [Costs and limits](#costs-and-limits). |

AI-assisted documentation (written with Claude Code), cited per the CSC398 AI policy.
