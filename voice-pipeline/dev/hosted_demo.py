#!/usr/bin/env python3
"""Run the Docker demo with hosted Supabase and a real voice pipeline.

AI-assisted code (written with Codex and Claude Code), cited per the CSC398 AI policy.
"""

from __future__ import annotations

import argparse
from contextlib import contextmanager
import os
from pathlib import Path
import re
import secrets
import shlex
import signal
import subprocess
import sys
import time
from urllib.parse import urlsplit

import pod
import tunnels

HOSTED_KEYS = ("SUPABASE_URL", "SUPABASE_PUBLISHABLE_KEY", "SUPABASE_SECRET_KEY")
# New users must verify their identity with Didit before they can use the app. Without these, only
# accounts that are already verified can, so the demo warns but still runs.
DIDIT_KEYS = ("DIDIT_API_KEY", "DIDIT_WORKFLOW_ID")
COMPOSE = ["docker", "compose", "--project-name", "tiwwsah-hosted", "--env-file", ".env.hosted",
           "-f", "compose.yaml", "-f", "compose.hosted.yaml"]
SERVICES = ("frontend", "backend")


def pod_command(executable: str = sys.executable, windows: bool = os.name == "nt") -> str:
    """How to run pod.py with this interpreter: `npm run demo` uses the one uv provides, and there
    may be no `py` or `python3`. On Windows it is for PowerShell, the usual shell: any unusual
    character means single quotes (nothing expands inside them; a quote is doubled) and `&`."""
    if not windows:
        return f"{shlex.quote(executable)} voice-pipeline/dev/pod.py"
    if re.fullmatch(r"[\w:\\./-]+", executable):
        return f"{executable} voice-pipeline/dev/pod.py"
    quoted = executable.replace("'", "''")
    return f"& '{quoted}' voice-pipeline/dev/pod.py"


POD_CMD = pod_command()
TUNNEL_LOST = "The backend tunnel closed. The pod can no longer reach the backend. Start the demo again."


def validate_env(file: Path) -> dict[str, str]:
    """Check .env.hosted and return the settings this script reads from it."""
    try:
        contents = file.read_text(encoding="utf-8-sig")
    except FileNotFoundError:
        raise pod.PodError("Create a root .env.hosted from .env.hosted.example with the team's "
                           "hosted Supabase and Didit settings.") from None
    except UnicodeError:
        raise pod.PodError(".env.hosted must be a UTF-8 file.") from None
    values = {}
    for line in contents.splitlines():
        key, equals, value = line.partition("=")
        if equals and key.strip() in (*HOSTED_KEYS, *DIDIT_KEYS, "RUNPOD_API_KEY"):
            value = value.strip()
            if value.startswith(("'", '"')):
                value, quote, _ = value[1:].partition(value[0])
                if not quote:
                    raise pod.PodError(f"Close the quoted value for {key.strip()} in .env.hosted.")
            else:
                value = re.split(r"\s+#", value, maxsplit=1)[0]
            values[key.strip()] = value.strip()
    missing = [key for key in HOSTED_KEYS if not values.get(key)]
    if missing:
        raise pod.PodError("Set these in .env.hosted: " + ", ".join(missing))
    missing_didit = [key for key in DIDIT_KEYS if not values.get(key)]
    if missing_didit:
        pod.say(f"Warning: {' and '.join(missing_didit)} not set in .env.hosted. New users cannot verify "
                "their identity, so only accounts that are already verified can use the demo.")
    try:
        url = urlsplit(values["SUPABASE_URL"])
        host = (url.hostname or "").rstrip(".")
        hosted = (url.scheme in ("http", "https") and host
                  and host not in ("localhost", "::1") and not host.startswith("127."))
    except ValueError:
        hosted = False
    if not hosted:
        raise pod.PodError("SUPABASE_URL in .env.hosted must be a hosted Supabase HTTP(S) URL.")
    return values


