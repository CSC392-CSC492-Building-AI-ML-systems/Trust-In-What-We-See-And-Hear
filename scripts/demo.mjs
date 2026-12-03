// A demo with the real voice pipeline: `npm run demo`. The frontend and backend run in Docker
// against the team's hosted Supabase project (settings in .env.hosted), and the pipeline runs on a
// rented RunPod GPU that reaches the backend through a Cloudflare tunnel in Docker.
//
// This script only checks what the demo needs on this machine, then hands over to
// voice-pipeline/dev/hosted_demo.py, which runs the demo and cleans up. Options after `--` go to it
// unchanged (`npm run demo -- --help` lists them).
//
// AI-assisted code (written with Codex and Claude Code), cited per the CSC398 AI policy.

import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline/promises";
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

const UV_VERSION = "0.13.1";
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
  process.env.BACKEND_PORT = backendPort;
}

const windows = process.platform === "win32";
const python = await findPython();

// The Python process shares the console and owns shutdown, so Node waits for it.
const signals = ["SIGINT", "SIGTERM", "SIGHUP", ...(windows ? ["SIGBREAK"] : [])];
const ignore = () => {};
for (const signal of signals) process.on(signal, ignore);
try {
  const child = spawn(python[0], [...python.slice(1), path.join(PIPELINE_DIR, "dev", "hosted_demo.py"), ...args], {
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

// The demo script needs Python 3.9 or newer. Without one, uv finds or downloads a Python, which is
// then run directly: through `uv run`, Ctrl+Break would end Node while Python is still terminating
// the pod. Without uv either, offer to install it (`--yes` installs it without asking).
async function findPython() {
  const launcher = windows ? "py" : "python3";
  const probe = spawnSync(launcher, [
    "-c", "import sys; sys.exit(1) if sys.version_info < (3, 9) else print(sys.executable)",
  ], { encoding: "utf8", env: { ...process.env, PYTHONIOENCODING: "utf-8" } });
  if (probe.status === 0 && probe.stdout.trim()) return [probe.stdout.trim()];

  let uv = findUv();
  if (!uv) {
    await installUv(launcher);
    uv = findUv();
    if (!uv) fail("uv was installed but cannot be found. Open a new terminal and run `npm run demo` again.");
  }
  // The same Python as the backend (`npm run setup`), so a teammate who ran setup reuses it. No
  // config, so a uv.toml in a folder above the repo cannot forbid the download. `python find`
  // gives an interpreter that stays put, unlike `uv run`'s, which can be temporary.
  const find = () => spawnSync(uv, ["python", "find", "--no-project", "--no-config", "3.14"],
    { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  let found = find();
  if (found.status !== 0) {
    const install = spawnSync(uv, ["python", "install", "--no-config", "3.14"], { stdio: "inherit" });
    if (install.error || install.status !== 0) {
      fail("uv could not install Python 3.14 (see above). Check your internet connection and try again.");
    }
    found = find();
  }
  if (found.error || found.status !== 0 || !found.stdout.trim()) fail("uv installed Python 3.14 but cannot find it.");
  return [found.stdout.trim()];
}

// uv on PATH, or where its installer puts it (a fresh install is not on this process's PATH yet).
function findUv() {
  if (has("uv", ["--version"])) return "uv";
  const env = process.env;
  const dirs = [
    env.UV_UNMANAGED_INSTALL,
    env.UV_INSTALL_DIR,
    env.UV_INSTALL_DIR && path.join(env.UV_INSTALL_DIR, "bin"), // when it is CARGO_HOME
    env.XDG_BIN_HOME,
    env.XDG_DATA_HOME && path.join(env.XDG_DATA_HOME, "..", "bin"),
    path.join(os.homedir(), ".local", "bin"),
  ];
  for (const dir of dirs.filter(Boolean)) {
    const uv = path.join(dir, windows ? "uv.exe" : "uv");
    if (existsSync(uv) && has(uv, ["--version"])) return uv;
  }
  return null;
}

async function installUv(launcher) {
  // Pinned, so every teammate gets the same installer.
  const installer = `https://astral.sh/uv/${UV_VERSION}/install.${windows ? "ps1" : "sh"}`;
  const missing = `Python 3.9 or newer is required (check \`${launcher} --version\`), or uv ` +
    "(https://docs.astral.sh/uv/getting-started/installation/), which brings its own Python.";
  if (!args.includes("--yes")) {
    if (!process.stdin.isTTY) fail(missing);
    console.log(`\nPython 3.9 or newer was not found. The demo can install uv ${UV_VERSION}, which ` +
      `runs it with its own Python,\nfrom ${installer} into your user folder.`);
    const prompt = createInterface({ input: process.stdin, output: process.stdout });
    const answer = (await prompt.question("Install uv? [y/N] ")).trim().toLowerCase();
    prompt.close();
    if (!["y", "yes"].includes(answer)) fail(missing);
  }
  console.log(`Installing uv ${UV_VERSION}...`);
  // Started from PowerShell 7, Windows PowerShell would inherit PowerShell 7's module path and fail
  // to load its own modules, so it is left to set its own.
  const windowsEnv = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => key.toUpperCase() !== "PSMODULEPATH"));
  const result = windows
    ? spawnSync("powershell", ["-NoProfile", "-ExecutionPolicy", "ByPass", "-Command",
        `try { $script = irm ${installer} } catch { Write-Host $_; exit 1 }; iex $script`], { stdio: "inherit", env: windowsEnv })
    // A failed download must not run an empty script and look like success.
    : spawnSync("sh", ["-c", `script=$(curl -LsSf ${installer}) && printf '%s\n' "$script" | sh`],
        { stdio: "inherit" });
  if (result.error || result.status !== 0) fail(`The uv installer failed. ${missing}`);
}
