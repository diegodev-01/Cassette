"""The Side B language pool: validation, tiers, fill order, fallback, sources, logging.

Tracks are built so that their detected language is known (`LANGUAGE_KINDS`), and
every scenario checks the outcome through the public response: `language_mix`,
`language_fallback`, and each entry's `language`.
"""

import logging
import random
import re
from collections import Counter
from dataclasses import replace as dc_replace

import httpx
import pytest
from discovery_helpers import FakeProvider, ScriptedRandom, dtrack
from fastapi.testclient import TestClient  # noqa: F401 - used by the `endpoint` fixture
from helpers import make_settings
from test_engine import drow
from test_live_pool import METAL_PROFILE, indexes, metal_provider, slipknot_side_a
from test_live_select import lp
from test_live_select import run as select_run
from test_recommend_side_b import CatalogAdapter, catalog_for, payload, playable
from test_side_b_live import catalog_transport, endpoint  # noqa: F401 - fixture

from app.dataset import FeatureIndex
from app.models.side_b import (
    LanguageMix,
    RecommendSideBRequest,
    RecommendSideBResponse,
    ReplaceSideBRequest,
)
from app.models.track import AudioFeatures, Source
from app.recommender import VectorIndex
from app.recommender.discovery import LiveDiscovery
from app.recommender.engine import recommend_side_b
from app.recommender.genres import GenreProfile
from app.recommender.language import (
    ANY_LANGUAGE,
    SUPPORTED_LANGUAGES,
    LanguagePool,
    LanguageTier,
    detect_language,
)
from app.recommender.language_sources import (
    LANGUAGE_REQUESTS_MAX,
    LANGUAGE_SOURCES,
    choose_language_sources,
    language_budget,
)
from app.recommender.live_cache import LiveCache
from app.recommender.live_pool import build_pool, choose_contrast_genre, choose_contrast_genres
from app.recommender.models import Intent
from app.recommender.replace import build_replacement
from app.recommender.resolve import build_side_b

SAME = "SAME_VIBE"
DEEP = "DEEP_CUT_DISCOVERY"
TWIST = "PLOT_TWIST"

SIDE_SEC = 1800
THRESHOLD = make_settings().side_b_live_min_fill * SIDE_SEC  # 1530 s: nine 200 s tracks fill 1800 s

# --- builders ---------------------------------------------------------------------------

WORDS = (
    "alfa bravo delta kilo lima mike oscar papa romeo sierra victor xray yankee zulu "
    "ambar cobre dardo ebano fresno gamma hielo isla jade koala lince marmol niebla "
    "opalo pluma quasar rubi sable tigre umbra vidrio wolfram xenon yodo zafiro"
).split()

# kind -> (title template, artist template). The detected language of each kind.
LANGUAGE_KINDS = {
    "es": ("Mañana {}", "Los {}"),
    "en": ("Love Me Like You Do {}", "Eng {}"),
    "ja": ("夜に駆ける {}", "Jp {}"),
    "fr": ("Je Ne Regrette {}", "Groupe {}"),
    "unk": ("Zzz {}", "Unk {}"),
}
EXPECTED = {"es": "es", "en": "en", "ja": "ja", "fr": "fr", "unk": None}


def names(kind: str, i: int) -> tuple[str, str]:
    title, artist = LANGUAGE_KINDS[kind]
    return title.format(WORDS[i]), artist.format(WORDS[i])


def live_tracks(
    kind: str, n: int, source: Source = Source.DEEZER, start: int = 0, rank_step: int = 1000
):
    """`n` playable discovered tracks of one language kind, each by its own artist."""
    out = []
    for i in range(start, start + n):
        title, artist = names(kind, i)
        out.append(dtrack(f"{kind}{i}", artist, title, rank=rank_step * (i + 1), source=source))
    return out


def rows_of(kind: str, n: int, start: int = 0, tags=("metal",)):
    out = []
    for i in range(start, start + n):
        title, artist = names(kind, i)
        out.append(
            drow(
                f"r{kind}{i}", artist=artist, title=title, tags=list(tags),
                energy=0.9, valence=0.3, tempo=130.0 + i,
            )
        )
    return out


SLIPKNOT = drow(
    "s1", artist="Slipknot", title="Psychosocial", tags=["metal"],
    energy=0.9, valence=0.3, tempo=140.0,
)


def provider(charts=None, trending=None, terms=None, **kwargs) -> FakeProvider:
    return FakeProvider(
        artists={"Slipknot": "117"},
        charts=charts or {},
        trending=trending or {},
        terms=terms or {},
        **kwargs,
    )


def side_a():
    return slipknot_side_a()


async def generate(
    intent=SAME,
    live=None,
    rows=None,
    languages=(),
    seed=1,
    exclude=(),
    settings=None,
    max_side_sec=SIDE_SEC,
):
    rows = rows if rows is not None else [SLIPKNOT]
    return await build_side_b(
        side_a(),
        Intent(intent),
        max_side_sec,
        vector_index=VectorIndex.from_rows(rows),
        feature_index=FeatureIndex.from_rows(rows),
        adapters=[CatalogAdapter(catalog_for(rows))],
        client=None,
        settings=settings or make_settings(),
        live=live,
        rng=random.Random(seed),
        exclude_track_ids=exclude,
        languages=languages,
    )


NO_LIVE = make_settings(side_b_live_enabled=False)


def current_side_b(n: int = 6):
    return [
        playable(
            Source.DEEZER, f"b{i}", f"B Artist {i}", f"B Song {i}", 200,
            AudioFeatures(energy=0.8, valence=0.3, tempo=130.0),
        )
        for i in range(n)
    ]


async def replace_one(live=None, rows=None, languages=(), seed=1, index=2, exclude=(), settings=None):
    rows = rows if rows is not None else [SLIPKNOT]
    return await build_replacement(
        side_a(),
        Intent.SAME_VIBE,
        SIDE_SEC,
        current_side_b(),
        index,
        vector_index=VectorIndex.from_rows(rows),
        feature_index=FeatureIndex.from_rows(rows),
        adapters=[CatalogAdapter(catalog_for(rows))],
        client=None,
        settings=settings or make_settings(),
        live=live,
        rng=random.Random(seed),
        exclude_track_ids=exclude,
        languages=languages,
    )


