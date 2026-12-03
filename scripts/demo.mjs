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
const MIN_UV_MINOR = 9; // uv 0.9 knows Python 3.14
const MANUAL_UV = "Install it yourself from https://docs.astral.sh/uv/getting-started/installation/ " +
  "and run `npm run demo` again.";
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

// The demo script runs on the Python 3.14 that uv provides (the backend's version, so a teammate
// who ran `npm run setup` reuses it), on every machine: system Pythons differ by platform, and on a
// new Mac `python3` opens an "install developer tools" dialog. The interpreter is then run
// directly: through `uv run`, Ctrl+Break would end Node while Python is still terminating the pod.
async function findPython() {
  let uv = findUv();
  if (!uv) {
    if (help) helpNeedsSetup();
    await installUv();
    uv = findUv();
    if (!uv) fail(`The uv installer finished, but ${uvHome()} has no uv. ${MANUAL_UV}`);
  }
  checkUvVersion(uv);
  // Only uv's own Pythons, outside any active virtualenv: looking at others would run a new Mac's
  // `python3` placeholder. No config files or Python settings from the environment, so a uv.toml
  // in a folder above the repo, or a preference that conflicts with these options, cannot get in
  // the way. `python find` gives an interpreter that stays put, unlike `uv run`'s.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !["UV_PYTHON_PREFERENCE", "UV_MANAGED_PYTHON", "UV_NO_MANAGED_PYTHON", "UV_PYTHON_DOWNLOADS"]
      .includes(key.toUpperCase())));
  const find = () => spawnSync(uv,
    ["python", "find", "--managed-python", "--system", "--no-project", "--no-config", "3.14"],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env });
  let found = find();
  if (found.status !== 0) {
    if (help) helpNeedsSetup();
    // Kept inside uv's own folder: no `python3.14` command on PATH, no Windows registry entry.
    const install = spawnSync(uv, ["python", "install", "--no-config", "--no-bin", "--no-registry", "3.14"],
      { stdio: "inherit", env });
    if (install.error || install.status !== 0) {
      fail("uv could not install Python 3.14 (see above). Check your internet connection and try again.");
    }
    found = find();
  }
  if (found.error || found.status !== 0 || !found.stdout.trim()) {
    fail(`uv installed Python 3.14 but cannot find it: ${(found.stderr ?? found.error?.message ?? "").trim()}`);
  }
  return [found.stdout.trim()];
}

// `--help` changes nothing on the machine, so with nothing set up it only says what to run.
function helpNeedsSetup() {
  console.log("Run `npm run demo` once to set up uv and its Python (it asks first); then " +
    "`npm run demo -- --help` lists the options.");
  process.exit(0);
}

// The folder installUv puts uv in: the installer's usual one.
function uvHome() {
  let home = "";
  try {
    home = os.homedir();
  } catch {}
  if (!home || !path.isAbsolute(home)) {
    fail(`Cannot tell where your home folder is (check ${windows ? "USERPROFILE" : "HOME"}). ${MANUAL_UV}`);
  }
  return path.join(home, ".local", "bin");
}

// uv on PATH, or where installUv puts it (a fresh install is not on this process's PATH yet).
function findUv() {
  if (has("uv", ["--version"])) return "uv";
  const uv = path.join(uvHome(), windows ? "uv.exe" : "uv");
  return existsSync(uv) && has(uv, ["--version"]) ? uv : null;
}

function checkUvVersion(uv) {
  const version = spawnSync(uv, ["--version"], { encoding: "utf8" }).stdout ?? "";
  const [major, minor] = (version.match(/(\d+)\.(\d+)/) ?? []).slice(1).map(Number);
  if (major === 0 && minor < MIN_UV_MINOR) {
    fail(`uv 0.${MIN_UV_MINOR} or newer is needed to install Python 3.14 (found ${version.trim()}). ` +
      "Update it with `uv self update`, or the way you installed it.");
  }
}

async function installUv() {
  // Pinned, so every teammate gets the same installer.
  const installer = `https://astral.sh/uv/${UV_VERSION}/install.${windows ? "ps1" : "sh"}`;
  if (!args.includes("--yes")) {
    if (!process.stdin.isTTY) fail(`The demo needs uv. ${MANUAL_UV}`);
    console.log(`\nThe demo needs uv, which provides its Python. It can install uv ${UV_VERSION} into ` +
      `${uvHome()}\n(and add it to your PATH) with the official installer, ${installer}.`);
    const prompt = createInterface({ input: process.stdin, output: process.stdout });
    const answer = (await prompt.question("Install uv? [y/N] ")).trim().toLowerCase();
    prompt.close();
    if (!["y", "yes"].includes(answer)) fail(`The demo needs uv. ${MANUAL_UV}`);
  }
  console.log(`Installing uv ${UV_VERSION}...`);
  // Tell the installer where to put uv, so this script knows where to find it (CARGO_HOME would
  // make the POSIX installer nest it in a bin folder). Started from PowerShell 7, Windows
  // PowerShell would inherit PowerShell 7's module path and fail to load its own modules, so it is
  // left to set its own.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !["PSMODULEPATH", "UV_UNMANAGED_INSTALL", "UV_INSTALL_DIR", "CARGO_HOME"].includes(key.toUpperCase())));
  env.UV_INSTALL_DIR = uvHome();
  const result = windows
    ? spawnSync("powershell", ["-NoProfile", "-ExecutionPolicy", "ByPass", "-Command",
        `try { $script = irm ${installer} } catch { Write-Host $_; exit 1 }; iex $script`], { stdio: "inherit", env })
    // curl, or wget where there is no curl. A failed download must not run an empty script and
    // look like success.
    : spawnSync("sh", ["-c", `if command -v curl >/dev/null; then script=$(curl -LsSf ${installer}); ` +
        `else script=$(wget -qO- ${installer}); fi && printf '%s\n' "$script" | sh`],
        { stdio: "inherit", env });
  if (result.error || result.status !== 0) fail(`The uv installer failed (see above). ${MANUAL_UV}`);
}