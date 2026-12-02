"""Compare backend scripts with the real pipeline's script scorer.

The scorer is imported from voice-pipeline/ so these limits are checked
against the exact scoring the pipeline uses; it needs only FastAPI. Where
backend/ is on its own (as in the API image), these tests are skipped instead
of stopping the whole suite.

AI-assisted code (written with Codex), cited per the CSC398 AI policy.
AI-assisted changes (written with Claude Code), cited per the CSC398 AI policy.
"""

import re
import sys
from collections import defaultdict
from math import ceil
from pathlib import Path
from random import Random

import pytest

from app.modules.voices.scripts import FRAMES, POOLS, SLOT, generate_script

PIPELINE_DIR = Path(__file__).resolve().parents[2] / "voice-pipeline"
if not PIPELINE_DIR.is_dir():
    pytest.skip("needs voice-pipeline/ next to backend/", allow_module_level=True)
sys.path.insert(0, str(PIPELINE_DIR))
from pipeline.voice_check import score, words  # noqa: E402

PAIR_SEED = 20261201
SAMPLE_SEED = 398
PAIR_COUNT = 10_000


class FixedFrames(Random):
    def sample(self, population, k):
        assert population is FRAMES and k == 3
        return [FRAMES[0], FRAMES[2], FRAMES[4]]


def test_frame_and_pool_sizes():
    assert len(FRAMES) == len(set(FRAMES)) == 40
    for pool in POOLS.values():
        assert len(pool) == len(set(pool)) >= 20
        assert all(re.fullmatch(r"[a-z]+", word) for word in pool)
    for frame in FRAMES:
        count = len(words(SLOT.sub("slot", frame)))
        assert 11 <= count <= 12
        assert 2 * len(SLOT.findall(frame)) >= count

    rng = Random(SAMPLE_SEED)
    replay = Random()
    for _ in range(100):
        replay.setstate(rng.getstate())
        frames = replay.sample(FRAMES, 3)
        template = words(" ".join(SLOT.sub("slot", frame) for frame in frames))
        script = generate_script(rng)
        spoken = words(script)
        assert 33 <= len(spoken) <= 36
        assert len(script) <= 1000
        slots = [word for marker, word in zip(template, spoken, strict=True) if marker == "slot"]
        assert all(spoken.count(word) == 1 for word in slots)
        assert 2 * len(slots) >= len(spoken)


def test_scripts_avoid_ambiguous_words():
    banned = set((
        "gray grey harbor harbour colorful colourful neighbors neighbours mangoes mangos "
        "deer dear beach beech sweet suite scarves jeans sewing writing passed great seen see "
        "toward blueberries blackberries today yesterday tomorrow sunny there meet here blue"
    ).split())
    vocabulary = {word for pool in POOLS.values() for word in pool}
    vocabulary.update(word for frame in FRAMES for word in words(SLOT.sub("", frame)))
    assert not (banned & vocabulary)


def test_cross_script_scores():
    rng = Random(PAIR_SEED)
    scores = sorted(score(generate_script(rng), generate_script(rng)) for _ in range(PAIR_COUNT))
    percentile = scores[ceil(PAIR_COUNT * 0.999) - 1]
    print(f"Cross-script maximum: {scores[-1]:.6f}; 99.9th percentile: {percentile:.6f}")
    assert scores[-1] < 0.7
    assert percentile < 0.5


def test_same_frames_with_disjoint_slot_words():
    frames = FixedFrames(0).sample(FRAMES, 3)

    def fill(offset):
        counts = defaultdict(int)
        slots = set()

        def choose(match):
            key = match[1]
            word = POOLS[key][offset + counts[key]]
            counts[key] += 1
            slots.add(word)
            return word

        return " ".join(SLOT.sub(choose, frame) for frame in frames), slots

    first, first_slots = fill(0)
    second, second_slots = fill(10)
    assert first_slots.isdisjoint(second_slots)
    assert score(first, second) <= 0.5


def test_overlapping_slot_pools():
    frame = FRAMES[7]
    first_slots = iter(("calm", "dogs", "quiet", "hikers", "shady", "park"))
    second_slots = iter(("quiet", "dogs", "calm", "hikers", "shady", "park"))
    assert {"calm", "quiet"} <= set(POOLS["feeling"]) & set(POOLS["animal_quality"])
    first = SLOT.sub(lambda match: next(first_slots), frame)
    second = SLOT.sub(lambda match: next(second_slots), frame)
    assert score(first, second) == pytest.approx(1 - 2 / len(words(first)))


def test_same_frame_random_draws():
    rng = FixedFrames(PAIR_SEED)
    scores = [score(generate_script(rng), generate_script(rng)) for _ in range(1000)]
    print(f"Same-frame scores: mean {sum(scores) / len(scores):.6f}; maximum {max(scores):.6f}")
    # Identical frames share their fixed words, so this is a separate test
    # from the cross-script distribution.
    assert min(scores) == pytest.approx(0.5)
    assert max(scores) < 0.7


def test_one_slot_change_is_expected_to_pass():
    rng = FixedFrames(PAIR_SEED)
    script = generate_script(rng)
    spoken = script.split()
    assert spoken[2] in POOLS["color"]
    spoken[2] = next(color for color in POOLS["color"] if color != spoken[2])
    similarity = score(script, " ".join(spoken))
    print(f"One slot changed: {similarity:.6f}")
    assert similarity == pytest.approx(1 - 1 / len(words(script)))