def langs(response) -> list[str | None]:
    return [e.language for e in response.side_b_tracks]


def seconds(response) -> int:
    return sum(e.track.duration_sec for e in response.side_b_tracks)


def mix(response) -> tuple[int, int, int]:
    m = response.language_mix
    return m.in_pool, m.unknown, m.out_of_pool


def ids(response) -> set[str]:
    return {e.track.track_id for e in response.side_b_tracks}


def test_the_builders_make_the_languages_they_claim():
    for kind, expected in EXPECTED.items():
        for i in range(len(WORDS)):
            title, artist = names(kind, i)
            assert detect_language(title, artist).language == expected, (kind, i)


# --- request validation -----------------------------------------------------------------------


def body_with(languages) -> dict:
    return {**payload(side_a()), "languages": languages}


def replace_body(**extra) -> dict:
    return {
        "side_a_tracks": [t.model_dump(mode="json") for t in side_a()],
        "intent": SAME,
        "max_side_sec": SIDE_SEC,
        "side_b_tracks": [t.model_dump(mode="json") for t in current_side_b()],
        "replace_index": 2,
        **extra,
    }


def test_languages_default_to_empty_and_accept_every_supported_code():
    assert RecommendSideBRequest.model_validate(payload(side_a())).languages == []
    assert RecommendSideBRequest.model_validate(body_with([])).languages == []
    every = list(SUPPORTED_LANGUAGES)
    assert len(every) == 12
    assert RecommendSideBRequest.model_validate(body_with(every)).languages == every
    assert ReplaceSideBRequest.model_validate(replace_body()).languages == []
    assert ReplaceSideBRequest.model_validate(replace_body(languages=every)).languages == every


@pytest.mark.parametrize(
    "languages",
    [
        ["xx"],
        ["EN"],
        ["english"],
        [""],
        ["es", "es"],
        ["en", "es", "en"],
        [*SUPPORTED_LANGUAGES, "en"],  # 13 items
        ["en"] * 13,
        "es",
        [None],
    ],
    ids=["unsupported", "uppercase", "name", "empty-code", "duplicate", "duplicate-later",
         "too-many", "13-same", "string", "null-item"],
)
def test_invalid_languages_are_rejected_by_both_endpoints(endpoint, languages):
    client = endpoint(catalog_transport([]), [SLIPKNOT])
    assert client.post("/recommend-side-b", json=body_with(languages)).status_code == 422
    assert (
        client.post("/recommend-side-b/replace", json=replace_body(languages=languages)).status_code
        == 422
    )


def test_valid_languages_are_accepted_by_both_endpoints(endpoint):
    client = endpoint(catalog_transport([]), [SLIPKNOT])
    for languages in ([], ["es"], ["en", "es"], list(SUPPORTED_LANGUAGES)):
        assert client.post("/recommend-side-b", json=body_with(languages)).status_code == 200
        assert (
            client.post(
                "/recommend-side-b/replace", json=replace_body(languages=languages)
            ).status_code
            == 200
        )


def test_language_mix_must_add_up_to_the_track_count():
    response = RecommendSideBResponse.model_validate(
        {
            "side_b_tracks": [],
            "profile_match": {
                "exact": 0, "estimated": 0, "ignored": 0,
                "estimated_by": {"artist": 0, "genre": 0, "default": 0},
            },
            "source_mix": {"live": 0, "catalog": 0},
            "fallback_reason": "none",
            "language_mix": {"in_pool": 0, "unknown": 0, "out_of_pool": 0},
        }
    )
    assert response.language_fallback is False
    with pytest.raises(ValueError):
        response.model_validate(
            {**response.model_dump(), "language_mix": {"in_pool": 1, "unknown": 0, "out_of_pool": 0}}
        )
    assert LanguageMix(in_pool=1, unknown=2, out_of_pool=3).out_of_pool == 3


# --- live path: tiers and fill order ----------------------------------------------------------


async def test_single_language_fills_from_in_then_unknown_and_never_from_out():
    live = provider(
        charts={"metal": [*live_tracks("es", 3), *live_tracks("en", 10), *live_tracks("unk", 10)]}
    )
    response = await generate(live=live, languages=["es"])
    assert response.reason is None
    assert langs(response).count("es") == 3  # every `in` track comes first
    assert "en" not in langs(response)  # `out` is not needed
    assert mix(response) == (3, len(response.side_b_tracks) - 3, 0)
    assert response.language_fallback is False
    assert seconds(response) >= THRESHOLD
    assert response.fallback_reason.value == "none"


async def test_in_tier_alone_fills_the_side_when_it_is_large_enough():
    live = provider(
        charts={"metal": [*live_tracks("es", 12), *live_tracks("unk", 10), *live_tracks("en", 5)]}
    )
    response = await generate(live=live, languages=["es"])
    assert set(langs(response)) == {"es"}
    assert mix(response) == (len(response.side_b_tracks), 0, 0)
    assert response.language_fallback is False


async def test_multi_language_pool_takes_every_selected_language_before_unknown():
    live = provider(
        charts={
            "metal": [
                *live_tracks("es", 2),
                *live_tracks("en", 2),
                *live_tracks("unk", 10),
                *live_tracks("ja", 5),
                *live_tracks("fr", 5),
            ]
        }
    )
    response = await generate(live=live, languages=["en", "es"])
    found = langs(response)
    assert found.count("es") == 2 and found.count("en") == 2
    assert "ja" not in found and "fr" not in found
    assert mix(response) == (4, len(found) - 4, 0)
    assert response.language_fallback is False


