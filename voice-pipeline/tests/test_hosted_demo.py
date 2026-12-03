"""Hosted demo lifecycle tests with no network or rented GPU.

AI-assisted code (written with Codex and Claude Code), cited per the CSC398 AI policy.
"""

import errno
import importlib
import signal
from pathlib import Path
from types import SimpleNamespace

import pytest

BACKEND = "https://backend.example.test"
PULL = ("pull", "--quiet", "--policy", "missing", "tunnel")
TUNNEL_UP = ("up", "--no-deps", "--force-recreate", "--no-log-prefix", "--no-color", "tunnel")
STOP_SERVICES = ("stop", "frontend", "backend", "tunnel")
SETTINGS = """# Dummy hosted settings
SUPABASE_URL = 'https://supabase.example.test' # comment

SUPABASE_PUBLISHABLE_KEY="dummy-public"
SUPABASE_SECRET_KEY=dummy-private # comment
DIDIT_API_KEY=dummy-didit-key
DIDIT_WORKFLOW_ID=dummy-workflow
"""


@pytest.fixture
def hosted(monkeypatch):
    monkeypatch.syspath_prepend(str(Path(__file__).parents[1] / "dev"))
    return importlib.import_module("hosted_demo")


@pytest.mark.parametrize("url", ["http://localhost:8000", "http://127.9.0.1",
                                 "http://[::1]", "not-a-url"])
def test_env_requires_a_hosted_url(hosted, tmp_path, capsys, url):
    file = tmp_path / ".env.hosted"
    file.write_text(SETTINGS.replace("https://supabase.example.test", url))
    with pytest.raises(hosted.pod.PodError, match="must be a hosted Supabase") as error:
        hosted.validate_env(file)
    assert url not in str(error.value)
    assert capsys.readouterr().out == ""


def test_env_requires_the_file_and_all_three_values(hosted, tmp_path):
    file = tmp_path / ".env.hosted"
    with pytest.raises(hosted.pod.PodError, match="Create a root .env.hosted"):
        hosted.validate_env(file)
    file.write_text(SETTINGS.replace("dummy-private", '""'))
    with pytest.raises(hosted.pod.PodError, match="SUPABASE_SECRET_KEY"):
        hosted.validate_env(file)
    file.write_text(SETTINGS.replace("dummy-private", "'dummy-private"))
    with pytest.raises(hosted.pod.PodError, match="Close the quoted value for SUPABASE_SECRET_KEY"):
        hosted.validate_env(file)
    file.write_text(SETTINGS)
    hosted.validate_env(file)


def test_env_returns_the_runpod_key(hosted, tmp_path):
    file = tmp_path / ".env.hosted"
    file.write_text(SETTINGS)
    assert "RUNPOD_API_KEY" not in hosted.validate_env(file)
    file.write_text(SETTINGS + "RUNPOD_API_KEY='file-runpod-key' # comment\n")
    assert hosted.validate_env(file)["RUNPOD_API_KEY"] == "file-runpod-key"


def test_env_without_didit_warns_but_is_accepted(hosted, tmp_path, capsys):
    file = tmp_path / ".env.hosted"
    file.write_text(SETTINGS.replace("DIDIT_WORKFLOW_ID=dummy-workflow", "DIDIT_WORKFLOW_ID="))
    hosted.validate_env(file)
    output = capsys.readouterr().out
    assert output.startswith("Warning: DIDIT_WORKFLOW_ID not set in .env.hosted.")
    assert "only accounts that are already verified" in output
    file.write_text(SETTINGS)
    hosted.validate_env(file)
    assert capsys.readouterr().out == ""