def stop_compose(process: subprocess.Popen) -> None:
    # Docker runs Compose as a CLI plugin. Stop both processes before cleanup.
    if os.name == "nt":
        subprocess.run(["taskkill", "/PID", str(process.pid), "/T", "/F"],
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        if process.poll() is None:
            process.kill()
    else:
        try:
            os.killpg(process.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
    process.wait()


def process_group() -> dict:
    if os.name == "nt":
        return {"creationflags": subprocess.CREATE_NEW_PROCESS_GROUP}
    return {"start_new_session": True}


class Interrupts:
    """Remember a shutdown request while a resource is being acquired or cleaned up."""

    def __init__(self):
        self.blocked = False
        self.requested = False

    def handle(self, *_):
        self.requested = True
        if not self.blocked:
            self.blocked = True  # any further signal must leave cleanup alone
            raise KeyboardInterrupt

    @contextmanager
    def defer(self):
        was_blocked = self.blocked
        self.blocked = True
        try:
            yield
        finally:
            self.blocked = was_blocked
            if self.requested and not was_blocked:
                self.handle()


class Demo:
    def __init__(self, root: Path, rental_args: argparse.Namespace):
        self.root = root
        self.rental_args = rental_args
        self.interrupts = Interrupts()
        self.backend_port = os.environ.get("BACKEND_PORT") or "8000"
        self.secret = secrets.token_urlsafe(32)
        self.ws_url = ""
        self.http_url = ""
        self.compose_started = False
        self.tunnel = tunnels.Tunnel("backend")
        self.api = None
        self.name = f"{pod.pod_name()}-{secrets.token_hex(6)}"
        self.pod_id = None
        self.rental_attempted = False
        self.create_pending = False

    def compose_env(self) -> dict[str, str]:
        # Shell Supabase and Didit settings would take precedence over --env-file.
        masked = (*HOSTED_KEYS, *DIDIT_KEYS, "IDENTITY_VERIFICATION_RETURN_URL", "RUNPOD_API_KEY")
        env = {key: value for key, value in os.environ.items() if key.upper() not in masked}
        env.update(BACKEND_PORT=self.backend_port, PIPELINE_WS_URL=self.ws_url, PIPELINE_HTTP_URL=self.http_url,
                   PIPELINE_BACKEND_SECRET=self.secret)
        return env

    def compose(self, *args: str, monitor_tunnel: bool = False) -> None:
        command = [*COMPOSE, *args]
        process = None
        try:
            with self.interrupts.defer():
                process = subprocess.Popen(command, cwd=self.root, env=self.compose_env(), **process_group())
            while True:
                if monitor_tunnel:
                    self.check_tunnel()
                status = process.poll()
                if status is not None:
                    if status:
                        raise pod.PodError(f"Docker Compose {args[0]} exited with code {status}.")
                    return
                time.sleep(0.25)
        finally:
            if process is not None and process.poll() is None:
                stop_compose(process)

    def check_tunnel(self) -> None:
        if self.tunnel.process.poll() is not None:
            raise tunnels.TunnelError(TUNNEL_LOST)

    def pause(self, seconds: float) -> None:
        deadline = time.monotonic() + seconds
        while True:
            self.check_tunnel()
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                return
            time.sleep(min(remaining, 1))

    def request_pod(self, body: dict) -> tuple[int, object]:
        self.check_tunnel()
        # A transport failure may still have created a pod. Never resend an ambiguous POST.
        with self.interrupts.defer():
            self.rental_attempted = True
            self.create_pending = True
            try:
                status, parsed = self.api.call("POST", "/pods", body, retry=False)
            except pod.RunPodKeyError:
                self.create_pending = False
                raise
            if status in (200, 201, 202) and isinstance(parsed, dict) and parsed.get("id"):
                self.pod_id = parsed["id"]
            elif 400 <= status < 500:
                self.create_pending = False
        return status, parsed

    def recover_pod(self) -> dict | None:
        pod.say(f"Checking whether RunPod created {self.name}...")
        deadline = time.monotonic() + 60
        while True:
            last_error = None
            try:
                for candidate in self.api.our_pods():
                    if candidate.get("name") == self.name:
                        return candidate
            except (pod.PodError, OSError, ValueError) as e:
                last_error = e
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                if last_error is not None:
                    raise last_error
                return None
            time.sleep(min(remaining, 5))

    def cleanup_pod(self) -> bool:
        try:
            if self.create_pending and not self.pod_id:
                recovered = self.recover_pod()
                if recovered is None:
                    pod.say(f"RunPod may still have created {self.name}. Check {POD_CMD} status in a minute "
                            f"and terminate it with {POD_CMD} stop or at https://www.console.runpod.io/pods.")
                    return False
                if recovered.get("status") == "TERMINATED":
                    return True
                self.pod_id = recovered["id"]
            if not self.pod_id or pod.terminate(self.api, self.pod_id):
                return True
        except Exception:
            pass
        pod.say(f"Could not confirm termination of {self.pod_id or self.name}. "
                f"Run {POD_CMD} stop or check https://www.console.runpod.io/pods.")
        return False

    def cleanup(self) -> bool:
        ok = self.cleanup_pod()
        services = SERVICES if self.compose_started else ()
        process = self.tunnel.process
        if process is not None:
            services += ("tunnel",)
            try:
                if process.poll() is None:
                    stop_compose(process)
            except OSError as e:
                pod.say(f"Could not close the backend tunnel: {e}")
                ok = False
        if services:
            try:
                self.compose("stop", *services)
            except (OSError, pod.PodError) as e:
                pod.say(f"Could not stop the hosted Docker services: {e}")
                ok = False
        return ok

    def start(self) -> None:
        settings = validate_env(self.root / ".env.hosted")
        # .env.hosted first; else pod.py's usual sources (environment, saved key file, a prompt).
        self.api = pod.RunPod(settings.get("RUNPOD_API_KEY") or pod.load_key(False))
        if any(p.get("status") != "TERMINATED" for p in self.api.our_pods()):
            raise pod.PodError(f"A team pod already exists. Run {POD_CMD} stop when the team is done.")
        key = pod.ssh_key()
        public_key = key.with_name(key.name + ".pub").read_text().strip()

        self.compose_started = True
        self.compose("up", "-d", "--build", "--force-recreate", *SERVICES)
        self.compose("pull", "--quiet", "--policy", "missing", "tunnel")
        pod.say("Opening a tunnel to the backend...")
        command = [*COMPOSE, "up", "--no-deps", "--force-recreate", "--no-log-prefix", "--no-color", "tunnel"]
        backend = self.tunnel.start(command, defer_interrupts=self.interrupts.defer,
                                    cwd=self.root, env=self.compose_env(), **process_group())
        status = tunnels.answers(f"{backend}/health")
        if status != 200:
            raise pod.PodError(f"The backend did not answer HTTP 200 through the tunnel (got {status or 'nothing'}).")

        calls_env = {"PIPELINE_BACKEND_URL": backend, "PIPELINE_BACKEND_SECRET": self.secret}
        created, env = pod.create_pod(self.api, self.rental_args, calls_env, public_key,
                                      name=self.name, request=self.request_pod)
        self.check_tunnel()
        if pod.earlier_pod(self.api, created["id"]):
            raise pod.PodError("A teammate started a pod at the same moment. Keeping theirs.")
        _, remote = pod.prepare_pod(self.api, created["id"], key)
        self.check_tunnel()
        pod.say("Starting the setup on the pod. It takes 5 to 25 minutes, depending on the machine.")
        remote.run(pod.launch_command(env))
        if pod.follow(remote, pause=self.pause) != "ready":
            raise pod.PodError("The setup failed; the reason is above.")

        self.ws_url = pod.proxy_ws_url(created["id"])
        self.http_url = pod.proxy_http_url(created["id"])
        self.compose("up", "-d", "--no-deps", "backend", monitor_tunnel=True)
        pod.say("Demo ready at http://localhost:3000")
        self.compose("up", "--watch", *SERVICES, monitor_tunnel=True)
        self.check_tunnel()

    def run(self) -> int:
        handlers = {}
        status = 0
        try:
            for name in ("SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"):
                if hasattr(signal, name):
                    signum = getattr(signal, name)
                    handlers[signum] = signal.signal(signum, self.interrupts.handle)
            self.start()
        except KeyboardInterrupt:
            pod.say("\nStopping the hosted demo.")
            status = 130
        except (pod.PodError, tunnels.TunnelError, OSError, ValueError, EOFError,
                subprocess.SubprocessError) as e:
            if self.rental_attempted and self.tunnel.process.poll() is not None:
                pod.say(f"Error: {TUNNEL_LOST}")
            else:
                pod.say(f"Error: {e}")
            status = 1
        finally:
            self.interrupts.blocked = True
            try:
                if self.cleanup():
                    pod.say("Hosted demo cleanup finished.")
                else:
                    pod.say("Hosted demo cleanup finished with errors. See above.")
                    status = 1
            finally:
                for signum, handler in handlers.items():
                    signal.signal(signum, handler)
        return status or (130 if self.interrupts.requested else 0)


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    pod.add_rental_options(parser)
    parser.add_argument("--yes", action="store_true", help="do not ask before renting the pod (or installing uv, when needed)")
    return parser.parse_args(argv)


if __name__ == "__main__":
    sys.exit(Demo(pod.REPO, parse_args()).run())