async def test_non_latin_pool_counts_unknown_as_out_of_pool():
    live = provider(
        charts={"metal": [*live_tracks("unk", 10), *live_tracks("en", 10)]},
        terms={"j-pop": live_tracks("ja", 3)},
    )
    response = await generate(live=live, languages=["ja"])
    found = langs(response)
    assert found.count("ja") == 3
    in_pool, unknown, out = mix(response)
    assert (in_pool, unknown) == (3, 0)  # unknown is `out` for a pool without Latin script
    assert out == len(found) - 3 > 0
    assert response.language_fallback is True
    assert response.language_mix.in_pool + response.language_mix.out_of_pool == len(found)


async def test_out_of_pool_is_used_only_below_the_minimum_fill_and_only_as_much_as_needed():
    live = provider(charts={"metal": [*live_tracks("es", 2), *live_tracks("en", 12)]})
    response = await generate(live=live, languages=["es"])
    total = seconds(response)
    found = langs(response)
    assert found.count("es") == 2
    assert response.language_fallback is True
    assert total >= THRESHOLD
    # Stops at the minimum: one 200 s track less would be below it.
    assert total - 200 < THRESHOLD
    assert mix(response) == (2, 0, len(found) - 2)


async def test_no_out_of_pool_when_the_minimum_is_met_by_in_and_unknown():
    # 2 es + 7 unknown reach 1800 s: the 12 English tracks are not touched.
    live = provider(charts={"metal": [*live_tracks("es", 2), *live_tracks("unk", 7), *live_tracks("en", 12)]})
    response = await generate(live=live, languages=["es"])
    assert "en" not in langs(response)
    assert response.language_fallback is False


async def test_any_language_reports_detection_and_never_falls_back():
    live = provider(
        charts={"metal": [*live_tracks("es", 3), *live_tracks("en", 3), *live_tracks("unk", 10)]}
    )
    for languages in ((), None, []):
        response = await generate(live=live, languages=languages or ())
        found = langs(response)
        detected = sum(1 for lang in found if lang is not None)
        assert mix(response) == (detected, len(found) - detected, 0)
        assert response.language_fallback is False
    assert not [call for call in live.calls if call[0] == "term"]  # no language source


async def test_every_entry_carries_its_detected_language():
    live = provider(
        charts={"metal": [*live_tracks("es", 2), *live_tracks("en", 2), *live_tracks("unk", 8)]}
    )
    response = await generate(live=live, languages=["en", "es"])
    for entry in response.side_b_tracks:
        track = entry.track
        assert entry.language == detect_language(track.title, track.artist, track.tags).language


async def test_language_mix_matches_each_entrys_tier():
    live = provider(charts={"metal": [*live_tracks("es", 2), *live_tracks("en", 12)]})
    for languages in (["es"], ["en"], ["ja"], ["es", "en"], []):
        response = await generate(live=live, languages=languages)
        pool = LanguagePool.of(languages)
        tiers = Counter(pool.tier(e.language) for e in response.side_b_tracks)
        assert mix(response) == (
            tiers[LanguageTier.IN], tiers[LanguageTier.UNKNOWN], tiers[LanguageTier.OUT]
        )
        assert sum(mix(response)) == len(response.side_b_tracks)
        assert response.language_fallback == (tiers[LanguageTier.OUT] > 0)


@pytest.mark.parametrize("intent", [SAME, DEEP, TWIST])
async def test_each_intent_respects_the_tiers(intent):
    # Plot Twist needs contrast: the reggae chart (valence 0.75) against metal (0.3).
    # Deep Cut keeps the lower half of a chart by rank: Spanish tracks rank lowest.
    mixed = [
        *live_tracks("es", 3, rank_step=1),
        *live_tracks("en", 4, rank_step=50_000),
        *live_tracks("unk", 30, rank_step=10_000),
    ]
    chart = {"metal": mixed, "reggae": mixed, "latin": mixed}
    response = await generate(intent, provider(charts=chart, trending={}), languages=["es"])
    assert response.side_b_tracks
    assert langs(response).count("es") == 3
    assert "en" not in langs(response)
    assert response.language_fallback is False


async def test_regenerate_with_excluded_ids_keeps_the_pool_and_never_repeats():
    live = provider(
        charts={"metal": [*live_tracks("es", 12), *live_tracks("unk", 10), *live_tracks("en", 6)]}
    )
    first = await generate(live=live, languages=["es"], seed=1)
    second = await generate(live=live, languages=["es"], seed=2, exclude=sorted(ids(first)))
    assert not ids(first) & ids(second)
    # The nine first picks used nine of the 12 Spanish tracks: the other three come back first.
    assert set(langs(first)) == {"es"}
    assert langs(second).count("es") == 3
    assert "en" not in langs(second)
    assert second.language_fallback is False


async def test_regenerate_falls_back_to_out_when_the_pool_is_used_up():
    live = provider(charts={"metal": [*live_tracks("es", 3), *live_tracks("en", 12)]})
    first = await generate(live=live, languages=["es"], seed=1)
    second = await generate(live=live, languages=["es"], seed=2, exclude=sorted(ids(first)))
    assert langs(second).count("es") == 0
    assert second.language_fallback is True
    assert not ids(first) & ids(second)


# --- dataset path ----------------------------------------------------------------------------


async def test_catalog_path_tiers_in_then_unknown_then_nothing_out():
    rows = [SLIPKNOT, *rows_of("es", 3), *rows_of("unk", 10), *rows_of("en", 10)]
    response = await generate(rows=rows, languages=["es"], settings=NO_LIVE)
    found = langs(response)
    assert {e.origin.value for e in response.side_b_tracks} == {"catalog"}
    assert found.count("es") == 3
    assert "en" not in found
    assert mix(response) == (3, len(found) - 3, 0)
    assert response.language_fallback is False


async def test_catalog_path_falls_back_to_out_below_the_minimum_fill():
    rows = [SLIPKNOT, *rows_of("es", 2), *rows_of("en", 12)]
    response = await generate(rows=rows, languages=["es"], settings=NO_LIVE)
    found = langs(response)
    assert found.count("es") == 2
    assert response.language_fallback is True
    assert seconds(response) >= THRESHOLD
    assert seconds(response) - 200 < THRESHOLD
    assert mix(response) == (2, 0, len(found) - 2)