@pytest.fixture
def session(hosted, tmp_path, monkeypatch):
    events = []
    (tmp_path / ".env.hosted").write_text(SETTINGS)
    key = tmp_path / "key"
    key.with_suffix(".pub").write_text("ssh-ed25519 AAAA test")
    monkeypatch.setenv("BACKEND_PORT", "8002")
    monkeypatch.setenv("SUPABASE_URL", "https://wrong.example.test")
    monkeypatch.setenv("SUPABASE_PUBLISHABLE_KEY", "wrong-public")
    monkeypatch.setenv("SUPABASE_SECRET_KEY", "wrong-private")
    monkeypatch.setenv("DIDIT_API_KEY", "wrong-didit-key")
    monkeypatch.setenv("IDENTITY_VERIFICATION_RETURN_URL", "https://wrong.example.test")
    monkeypatch.setenv("RUNPOD_API_KEY", "dummy-runpod-key")
    monkeypatch.setattr(hosted.pod, "load_key", lambda _: "dummy-key")
    monkeypatch.setattr(hosted.pod, "ssh_key", lambda: key)
    monkeypatch.setattr(hosted.pod, "candidates", lambda *_: [
        dict(id="gpu-1", name="A40", memory=48, price=0.61, cloud="SECURE", stock="LOW"),
    ])
    monkeypatch.setattr(hosted.pod, "ask_yes", lambda question: events.append(question) or True)
    monkeypatch.setattr(hosted.pod, "earlier_pod", lambda *_: None)

    class FakeAPI:
        pods = []
        deleted = False

        def our_pods(self):
            events.append("list pods")
            return self.pods

        def call(self, method, path, body=None, **kwargs):
            if (method, path) == ("POST", "/pods"):
                assert kwargs == {"retry": False}
                events.append("rent")
                self.body = body
                return 201, {"id": "rented"}
            assert (method, path) == ("DELETE", "/pods/rented")
            events.append("terminate")
            self.deleted = True
            return 204, None

        def pod(self, pod_id):
            assert self.deleted and pod_id == "rented"
            return None

    class FakeTunnel:
        process = None
        alive = True

        def __init__(self, name):
            assert name == "backend"

        def start(self, command, *, defer_interrupts, cwd, env, **options):
            assert command == [*hosted.COMPOSE, *TUNNEL_UP]
            assert defer_interrupts == demo.interrupts.defer
            assert cwd == tmp_path
            assert env == pull_env
            assert options == hosted.process_group()
            events.append(TUNNEL_UP)
            self.process = self
            return BACKEND

        def poll(self):
            return None if self.alive else 1

    class FakeRemote:
        def run(self, command, timeout=120):
            if command.startswith("cat /root/stage"):
                events.append("follow")
                return f"ready\n{hosted.pod.LOG_START}\n"
            assert command.startswith("cd /root/app")
            assert f"IDLE_MINUTES={demo.rental_args.idle_minutes}" in command
            events.append("launch")

    api = FakeAPI()
    remote = FakeRemote()
    monkeypatch.setattr(hosted.pod, "RunPod", lambda _: api)
    monkeypatch.setattr(hosted.pod, "prepare_pod", lambda *_: ({"id": "rented"}, remote))
    monkeypatch.setattr(hosted.tunnels, "Tunnel", FakeTunnel)
    monkeypatch.setattr(hosted.tunnels, "answers", lambda url: 200 if url == f"{BACKEND}/health" else 404)

    pull_env = {}

    class FakeCompose:
        def __init__(self, command, cwd, env, **_):
            assert command[:len(hosted.COMPOSE)] == hosted.COMPOSE
            assert cwd == tmp_path
            assert env["BACKEND_PORT"] == "8002"
            assert not set((*hosted.HOSTED_KEYS, *hosted.DIDIT_KEYS, "IDENTITY_VERIFICATION_RETURN_URL",
                            "RUNPOD_API_KEY")) & env.keys()
            self.args = tuple(command[len(hosted.COMPOSE):])
            events.append(self.args)
            if self.args[0] == "pull":
                assert env["PIPELINE_WS_URL"] == ""
                assert env["PIPELINE_BACKEND_SECRET"] == demo.secret
                pull_env.update(env)
            if self.args[0] == "up":
                ready = "--build" not in self.args
                assert env["PIPELINE_WS_URL"] == ("wss://rented-8001.proxy.runpod.net" if ready else "")
                # The backend checks voice recordings on the pod once it is ready.
                assert env["PIPELINE_HTTP_URL"] == ("https://rented-8001.proxy.runpod.net" if ready else "")
                assert env["PIPELINE_BACKEND_SECRET"] == demo.secret

        def poll(self):
            return 0

    monkeypatch.setattr(hosted, "subprocess", SimpleNamespace(
        Popen=FakeCompose, CREATE_NEW_PROCESS_GROUP=1, SubprocessError=RuntimeError))
    demo = hosted.Demo(tmp_path, hosted.parse_args([]))

    def stop_compose(process):
        if process is demo.tunnel.process:
            events.append("stop tunnel process")
            demo.tunnel.alive = False
        else:
            assert "--watch" in process.args
            events.append("stop watch")

    monkeypatch.setattr(hosted, "stop_compose", stop_compose)
    return SimpleNamespace(demo=demo, api=api, remote=remote, events=events, compose=FakeCompose)


