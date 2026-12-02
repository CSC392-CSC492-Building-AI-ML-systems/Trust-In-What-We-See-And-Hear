// A demo with the real voice pipeline: `npm run demo`. The frontend and backend run in Docker
// against the team's hosted Supabase project (settings in .env.hosted), and the pipeline runs on a
// rented RunPod GPU that reaches the backend through a Cloudflare tunnel.
//
// This script only checks what the demo needs on this machine, then hands over to
// voice-pipeline/dev/hosted_demo.py, which runs the demo and cleans up. Options after `--` go to it
// unchanged (`npm run demo -- --help` lists them).
//
// AI-assisted code (written with Codex and Claude Code), cited per the CSC398 AI policy.

import { spawn, spawnSync } from "node:child_process";
import path from "node:path";
import {
  PIPELINE_DIR,
  ROOT,
  checkCompose,
  checkDocker,
  checkNode,
  checkPortsFree,
  fail,
  has,
  loadRootEnv,
  port,
} from "./lib.mjs";

const args = process.argv.slice(2);
const help = args.includes("--help") || args.includes("-h");

checkNode();
if (!help) {
  loadRootEnv();
  const backendPort = port("BACKEND_PORT", "8000");
  checkDocker();
  checkCompose();
  await checkPortsFree({ frontend: "3000", BACKEND_PORT: backendPort },
    "If these are the demo's containers, run " +
      "`docker compose -p tiwwsah-hosted --env-file .env.hosted -f compose.yaml -f compose.hosted.yaml down`.");
  if (!has("cloudflared", ["--version"])) {
    fail("cloudflared is required on PATH (winget install Cloudflare.cloudflared or brew install cloudflared).");
  }
  process.env.BACKEND_PORT = backendPort;
}

const windows = process.platform === "win32";
const launcher = windows ? "py" : "python3";
const probe = spawnSync(launcher, [
  "-c", "import sys; sys.exit(1) if sys.version_info < (3, 9) else print(sys.executable)",
], { encoding: "utf8" });
if (probe.status !== 0 || !probe.stdout.trim()) {
  fail(`Python 3.9 or newer is required (check \`${launcher} --version\`).`);
}

// The Python process shares the console and owns shutdown, so Node waits for it.
const signals = ["SIGINT", "SIGTERM", "SIGHUP", ...(windows ? ["SIGBREAK"] : [])];
const ignore = () => {};
for (const signal of signals) process.on(signal, ignore);
try {
  const child = spawn(probe.stdout.trim(), [path.join(PIPELINE_DIR, "dev", "hosted_demo.py"), ...args], {
    cwd: ROOT,
    stdio: "inherit",
  });
  process.exitCode = await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code) => resolve(code ?? 1));
  });
} catch (error) {
  fail(`Could not start the demo: ${error.message}`);
} finally {
  for (const signal of signals) process.off(signal, ignore);
}