async def test_catalog_path_with_a_multi_language_and_a_non_latin_pool():
    rows = [SLIPKNOT, *rows_of("es", 2), *rows_of("en", 2), *rows_of("unk", 10), *rows_of("ja", 4)]
    multi = await generate(rows=rows, languages=["en", "es"], settings=NO_LIVE)
    found = langs(multi)
    assert found.count("es") == 2 and found.count("en") == 2 and "ja" not in found
    assert multi.language_fallback is False

    japanese = await generate(rows=rows, languages=["ja"], settings=NO_LIVE)
    found = langs(japanese)
    assert found.count("ja") == 4
    assert japanese.language_mix.unknown == 0  # unknown counts as out here
    assert japanese.language_mix.out_of_pool == len(found) - 4
    assert japanese.language_fallback is True


async def test_catalog_path_any_language_is_unchanged():
    rows = [SLIPKNOT, *rows_of("es", 3), *rows_of("unk", 10), *rows_of("en", 10)]
    anywhere = await generate(rows=rows, languages=[], settings=NO_LIVE, seed=3)
    again = await generate(rows=rows, languages=(), settings=NO_LIVE, seed=3)
    assert anywhere.model_dump() == again.model_dump()
    assert anywhere.language_fallback is False
    assert anywhere.language_mix.out_of_pool == 0


async def test_catalog_entries_carry_the_language_of_their_row():
    rows = [SLIPKNOT, *rows_of("es", 3), *rows_of("en", 3), *rows_of("unk", 6)]
    response = await generate(rows=rows, languages=["en", "es"], settings=NO_LIVE)
    by_title = {names(k, i)[0]: EXPECTED[k] for k in EXPECTED for i in range(len(WORDS))}
    for entry in response.side_b_tracks:
        assert entry.language == by_title[entry.track.title]


# --- the engine and the live selection, unit level ---------------------------------------------


def engine_rows():
    return [SLIPKNOT, *rows_of("es", 3), *rows_of("unk", 4), *rows_of("en", 4), *rows_of("ja", 2)]


def engine_run(languages, intent=Intent.SAME_VIBE, limit=20, rows=None):
    rows = rows or engine_rows()
    return recommend_side_b(
        side_a(), intent, VectorIndex.from_rows(rows), FeatureIndex.from_rows(rows),
        limit, False, LanguagePool.of(languages),
    )


def entry_languages(candidates) -> list[str | None]:
    return [c.language for c in candidates]


@pytest.mark.parametrize("intent", [Intent.SAME_VIBE, Intent.DEEP_CUT_DISCOVERY])
def test_the_engine_orders_in_then_unknown_and_keeps_out_as_a_reserve(intent):
    result = engine_run(["es"], intent)
    entries = entry_languages(result.entries)
    assert entries[:3] == ["es", "es", "es"]
    assert set(entries[3:]) == {None}
    assert len(entries) == 7
    assert sorted(map(str, entry_languages(result.reserve))) == ["en"] * 4 + ["ja"] * 2


def test_the_engine_without_a_pool_has_no_reserve_and_the_same_picks():
    plain = engine_run([])
    assert plain.reserve == []
    rows = engine_rows()
    unrestricted = recommend_side_b(
        side_a(), Intent.SAME_VIBE, VectorIndex.from_rows(rows), FeatureIndex.from_rows(rows), 20, False
    )
    assert [c.row.dataset_id for c in plain.entries] == [
        c.row.dataset_id for c in unrestricted.entries
    ]
    assert len(plain.entries) == 13


def test_the_engine_unknown_is_out_for_a_non_latin_pool():
    result = engine_run(["ja"])
    assert entry_languages(result.entries) == ["ja", "ja"]
    assert set(entry_languages(result.reserve)) == {"es", "en", None}


def test_the_engine_artist_cap_carries_over_between_tiers():
    # One artist has an `in` and an `unknown` track: the cap of 1 (Deep Cut) holds across tiers.
    rows = [
        SLIPKNOT,
        drow("a1", artist="Same Artist", title="Mañana alfa", tags=["metal"], valence=0.3),
        drow("a2", artist="Same Artist", title="Zzz bravo", tags=["metal"], valence=0.3),
        drow("a3", artist="Other Artist", title="Zzz delta", tags=["metal"], valence=0.3),
    ]
    result = engine_run(["es"], Intent.DEEP_CUT_DISCOVERY, rows=rows)
    assert [c.row.dataset_id for c in result.entries] == ["a1", "a3"]


def test_the_engine_plot_twist_ranks_incompatible_genres_below_but_keeps_them():
    # English titles (so the language is `en` whatever the tags) in genres that are
    # far in valence from the metal profile.
    title = "Love Me Like You Do"
    rows = [
        SLIPKNOT,
        drow("x1", artist="Latin Uno", title=f"{title} alfa", tags=["latin"], energy=0.9, valence=0.9),
        drow("x2", artist="Jazz Duo", title=f"{title} bravo", tags=["jazz"], energy=0.9, valence=0.9),
        drow("x3", artist="Latin Dos", title=f"{title} delta", tags=["latin"], energy=0.9, valence=0.9),
    ]
    english = engine_run(["en"], Intent.PLOT_TWIST, rows=rows)
    ordered = [c.row.dataset_id for c in english.entries]
    assert ordered[0] == "x2"  # the jazz row outranks the latin ones
    assert sorted(ordered[1:]) == ["x1", "x3"]  # not excluded
    # English rows are `out` for a Spanish pool: the whole set is the reserve.
    spanish = engine_run(["es"], Intent.PLOT_TWIST, rows=rows)
    assert spanish.entries == []
    assert {c.row.dataset_id for c in spanish.reserve} == {"x1", "x2", "x3"}