@pytest.mark.parametrize("status", ["RUNNING", "EXITED"])
def test_refuses_to_touch_existing_team_pod(hosted, session, capsys, status):
    session.api.pods = [{"id": "teammate", "status": status}]
    assert session.demo.run() == 1
    assert session.events == ["list pods"]
    assert f"Run {hosted.POD_CMD} stop when the team is done" in capsys.readouterr().out


@pytest.mark.parametrize("line, expected", [("RUNPOD_API_KEY=file-runpod-key\n", "file-runpod-key"),
                                            ("RUNPOD_API_KEY=\n", "dummy-key")])
def test_uses_the_runpod_key_in_env_hosted_before_other_sources(hosted, session, monkeypatch, line, expected):
    env_file = session.demo.root / ".env.hosted"
    env_file.write_text(env_file.read_text() + line)
    keys = []
    monkeypatch.setattr(hosted.pod, "RunPod", lambda key: keys.append(key) or session.api)
    session.api.pods = [{"id": "teammate", "status": "RUNNING"}]
    assert session.demo.run() == 1
    assert keys == [expected]


def test_runs_and_cleans_up_the_recorded_pod(session, capsys):
    assert session.demo.run() == 0
    body = session.api.body
    assert body["name"] == session.demo.name
    assert body["name"].startswith("voice-pipeline-test-")
    assert body["env"]["PIPELINE_BACKEND_URL"] == BACKEND
    assert body["env"]["PIPELINE_BACKEND_SECRET"] == session.demo.secret
    assert body["env"]["IDLE_MINUTES"] == "30"
    assert session.events == [
        "list pods", ("up", "-d", "--build", "--force-recreate", "frontend", "backend"),
        PULL, TUNNEL_UP, "Start a pod?", "rent", "launch", "follow",
        ("up", "-d", "--no-deps", "backend"), ("up", "--watch", "frontend", "backend"),
        "terminate", "stop tunnel process", STOP_SERVICES,
    ]
    output = capsys.readouterr().out
    assert "Demo ready at http://localhost:3000" in output
    assert session.demo.secret not in output
    assert output.splitlines()[-1] == "Hosted demo cleanup finished."


def test_stops_the_tunnel_if_start_fails_before_an_address(session, hosted, monkeypatch, capsys):
    start = session.demo.tunnel.start

    def fail_after_launch(*args, **kwargs):
        start(*args, **kwargs)
        raise hosted.tunnels.TunnelError("No tunnel address")

    monkeypatch.setattr(session.demo.tunnel, "start", fail_after_launch)
    assert session.demo.run() == 1
    assert session.events[-3:] == [TUNNEL_UP, "stop tunnel process", STOP_SERVICES]
    assert "rent" not in session.events
    assert "Error: No tunnel address" in capsys.readouterr().out


