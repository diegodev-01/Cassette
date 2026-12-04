"""With a dataset, Side B behaves exactly as it did before live-only mode existed.

`fixtures/side_b_hybrid_golden.json` holds the output of the code at the parent
of the live-only commit (`9d5cc02`) for fixed scenarios: seeded RNG, fake
providers, a fixture dataset and no network. This test runs the same scenarios
and requires the same output, entry by entry, note by note.

To regenerate the file (only when hybrid behaviour changes on purpose):

    python tests/test_hybrid_equivalence.py > tests/fixtures/side_b_hybrid_golden.json
"""

import asyncio
import json
import random
import sys
from pathlib import Path
from typing import Any

import pytest
from discovery_helpers import FakeProvider
from helpers import make_settings
from test_recommend_side_b import CatalogAdapter, catalog_for
from test_replace_side_b import b_track
from test_side_b_live import chart, dataset, rich_provider, side_a

from app.dataset import FeatureIndex
from app.recommender import VectorIndex
from app.recommender.models import Intent
from app.recommender.replace import build_replacement
from app.recommender.resolve import build_side_b

GOLDEN = Path(__file__).parent / "fixtures" / "side_b_hybrid_golden.json"
INTENTS = ["SAME_VIBE", "DEEP_CUT_DISCOVERY", "PLOT_TWIST"]


def _providers() -> dict[str, Any]:
    """Provider factories by name: each call builds a fresh, untouched provider."""
    return {
        "live": rich_provider,
        "partial": lambda: FakeProvider(charts={"metal": chart("m", 5)}),
        "empty": lambda: FakeProvider(),
        "none": lambda: None,
    }


async def _side_b(intent: str, provider, languages=()) -> dict:
    rows = dataset()
    response = await build_side_b(
        side_a(),
        Intent(intent),
        1800,
        vector_index=VectorIndex.from_rows(rows),
        feature_index=FeatureIndex.from_rows(rows),
        adapters=[CatalogAdapter(catalog_for(rows))],
        client=None,
        settings=make_settings(),
        live=provider,
        rng=random.Random(7),
        languages=languages,
    )
    return response.model_dump(mode="json")


async def _replace(intent: str, provider, current) -> dict:
    rows = dataset()
    response = await build_replacement(
        side_a(),
        Intent(intent),
        1800,
        current,
        2,
        vector_index=VectorIndex.from_rows(rows),
        feature_index=FeatureIndex.from_rows(rows),
        adapters=[CatalogAdapter(catalog_for(rows))],
        client=None,
        settings=make_settings(),
        live=provider,
        rng=random.Random(7),
    )
    return response.model_dump(mode="json")


async def snapshot() -> dict[str, dict]:
    """Every scenario's response, keyed by name."""
    out: dict[str, dict] = {}
    for intent in INTENTS:
        for name, make in _providers().items():
            out[f"side_b/{intent}/{name}"] = await _side_b(intent, make())
        out[f"side_b/{intent}/languages"] = await _side_b(intent, rich_provider(), ["es", "en"])
        for name in ("live", "none"):
            out[f"replace/{intent}/{name}"] = await _replace(
                intent, _providers()[name](), [b_track(i) for i in range(6)]
            )
    # A replacement that cannot fit: the other tracks leave 5 s.
    tight = [b_track(0), *[b_track(i, duration=359) for i in range(1, 6)]]
    out["replace/SAME_VIBE/no_replacement"] = await _replace("SAME_VIBE", rich_provider(), tight)
    return out


def _normalized(data: dict) -> dict:
    """JSON round trip, so tuples and floats compare as they do in the file."""
    return json.loads(json.dumps(data, sort_keys=True))


async def test_the_scenarios_are_deterministic():
    assert _normalized(await snapshot()) == _normalized(await snapshot())


async def test_hybrid_output_is_identical_to_the_pre_change_output():
    expected = json.loads(GOLDEN.read_text(encoding="utf-8"))
    actual = _normalized(await snapshot())
    assert actual.keys() == expected.keys()
    for name in expected:
        assert actual[name] == expected[name], name


def test_the_golden_file_exercises_live_catalog_and_mixed_sides():
    expected = json.loads(GOLDEN.read_text(encoding="utf-8"))
    origins = {
        name: {e["origin"] for e in data.get("side_b_tracks", [])}
        for name, data in expected.items()
        if name.startswith("side_b/")
    }
    assert {"live"} in origins.values()
    assert {"catalog"} in origins.values()
    assert {"live", "catalog"} in origins.values()
    assert any(name.startswith("replace/") and data["entry"] for name, data in expected.items())
    assert expected["replace/SAME_VIBE/no_replacement"]["reason"] == "no_replacement"


@pytest.mark.parametrize("intent", INTENTS)
async def test_a_dataset_means_catalog_tracks_still_fill_a_side_without_live(intent):
    data = await _side_b(intent, None)
    origins = {e["origin"] for e in data["side_b_tracks"]}
    assert origins <= {"catalog"}
    assert data["fallback_reason"] == "live_disabled"


if __name__ == "__main__":  # pragma: no cover - golden file generator
    sys.stdout.write(json.dumps(_normalized(asyncio.run(snapshot())), indent=1, sort_keys=True))
    sys.stdout.write("\n")