def pick_with(native, language, genre="metal", artist=None):
    pick = lp(native, artist=artist, genre=genre)
    return dc_replace(pick, candidate=dc_replace(pick.candidate, language=language))


def test_select_live_orders_tiers_and_reserves_out():
    picks = [
        *(pick_with(f"o{i}", "en") for i in range(3)),
        *(pick_with(f"u{i}", None) for i in range(3)),
        *(pick_with(f"i{i}", "es") for i in range(3)),
    ]
    chosen = select_run(picks, limit=20, languages=LanguagePool.of(["es"]))
    tiers = [LanguagePool.of(["es"]).tier(p.candidate.language) for p in chosen]
    assert tiers == [LanguageTier.IN] * 3 + [LanguageTier.UNKNOWN] * 3 + [LanguageTier.OUT] * 3


def test_select_live_limit_applies_to_in_and_unknown_together_and_out_separately():
    picks = [
        *(pick_with(f"o{i}", "en") for i in range(6)),
        *(pick_with(f"u{i}", None) for i in range(6)),
        *(pick_with(f"i{i}", "es") for i in range(2)),
    ]
    chosen = select_run(picks, limit=5, languages=LanguagePool.of(["es"]))
    tiers = Counter(LanguagePool.of(["es"]).tier(p.candidate.language) for p in chosen)
    assert tiers == {LanguageTier.IN: 2, LanguageTier.UNKNOWN: 3, LanguageTier.OUT: 5}


def test_select_live_without_a_pool_is_unchanged():
    picks = [pick_with(f"p{i}", ["es", None, "en"][i % 3]) for i in range(9)]
    plain = select_run(picks, limit=9)
    explicit = select_run(picks, limit=9, languages=ANY_LANGUAGE)
    assert [p.track.track_id for p in plain] == [p.track.track_id for p in explicit]


def test_select_live_quotas_run_inside_each_tier():
    picks = [
        *(pick_with(f"m{i}", "es", genre="metal") for i in range(4)),
        *(pick_with(f"p{i}", "es", genre="pop") for i in range(4)),
        *(pick_with(f"n{i}", "en", genre="metal") for i in range(4)),
    ]
    profile = GenreProfile({"metal": 0.5, "pop": 0.5})
    chosen = select_run(picks, limit=4, genres=profile, languages=LanguagePool.of(["es"]))
    primary = [p for p in chosen if p.candidate.language == "es"]
    assert len(primary) == 4
    genres = Counter(next(iter(p.candidate.live.inferred_genres)) for p in primary)
    assert genres == {"metal": 2, "pop": 2}  # proportional quota inside the `in` tier


def test_select_live_artist_cap_carries_over_between_tiers():
    picks = [
        pick_with("i1", "es", artist="Shared"),
        pick_with("u1", None, artist="Shared"),
        pick_with("u2", None, artist="Other"),
    ]
    chosen = select_run(
        picks, intent=Intent.DEEP_CUT_DISCOVERY, limit=5, languages=LanguagePool.of(["es"])
    )
    assert sorted(p.track.track_id for p in chosen) == ["dz_i1", "dz_u2"]


def test_select_live_plot_twist_ranks_incompatible_genres_below_but_keeps_them():
    picks = [
        pick_with("l1", None, genre="latin"),
        pick_with("l2", None, genre="latin"),
        pick_with("r1", None, genre="reggae"),
    ]
    english = select_run(picks, intent=Intent.PLOT_TWIST, limit=5, languages=LanguagePool.of(["en"]))
    assert english[0].track.track_id == "dz_r1"
    assert {p.track.track_id for p in english} == {"dz_l1", "dz_l2", "dz_r1"}


# --- Plot Twist contrast genres ----------------------------------------------------------------


def test_contrast_genre_skips_language_bound_genres_without_a_matching_language():
    # Valence 0.28 is farthest from latin and reggae (0.75): a tie, so both can win.
    seen = {choose_contrast_genre(0.28, random.Random(seed)) for seed in range(40)}
    assert {"latin", "reggae"} <= seen
    english = {
        choose_contrast_genre(0.28, random.Random(seed), languages=LanguagePool.of(["en"]))
        for seed in range(40)
    }
    assert "latin" not in english and "reggae" in english
    spanish = {
        choose_contrast_genre(0.28, random.Random(seed), languages=LanguagePool.of(["es"]))
        for seed in range(40)
    }
    assert "latin" in spanish


def test_contrast_genre_ranks_incompatible_below_but_never_excludes():
    from app.dataset.deezer_genres import DEEZER_GENRES
    from app.recommender.discovery import AUDIUS_GENRES

    everything = set(DEEZER_GENRES.values()) | set(AUDIUS_GENRES)
    only_latin_left = sorted(everything - {"latin"})
    assert (
        choose_contrast_genre(
            0.28, random.Random(1), exclude=only_latin_left, languages=LanguagePool.of(["ja"])
        )
        == "latin"
    )
    chosen = choose_contrast_genres(0.28, random.Random(2), LanguagePool.of(["en"]))
    assert chosen and "latin" not in chosen


async def test_plot_twist_live_end_to_end_with_a_restricted_pool():
    # The Side A is metal: contrast genres have a high valence. The pool is Spanish.
    chart = [*live_tracks("es", 3), *live_tracks("en", 10), *live_tracks("unk", 10)]
    live = provider(charts={"reggae": chart, "latin": chart}, trending={})
    response = await generate(TWIST, live, languages=["es"], seed=3)
    assert response.side_b_tracks
    assert langs(response).count("es") == 3
    assert "en" not in langs(response)


# --- replace --------------------------------------------------------------------------------


@pytest.mark.parametrize("seed", range(6))
async def test_replace_prefers_in_then_unknown_then_out_on_the_live_path(seed):
    both = provider(
        charts={"metal": [*live_tracks("es", 2), *live_tracks("unk", 3), *live_tracks("en", 3)]}
    )
    assert (await replace_one(both, languages=["es"], seed=seed)).entry.language == "es"

    no_in = provider(charts={"metal": [*live_tracks("unk", 3), *live_tracks("en", 3)]})
    entry = (await replace_one(no_in, languages=["es"], seed=seed)).entry
    assert entry.language is None and entry.origin.value == "live"

    only_out = provider(charts={"metal": live_tracks("en", 3)})
    entry = (await replace_one(only_out, languages=["es"], seed=seed)).entry
    assert entry.language == "en"