def test_a_failed_pull_stops_the_app_and_opens_no_tunnel(session, monkeypatch, capsys):
    real_poll = session.compose.poll
    monkeypatch.setattr(session.compose, "poll",
                        lambda self: 1 if self.args == PULL else real_poll(self))
    assert session.demo.run() == 1
    assert session.events[-2:] == [PULL, ("stop", "frontend", "backend")]
    assert TUNNEL_UP not in session.events and "rent" not in session.events
    assert "Docker Compose pull exited with code 1" in capsys.readouterr().out


def test_passes_parsed_rental_options_to_create_pod(hosted, session, monkeypatch):
    session.demo.rental_args = hosted.parse_args([
        "--max-price", "1", "--gpu", "A40", "--community", "--engine", "chatterbox",
        "--llm", "example/model", "--idle-minutes", "60", "--yes",
    ])
    create_pod = hosted.pod.create_pod

    def check_options(api, args, *rest, **kwargs):
        assert vars(args) == dict(max_price=1.0, gpu="A40", community=True, engine="chatterbox",
                                  llm="example/model", idle_minutes=60, yes=True)
        return create_pod(api, args, *rest, **kwargs)

    monkeypatch.setattr(hosted.pod, "create_pod", check_options)
    assert session.demo.run() == 0
    assert "Start a pod?" not in session.events and "rent" in session.events
    assert session.api.body["env"]["IDLE_MINUTES"] == "60"


@pytest.mark.parametrize("terminal_gone", [False, True])
def test_recovers_the_pod_by_name_if_the_reply_is_lost(session, hosted, monkeypatch, terminal_gone):
    teammate = {"id": "teammate", "name": "voice-pipeline-test-sam", "status": "RUNNING"}
    own = {"id": "rented", "name": session.demo.name, "status": "STARTING"}
    listings = iter([[], [teammate], [teammate, own]])
    monkeypatch.setattr(session.api, "our_pods", lambda: next(listings))
    call = session.api.call

    def print_to_closed_terminal(*args, **kwargs):
        raise OSError(errno.EIO, "terminal closed")

    def lose_reply(method, *args, **kwargs):
        if method == "POST":
            if terminal_gone:
                monkeypatch.setattr(hosted.pod, "print", print_to_closed_terminal, raising=False)
            raise hosted.pod.PodError("Lost the connection.")
        return call(method, *args, **kwargs)

    monkeypatch.setattr(session.api, "call", lose_reply)
    sleeps = []
    monkeypatch.setattr(hosted, "time", SimpleNamespace(monotonic=lambda: 0, sleep=sleeps.append))
    assert session.demo.run() == 1
    assert session.demo.pod_id == "rented"
    assert sleeps == [5]
    assert session.events[-3:] == ["terminate", "stop tunnel process", STOP_SERVICES]


def test_lost_reply_waits_a_minute_for_a_pod_to_appear(session, hosted, monkeypatch):
    times = []

    def list_pods():
        times.append(clock.now)
        return []

    clock = SimpleNamespace(now=0)
    monkeypatch.setattr(hosted, "time", SimpleNamespace(
        monotonic=lambda: clock.now, sleep=lambda delay: setattr(clock, "now", clock.now + delay)))
    session.demo.api = session.api
    monkeypatch.setattr(session.api, "our_pods", list_pods)
    assert session.demo.recover_pod() is None
    assert times == list(range(0, 61, 5))


def test_cleanup_warns_when_no_pod_appears_after_a_lost_reply(session, monkeypatch, capsys):
    session.demo.create_pending = True
    session.demo.compose_started = True
    session.demo.tunnel.process = session.demo.tunnel
    monkeypatch.setattr(session.demo, "recover_pod", lambda: None)
    assert session.demo.cleanup() is False
    output = capsys.readouterr().out
    assert f"RunPod may still have created {session.demo.name}" in output
    assert "pod.py status in a minute" in output
    assert "pod.py stop" in output and "https://www.console.runpod.io/pods" in output
    assert session.events == ["stop tunnel process", STOP_SERVICES]


