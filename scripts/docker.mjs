// Run the whole stack in Docker: `npm run docker`. Use --hosted for the real pipeline demo.
//
// Starts the local Supabase stack with the CLI version pinned in package.json, applies new
// migrations and restores the demo data (unless given --no-demo-data), then runs
//   docker compose up --build --watch --force-recreate
// with the stack's own keys.
//
// --force-recreate: Compose Watch copies edits into the running containers, so a container reused
// from an earlier session can still hold edits that were since undone on the host.
//
// AI-assisted code (written with Claude Code and Codex), cited per the CSC398 AI policy.

import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  PIPELINE_DIR,
  ROOT,
  checkDocker,
  checkNode,
  checkPortsFree,
  fail,
  has,
  loadRootEnv,
  npm,
  parseOptions,
  port,
  prepareSupabase,
  run,
  step,
  supabaseStatus,
} from "./lib.mjs";

const MIN_COMPOSE = [2, 25];

checkNode();
const { demoData, hosted, hostedArgs } = parseOptions({ hosted: true });
const hostedHelp = hosted && (hostedArgs.includes("--help") || hostedArgs.includes("-h"));
let backendPort;
if (!hostedHelp) {
  loadRootEnv();
  backendPort = port("BACKEND_PORT", "8000");
  if (!hosted) port("PIPELINE_PORT", "8001");
  checkDocker();
  checkCompose();
}

if (hosted) {
  await runHosted(hostedArgs, backendPort);
} else {
  const { devDependencies } = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8"));
  const supabase = (args, options) =>
    npm(["exec", "--yes", "--", `supabase@${devDependencies.supabase}`, ...args], options);

  step("Starting the local Supabase stack and applying new migrations (the first run downloads its Docker images)");
  prepareSupabase(supabase, { demoData });
  const status = supabaseStatus(supabase);

  step("Starting the frontend, backend and pipeline mock (Ctrl+C stops them)");
  run("docker", ["compose", "up", "--build", "--watch", "--force-recreate"], {
    env: {
      SUPABASE_PUBLISHABLE_KEY: status.PUBLISHABLE_KEY,
      SUPABASE_SECRET_KEY: status.SECRET_KEY,
    },
  });
}

async function runHosted(args, backendPort) {
  if (backendPort !== undefined) {
    await checkPortsFree({ frontend: "3000", BACKEND_PORT: backendPort },
      "If these are the hosted demo's containers, run " +
        "`docker compose -p tiwwsah-hosted --env-file .env.hosted -f compose.yaml -f compose.hosted.yaml down`.");
    if (!has("cloudflared", ["--version"])) {
      fail("cloudflared is required on PATH (winget install Cloudflare.cloudflared or brew install cloudflared).");
    }
  }
  const windows = process.platform === "win32";
  const launcher = windows ? "py" : "python3";
  const probe = spawnSync(launcher, [
    "-c", "import sys; sys.exit(1) if sys.version_info < (3, 9) else print(sys.executable)",
  ], { encoding: "utf8" });
  if (probe.status !== 0 || !probe.stdout.trim()) {
    fail(`Python 3.9 or newer is required (check \`${launcher} --version\`).`);
  }
  // The Python process shares the console and owns shutdown.
  const signals = ["SIGINT", "SIGTERM", "SIGHUP", ...(windows ? ["SIGBREAK"] : [])];
  const ignore = () => {};
  for (const signal of signals) process.on(signal, ignore);
  try {
    const child = spawn(probe.stdout.trim(), [path.join(PIPELINE_DIR, "dev", "hosted_demo.py"), ...args], {
      cwd: ROOT,
      env: backendPort === undefined ? process.env : { ...process.env, BACKEND_PORT: backendPort },
      stdio: "inherit",
    });
    process.exitCode = await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", (code) => resolve(code ?? 1));
    });
  } catch (error) {
    fail(`Could not start the hosted demo: ${error.message}`);
  } finally {
    for (const signal of signals) process.off(signal, ignore);
  }
}

function checkCompose() {
  const required = `Docker Compose ${MIN_COMPOSE.join(".")} or newer is required`;
  const version = run("docker", ["compose", "version", "--short"], {
    capture: true,
    allowFailure: true,
  });
  if (version === null) fail(`${required}.`);
  const [major, minor] = version.trim().replace(/^v/, "").split(".").map(Number);
  if (major < MIN_COMPOSE[0] || (major === MIN_COMPOSE[0] && minor < MIN_COMPOSE[1])) {
    fail(`${required} (found ${version.trim()}).`);
  }
}