@pytest.mark.parametrize("languages", [["es"], ["en", "es"], ["ja"], []])
async def test_replace_with_any_pool_returns_an_entry_with_its_language(languages):
    live = provider(
        charts={"metal": [*live_tracks("es", 2), *live_tracks("en", 2), *live_tracks("unk", 3)]},
        terms={"j-pop": live_tracks("ja", 2)},
    )
    response = await replace_one(live, languages=languages)
    assert response.entry is not None
    track = response.entry.track
    assert response.entry.language == detect_language(track.title, track.artist, track.tags).language
    if languages == ["en", "es"]:
        assert response.entry.language in {"en", "es"}
    if languages == ["ja"]:
        assert response.entry.language == "ja"  # the one `in` pick wins over `out` ones


@pytest.mark.parametrize("seed", range(4))
async def test_replace_catalog_path_prefers_the_pool(seed):
    rows = [SLIPKNOT, *rows_of("es", 2), *rows_of("unk", 3), *rows_of("en", 3)]
    response = await replace_one(None, rows, ["es"], seed, settings=NO_LIVE)
    assert response.entry.language == "es" and response.entry.origin.value == "catalog"

    unknown_only = [SLIPKNOT, *rows_of("unk", 3), *rows_of("en", 3)]
    response = await replace_one(None, unknown_only, ["es"], seed, settings=NO_LIVE)
    assert response.entry.language is None

    out_only = [SLIPKNOT, *rows_of("en", 3)]
    response = await replace_one(None, out_only, ["es"], seed, settings=NO_LIVE)
    assert response.entry.language == "en"


async def test_replace_respects_exclusions_with_a_pool():
    live = provider(charts={"metal": [*live_tracks("es", 2), *live_tracks("unk", 3)]})
    first = await replace_one(live, languages=["es"], seed=1)
    second = await replace_one(
        live, languages=["es"], seed=1, exclude=[first.entry.track.track_id]
    )
    assert second.entry.track.track_id != first.entry.track.track_id
    assert second.entry.language == "es"  # the other Spanish track
    third = await replace_one(
        live, languages=["es"], seed=1,
        exclude=[first.entry.track.track_id, second.entry.track.track_id],
    )
    assert third.entry.language is None  # no `in` left: an unknown one


# --- language sources ------------------------------------------------------------------------


def test_every_language_but_english_has_a_source_and_every_source_is_checkable():
    assert set(LANGUAGE_SOURCES) == set(SUPPORTED_LANGUAGES) - {"en"}
    from app.dataset.deezer_genres import DEEZER_GENRE_IDS, DEEZER_REGIONAL_CHARTS
    from app.dataset.heuristics import GENRE_PRIORS
    from app.recommender.discovery import AUDIUS_GENRES

    for sources in LANGUAGE_SOURCES.values():
        for source in sources:
            assert source.genre in GENRE_PRIORS
            if source.kind == "chart":
                assert source.key in DEEZER_GENRE_IDS or source.key in DEEZER_REGIONAL_CHARTS
            elif source.kind == "trending":
                assert source.key in AUDIUS_GENRES
            else:
                assert source.kind == "itunes" and source.key


def test_language_budget_is_a_third_of_what_is_left_up_to_three():
    assert LANGUAGE_REQUESTS_MAX == 3
    assert [language_budget(n) for n in (0, 2, 3, 7, 9, 17, 40)] == [0, 0, 1, 2, 3, 3, 3]


def test_choose_language_sources_gives_each_language_its_first_source_first():
    rng = ScriptedRandom()
    chosen = choose_language_sources(LanguagePool.of(["es", "ja", "ko"]), rng, 3)
    # One round: es, ja, ko in display order (ScriptedRandom keeps the order).
    assert [(s.kind, s.key) for s in chosen] == [
        ("chart", "latin"), ("itunes", "j-pop"), ("chart", "asian"),
    ]
    more = choose_language_sources(LanguagePool.of(["es", "ja", "ko"]), rng, 10)
    keys = [(s.kind, s.key) for s in more]
    assert len(keys) == len(set(keys))  # the shared Asian chart is asked once


def test_choose_language_sources_skips_what_the_intent_already_asks_and_english():
    rng = ScriptedRandom()
    skip = {("chart", "latin"), ("trending", "latin")}
    chosen = choose_language_sources(LanguagePool.of(["es"]), rng, 3, skip)
    assert [(s.kind, s.key) for s in chosen] == [
        ("itunes", "reggaeton"), ("chart", "reggaeton"), ("chart", "cumbia"),
    ]
    assert choose_language_sources(LanguagePool.of(["en"]), rng, 3) == []
    assert choose_language_sources(ANY_LANGUAGE, rng, 3) == []
    assert choose_language_sources(LanguagePool.of(["es"]), rng, 0) == []


async def pool_with(languages, intent=Intent.SAME_VIBE, live=None, rng=None, cap=None):
    if live is None:
        live = metal_provider(cap=cap) if cap is not None else metal_provider()
    vector_index, feature_index = indexes()
    pool = await build_pool(
        intent,
        slipknot_side_a(),
        live,
        rng or ScriptedRandom(),
        vector_index=vector_index,
        feature_index=feature_index,
        profile=METAL_PROFILE,
        genre_profile=GenreProfile({"metal": 1.0}),
        artist_sample=3,
        languages=LanguagePool.of(languages),
    )
    return pool, live


