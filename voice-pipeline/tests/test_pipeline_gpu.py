"""GPU lock and cancellation tests with real, blocked executor threads.

AI-assisted code (written with Codex), cited per the CSC398 AI policy.
"""

import asyncio
import gc
import sys
import threading
import wave
import weakref
from pathlib import Path
from types import SimpleNamespace

import pytest

sys.path.insert(0, str(Path(__file__).parents[1]))
from pipeline.models import Models, VoiceCheckBusy  # noqa: E402
from pipeline.parts import EngineInfo, Heard, Piece  # noqa: E402


class BlockedWorker:
    def __init__(self):
        self.loop = asyncio.get_running_loop()
        self.entered = asyncio.Event()
        self.release = threading.Event()

    def block(self):
        self.loop.call_soon_threadsafe(self.entered.set)
        assert self.release.wait(5), "worker was never released"

    async def wait(self):
        await asyncio.wait_for(self.entered.wait(), 2)


async def assert_still_running_after_cancels(task, models):
    for _ in range(3):
        task.cancel()
        await asyncio.sleep(0)
        assert not task.done()
        assert models.gpu.locked()


def test_cancelled_check_holds_the_slot_and_consumes_worker_failure(caplog, monkeypatch):
    sentinel = "SentinelWorkerException: a transcript in the STT error"
    loop_errors = []

    async def run():
        loop = asyncio.get_running_loop()
        loop.set_exception_handler(lambda loop, context: loop_errors.append(context["message"]))
        worker = BlockedWorker()
        recordings = []
        submit = loop.run_in_executor
        job_ref = None

        def track(*args):
            nonlocal job_ref
            job = submit(*args)
            job_ref = weakref.ref(job)
            return job

        monkeypatch.setattr(loop, "run_in_executor", track)

        def transcribe(wav):
            recordings.append(wav)
            worker.block()
            raise RuntimeError(sentinel)

        stt = SimpleNamespace(transcribe_wav=transcribe)
        models = Models(stt=stt, tts=None, llm=None, new_segmenter=None)
        task = asyncio.create_task(models.transcribe_recording(b"first", lock_seconds=0))
        try:
            await worker.wait()
            await assert_still_running_after_cancels(task, models)
            assert models.voice_check_running
            with pytest.raises(VoiceCheckBusy):
                await asyncio.wait_for(models.transcribe_recording(b"second"), 0.5)
            assert recordings == [b"first"]
        finally:
            worker.release.set()
        with pytest.raises(asyncio.CancelledError):
            await asyncio.wait_for(task, 2)
        assert not models.gpu.locked()
        assert not models.voice_check_running
        del task

        async def collect_job():
            # The executor may still hold the future after the task is done.
            assert job_ref is not None
            while job_ref() is not None:
                gc.collect()
                await asyncio.sleep(0.01)

        await asyncio.wait_for(collect_job(), 2)

    asyncio.run(run())
    assert not loop_errors
    assert sentinel not in caplog.text


def test_lock_timeout_covers_only_acquisition():
    async def run():
        worker = BlockedWorker()
        recordings = []

        def transcribe(wav):
            recordings.append(wav)
            worker.block()
            return Heard("recording", True)

        models = Models(stt=SimpleNamespace(transcribe_wav=transcribe),
                        tts=None, llm=None, new_segmenter=None)
        async with models.gpu:
            with pytest.raises(VoiceCheckBusy):
                await asyncio.wait_for(models.transcribe_recording(b"blocked", lock_seconds=0.01), 1)
            assert models.gpu.locked()
            assert not models.voice_check_running
            assert recordings == []

        task = asyncio.create_task(models.transcribe_recording(b"running", lock_seconds=0))
        try:
            await worker.wait()
            await asyncio.sleep(0.02)
            assert not task.done()
            assert models.gpu.locked() and models.voice_check_running
        finally:
            worker.release.set()
        assert await asyncio.wait_for(task, 2) == Heard("recording", True)
        assert recordings == [b"running"]
        assert not models.gpu.locked() and not models.voice_check_running

    asyncio.run(run())


def test_executor_submission_failure_releases_lock_and_slot(monkeypatch):
    def fail(*args):
        raise RuntimeError("executor unavailable")

    async def run():
        stt = SimpleNamespace(transcribe_wav=lambda wav: Heard("sample", True))
        models = Models(stt=stt, tts=None, llm=None, new_segmenter=None)
        with monkeypatch.context() as patch:
            patch.setattr(asyncio.get_running_loop(), "run_in_executor", fail)
            with pytest.raises(RuntimeError, match="executor unavailable"):
                await models.transcribe_recording(b"sample")
        assert not models.gpu.locked() and not models.voice_check_running
        assert await asyncio.wait_for(models.transcribe_recording(b"sample"), 2) == Heard("sample", True)

    asyncio.run(run())


@pytest.mark.parametrize("action", ["cancel_next", "cancel_close", "close"])
def test_speak_keeps_the_lock_until_the_thread_stops(action):
    async def run():
        worker = BlockedWorker()
        piece = Piece(b"\0\0", 24000)
        finished = threading.Event()

        def speak(*args):
            try:
                yield piece
                worker.block()
                yield piece
            finally:
                finished.set()

        models = Models(stt=None, tts=SimpleNamespace(speak=speak), llm=None, new_segmenter=None)
        pieces = models.speak("hello", "voice", True)
        try:
            assert await asyncio.wait_for(anext(pieces), 2) == piece
            await worker.wait()
            if action == "cancel_next":
                task = asyncio.create_task(anext(pieces))
            else:
                task = asyncio.create_task(pieces.aclose())
            await asyncio.sleep(0)
            if action != "close":
                await assert_still_running_after_cancels(task, models)
            assert models.gpu.locked() and not task.done()
            assert not finished.is_set()
        finally:
            worker.release.set()
        if action == "close":
            await asyncio.wait_for(task, 2)
        else:
            with pytest.raises(asyncio.CancelledError):
                await asyncio.wait_for(task, 2)
        assert finished.is_set() and not models.gpu.locked()
        with pytest.raises(StopAsyncIteration):
            await asyncio.wait_for(anext(pieces), 2)

    asyncio.run(run())


def test_cancelled_voice_load_keeps_the_wav_until_the_thread_stops(monkeypatch, tmp_path):
    from pipeline import session

    path = tmp_path / "voice.wav"
    with wave.open(str(path), "wb") as w:
        w.setparams((1, 2, 8000, 0, "NONE", "not compressed"))
        w.writeframes(bytes(16000))

    async def fetch_voice(source):
        return path, True

    monkeypatch.setattr(session, "fetch_voice", fetch_voice)

    async def run():
        worker = BlockedWorker()
        file_read = threading.Event()

        def prepare_voice(wav_path):
            worker.block()
            with wave.open(wav_path, "rb") as recording:
                assert recording.getnframes() == 8000
            file_read.set()

        tts = SimpleNamespace(prepare_voice=prepare_voice, info=EngineInfo("fake", 24000, 1))
        models = Models(stt=None, tts=tts, llm=None, new_segmenter=None)
        task = asyncio.create_task(session.load_voice("unused", models))
        try:
            await worker.wait()
            await assert_still_running_after_cancels(task, models)
            assert path.is_file()
        finally:
            worker.release.set()
        with pytest.raises(asyncio.CancelledError):
            await asyncio.wait_for(task, 2)
        assert file_read.is_set()
        assert not models.gpu.locked()
        assert not path.exists()

    asyncio.run(run())