@pytest.mark.parametrize(("status", "tunnel_lost"), [(401, False), (402, False), (429, False), (402, True)])
def test_does_not_poll_after_a_clear_refusal(session, hosted, monkeypatch, capsys, status, tunnel_lost):
    def refuse(method, path, body, *, retry):
        assert (method, path, retry) == ("POST", "/pods", False)
        session.demo.tunnel.alive = not tunnel_lost
        if status == 401:
            raise hosted.pod.RunPodKeyError("RunPod refused the API key (401).")
        return status, {"detail": "Rental refused"}

    monkeypatch.setattr(session.api, "call", refuse)
    assert session.demo.run() == 1
    assert session.events.count("list pods") == 1
    assert "terminate" not in session.events
    assert (hosted.TUNNEL_LOST in capsys.readouterr().out) == tunnel_lost
    assert ("stop tunnel process" in session.events) == (not tunnel_lost)
    assert session.events[-1] == STOP_SERVICES


def test_defers_interrupt_during_rental_and_ignores_another_during_cleanup(session, monkeypatch):
    call = session.api.call

    def interrupt(*args, **kwargs):
        signal.raise_signal(signal.SIGINT)
        return call(*args, **kwargs)

    monkeypatch.setattr(session.api, "call", interrupt)
    handler = signal.getsignal(signal.SIGINT)
    assert session.demo.run() == 130
    assert signal.getsignal(signal.SIGINT) == handler
    assert session.demo.pod_id == "rented"
    assert "launch" not in session.events
    assert session.events[-3:] == ["terminate", "stop tunnel process", STOP_SERVICES]


@pytest.mark.parametrize("phase", ["follow", "watch"])
def test_lost_tunnel_stops_the_demo(session, hosted, monkeypatch, capsys, phase):
    if phase == "follow":
        run = session.remote.run

        def lose_during_follow(command, **kwargs):
            if command.startswith("cat /root/stage"):
                session.demo.tunnel.alive = False
                return "setup"
            return run(command, **kwargs)

        monkeypatch.setattr(session.remote, "run", lose_during_follow)
    else:
        def lose_during_watch(self):
            if "--watch" in self.args:
                session.demo.tunnel.alive = False
                return None
            return 0

        monkeypatch.setattr(session.compose, "poll", lose_during_watch)
    assert session.demo.run() == 1
    assert "The pod can no longer reach the backend. Start the demo again." in capsys.readouterr().out
    assert ("stop watch" in session.events) == (phase == "watch")
    assert session.events[-2:] == ["terminate", STOP_SERVICES]


def test_reports_unconfirmed_termination_and_finishes_cleanup(session, hosted, monkeypatch, capsys):
    monkeypatch.setattr(hosted.pod, "terminate", lambda *_: False)
    assert session.demo.run() == 1
    output = capsys.readouterr().out
    assert "Could not confirm termination of rented" in output
    assert "pod.py stop" in output and "https://www.console.runpod.io/pods" in output
    assert output.splitlines()[-1] == "Hosted demo cleanup finished with errors. See above."
    assert session.events[-2:] == ["stop tunnel process", STOP_SERVICES]


@pytest.mark.parametrize(("executable", "windows", "command"), [
    (r"C:\Python312\python.exe", True, r"C:\Python312\python.exe voice-pipeline/dev/pod.py"),
    (r"C:\Users\A B\uv\python.exe", True, r"& 'C:\Users\A B\uv\python.exe' voice-pipeline/dev/pod.py"),
    (r"C:\Users\O'Connor\$HOME&\python.exe", True,
     r"& 'C:\Users\O''Connor\$HOME&\python.exe' voice-pipeline/dev/pod.py"),
    ("/opt/my py/bin/python3", False, "'/opt/my py/bin/python3' voice-pipeline/dev/pod.py"),
])
def test_the_recovery_command_runs_the_same_python(hosted, executable, windows, command):
    assert hosted.pod_command(executable, windows) == command