def language_calls(live: FakeProvider) -> list[tuple[str, str]]:
    ours = {("chart", "latin"), ("chart", "reggaeton"), ("chart", "cumbia"), ("chart", "brazilian"),
            ("chart", "asian"), ("term", "reggaeton"), ("term", "sertanejo"), ("term", "j-pop"),
            ("term", "k-pop"), ("term", "mandopop"), ("trending", "latin")}
    return [call for call in live.calls if call in ours]


async def test_language_sources_are_added_next_to_the_intent_sources():
    _, live = await pool_with(["es"])
    calls = live.calls
    # Intent sources stay: the metal chart and trending list, the artist lookups.
    assert ("chart", "metal") in calls and ("trending", "metal") in calls
    assert ("find", "Slipknot") in calls and ("related", "117") in calls
    # Language sources: within the budget of three, from the Spanish table.
    mine = language_calls(live)
    assert 1 <= len(mine) <= LANGUAGE_REQUESTS_MAX
    assert ("chart", "latin") in mine and ("term", "reggaeton") in mine


async def test_no_language_sources_without_a_restriction_or_for_english():
    for languages in ([], ["en"]):
        _, live = await pool_with(languages)
        assert language_calls(live) == []
        assert not [c for c in live.calls if c[0] == "term"]


async def test_language_sources_never_exceed_the_request_cap():
    for cap in (6, 8, 10, 12, 20):
        _, live = await pool_with(["es", "pt", "ja", "ko", "fr"], cap=cap)
        assert live.requests_made <= cap
        assert len(language_calls(live)) <= LANGUAGE_REQUESTS_MAX


async def test_language_sources_keep_the_intent_genre_sources_when_the_cap_is_tight():
    for cap in (8, 10):
        _, live = await pool_with(["es", "pt", "ja"], cap=cap)
        assert ("chart", "metal") in live.calls and ("trending", "metal") in live.calls
        assert live.requests_made <= cap


async def test_a_cached_language_source_costs_no_request():
    warm = {("chart", "latin"), ("term", "reggaeton"), ("trending", "latin")}
    _, cold = await pool_with(["es"])
    _, cached = await pool_with(["es"], live=metal_provider(warm=set(warm)))
    served = [call for call in cached.calls if call in warm]
    assert len(served) >= 2
    assert cached.cache_hits == len(served)
    assert cached.requests_made == cold.requests_made - len(served)


async def test_the_intent_chart_is_not_asked_twice_when_it_is_also_a_language_source():
    live = metal_provider(charts={"latin": live_tracks("es", 3), "metal": live_tracks("unk", 3)})
    vector_index, feature_index = indexes()
    pool = await build_pool(
        Intent.SAME_VIBE,
        slipknot_side_a(),
        live,
        ScriptedRandom(),
        vector_index=vector_index,
        feature_index=feature_index,
        profile=METAL_PROFILE,
        genre_profile=GenreProfile({"latin": 0.5, "metal": 0.5}),
        artist_sample=3,
        languages=LanguagePool.of(["es"]),
    )
    assert live.calls.count(("chart", "latin")) == 1
    assert pool.picks


async def test_language_picks_have_their_language_and_a_generic_note():
    live = metal_provider(
        charts={"metal": live_tracks("unk", 2), "latin": live_tracks("es", 3)},
        terms={"reggaeton": live_tracks("es", 2, start=3)},
    )
    pool, _ = await pool_with(["es"], live=live)
    spanish = [p for p in pool.picks if p.candidate.language == "es"]
    assert len(spanish) >= 3
    for pick in spanish:
        info = pick.candidate.live
        assert info.genre is None  # a note never names the language source's genre
        assert "latin" in info.inferred_genres  # but the mood estimate uses it
    from app.recommender.explain import explain_live

    note = explain_live(spanish[0].candidate.live, spanish[0].candidate.row)
    assert note.startswith("Same Vibe: like your Side A") and "latin" not in note


async def test_deep_cut_language_charts_keep_the_lower_half_by_rank():
    chart = [dtrack(f"c{i}", f"Los {WORDS[i]}", f"Mañana {WORDS[i]}", rank=1000 * (i + 1)) for i in range(10)]
    live = metal_provider(charts={"latin": chart})
    pool, _ = await pool_with(["es"], Intent.DEEP_CUT_DISCOVERY, live)
    chart_picks = [p for p in pool.picks if p.track.track_id.startswith("dz_c")]
    assert chart_picks
    assert max(p.rank for p in chart_picks) < 5500  # the median of 1000..10000


async def test_plot_twist_pool_adds_language_sources_too():
    live = FakeProvider(charts={"reggae": live_tracks("es", 3), "latin": live_tracks("es", 3)})
    vector_index, feature_index = indexes()
    pool = await build_pool(
        Intent.PLOT_TWIST,
        slipknot_side_a(),
        live,
        ScriptedRandom(),
        vector_index=vector_index,
        feature_index=feature_index,
        profile=METAL_PROFILE,
        genre_profile=GenreProfile({"metal": 1.0}),
        artist_sample=3,
        languages=LanguagePool.of(["es"]),
    )
    assert ("term", "reggaeton") in live.calls or ("chart", "latin") in live.calls
    assert all(p.candidate.language == "es" for p in pool.picks)


# --- LiveDiscovery lookups ------------------------------------------------------------------


def itunes_payload(n: int = 3):
    return {
        "resultCount": n,
        "results": [
            {
                "trackId": 900 + i,
                "trackName": f"Mañana {WORDS[i]}",
                "artistName": f"Los {WORDS[i]}",
                "trackTimeMillis": 200_000,
                "previewUrl": f"https://cdn.example.com/{i}.m4a",
                "primaryGenreName": "Urbano latino",
                "artworkUrl100": "https://cdn.example.com/a.jpg",
            }
            for i in range(n)
        ],
    }


def mock_client(handler):
    return httpx.AsyncClient(transport=httpx.MockTransport(handler))


async def test_genre_term_tracks_asks_itunes_by_genre_term_and_country():
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json=itunes_payload())

    discovery = LiveDiscovery(mock_client(handler), 1.75)
    found = await discovery.genre_term_tracks("chanson", 15, "FR")
    assert [d.track.track_id for d in found] == ["it_900", "it_901", "it_902"]
    assert all(d.rank is None for d in found)
    (request,) = seen
    params = dict(request.url.params)
    assert request.url.host == "itunes.apple.com" and request.url.path == "/search"
    assert params["term"] == "chanson" and params["attribute"] == "genreTerm"
    assert params["entity"] == "song" and params["country"] == "fr" and params["limit"] == "15"
    # The track keeps the genre iTunes gave it as a tag (a signal for the detector).
    assert found[0].track.tags == ["Urbano latino"]
    assert discovery.requests_made == 1


async def test_genre_term_tracks_without_country_and_invalid_input():
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json=itunes_payload(1))

    discovery = LiveDiscovery(mock_client(handler), 1.75)
    assert len(await discovery.genre_term_tracks("k-pop", 10)) == 1
    assert "country" not in dict(seen[0].url.params)
    for term, country in (("", None), ("  ", "fr"), ("k-pop", "france"), ("k-pop", "1a")):
        assert await discovery.genre_term_tracks(term, 10, country) == []
    assert len(seen) == 1  # the invalid ones made no request


async def test_genre_term_tracks_is_cached_and_failures_are_empty_and_not_cached():
    calls = {"n": 0}
    fail = {"on": True}

    def handler(request: httpx.Request) -> httpx.Response:
        calls["n"] += 1
        if fail["on"]:
            return httpx.Response(429)
        return httpx.Response(200, json=itunes_payload())

    cache = LiveCache(300, 16)
    first = LiveDiscovery(mock_client(handler), 1.75, cache=cache)
    assert await first.genre_term_tracks("reggaeton", 15) == []
    assert first.failures["rate_limited"] == 1
    fail["on"] = False
    second = LiveDiscovery(mock_client(handler), 1.75, cache=cache)
    assert len(await second.genre_term_tracks("Reggaeton", 15)) == 3
    third = LiveDiscovery(mock_client(handler), 1.75, cache=cache)
    assert len(await third.genre_term_tracks("reggaeton", 15)) == 3
    assert calls["n"] == 2  # the failure was retried once, then served from the cache
    assert third.requests_made == 0 and third.cache_hits == 1


async def test_regional_charts_use_the_deezer_genre_ids():
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json={"data": []})

    discovery = LiveDiscovery(mock_client(handler), 1.75)
    for key, genre_id in (("asian", 16), ("brazilian", 75), ("reggaeton", 122), ("cumbia", 71)):
        await discovery.genre_chart_tracks(key, 50)
        assert seen[-1].url.path == f"/chart/{genre_id}/tracks"
    assert await discovery.genre_chart_tracks("klingon", 50) == []
    assert len(seen) == 4


# --- the endpoints, logging ----------------------------------------------------------------------


def test_the_endpoint_filters_and_reports_the_mix(endpoint):
    rows = [SLIPKNOT, *rows_of("es", 3), *rows_of("unk", 10), *rows_of("en", 10)]
    seen: list[httpx.Request] = []
    client = endpoint(catalog_transport(seen), rows, NO_LIVE)
    response = client.post("/recommend-side-b", json=body_with(["es"]))
    assert response.status_code == 200
    body = response.json()
    found = [e["language"] for e in body["side_b_tracks"]]
    assert found.count("es") == 3 and "en" not in found
    mix_ = body["language_mix"]
    assert mix_["in_pool"] == 3 and mix_["out_of_pool"] == 0
    assert sum(mix_.values()) == len(found)
    assert body["language_fallback"] is False
    for entry in body["side_b_tracks"]:
        assert set(entry) == {"track", "explainability_note", "origin", "language"}


def test_the_replace_endpoint_returns_the_entry_language(endpoint):
    rows = [SLIPKNOT, *rows_of("es", 2), *rows_of("en", 3)]
    client = endpoint(catalog_transport([]), rows, NO_LIVE)
    response = client.post("/recommend-side-b/replace", json=replace_body(languages=["es"]))
    assert response.status_code == 200
    assert response.json()["entry"]["language"] == "es"
    assert set(response.json()["entry"]) == {"track", "explainability_note", "origin", "language"}


LANG_FIELDS = re.compile(r" languages=(any|[a-z,]+) lang_in=(\d+) lang_unknown=(\d+) lang_out=(\d+)$")


async def test_the_log_lines_carry_codes_and_counts_but_no_titles(caplog):
    caplog.set_level(logging.DEBUG)
    live = provider(charts={"metal": [*live_tracks("es", 2), *live_tracks("en", 12)]})
    response = await generate(live=live, languages=["es", "en"])
    replaced = await replace_one(live, languages=["es"])
    lines = [
        r.getMessage()
        for r in caplog.records
        if r.getMessage().startswith(("side b: intent=", "side b replace: intent="))
    ]
    assert len(lines) == 2
    first = LANG_FIELDS.search(lines[0])
    second = LANG_FIELDS.search(lines[1])
    assert first and second
    assert first.group(1) == "en,es"
    assert tuple(map(int, first.groups()[1:])) == mix(response)
    assert second.group(1) == "es"
    assert tuple(map(int, second.groups()[1:])) == (1, 0, 0)
    assert replaced.entry.language == "es"
    forbidden = [e.track.title for e in response.side_b_tracks] + ["Mañana", "Love Me", "Slipknot"]
    for fragment in forbidden:
        assert fragment not in caplog.text


async def test_the_log_line_for_any_language_counts_by_detection(caplog):
    caplog.set_level(logging.INFO)
    live = provider(charts={"metal": [*live_tracks("es", 3), *live_tracks("unk", 10)]})
    response = await generate(live=live)
    (line,) = [r.getMessage() for r in caplog.records if r.getMessage().startswith("side b: intent=")]
    fields = LANG_FIELDS.search(line)
    assert fields.group(1) == "any"
    assert tuple(map(int, fields.groups()[1:])) == mix(response)
    assert fields.group(4) == "0"
