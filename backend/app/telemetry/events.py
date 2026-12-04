"""Builders of anonymous telemetry events, in the attribute names of `app.telemetry.items`.

Only values that are already part of a request or response and carry no
identity are used: enums, counts, rounded numbers, language codes and
`track_id`s. No IP, header, user agent, URL, title, artist name, free text or
session id is read here. Every value is either an enum member, a number, or a
string already validated by the request model (a `track_id` pattern, a
language code).
"""

from collections.abc import Sequence
from typing import Any

from app.models.side_b import ProfileMatch, RecommendSideBResponse, ReplaceSideBResponse, SideBEntry
from app.recommender.models import Origin, SideBTelemetry
from app.telemetry.models import TapeShared, TelemetryEvent, TrackPlayed

# Most result tracks one event lists.
MAX_EVENT_TRACKS = 30

_ORIGIN_CODE = {Origin.LIVE.value: "l", Origin.CATALOG.value: "c"}


def languages_label(codes: Sequence[str]) -> str:
    """`any` for no restriction, else the codes joined by commas, in the order given."""
    return ",".join(codes) if codes else "any"


def _entry_code(track_id: str, origin: str, language: str | None) -> str:
    code = f"{track_id}:{_ORIGIN_CODE[origin]}"
    return f"{code}:{language}" if language else code


def _entry(entry: SideBEntry) -> str:
    return _entry_code(entry.track.track_id, entry.origin.value, entry.language)


def _catalog_flag(catalog: bool) -> int:
    """`cat`: 1 when the dataset was available, 0 for live-only Side B."""
    return 1 if catalog else 0


def _profile_match(match: ProfileMatch) -> dict[str, int]:
    by = match.estimated_by
    return {
        "ex": match.exact,
        "ar": by.artist,
        "ge": by.genre,
        "de": by.default,
        "ig": match.ignored,
    }


def side_b_generated(
    telemetry: SideBTelemetry,
    response: RecommendSideBResponse,
    max_side_sec: int,
    regenerate: bool,
) -> dict[str, Any]:
    """The event of one `POST /recommend-side-b`."""
    mix = response.language_mix
    event: dict[str, Any] = {
        "event": "side_b_generated",
        "i": telemetry.intent.value,
        "lg": telemetry.languages,
        "ms": max_side_sec,
        "rg": regenerate,
        "pm": _profile_match(response.profile_match),
        "sm": {"l": response.source_mix.live, "c": response.source_mix.catalog},
        "fb": response.fallback_reason.value,
        "lm": {"in": mix.in_pool, "un": mix.unknown, "out": mix.out_of_pool},
        "n": len(response.side_b_tracks),
        "tr": [_entry(e) for e in response.side_b_tracks[:MAX_EVENT_TRACKS]],
        "cat": _catalog_flag(telemetry.catalog),
    }
    if telemetry.genres:
        event["g"] = {genre: round(weight, 2) for genre, weight in telemetry.genres}
    if telemetry.profile is not None:
        profile = telemetry.profile
        event["f"] = {
            "e": round(profile["energy"], 2),
            "v": round(profile["valence"], 2),
            "t": round(profile["tempo"]),
        }
    if response.reason is not None:
        event["rs"] = response.reason.value
    return event


def track_replaced(
    intent: str,
    languages: Sequence[str],
    rejected_track_id: str,
    index: int,
    response: ReplaceSideBResponse,
    catalog: bool = True,
) -> dict[str, Any]:
    """The event of one `POST /recommend-side-b/replace`.

    `catalog` is whether the dataset was available (`cat` 1 or 0).
    """
    event: dict[str, Any] = {
        "event": "track_replaced",
        "i": intent,
        "lg": languages_label(languages),
        "rj": rejected_track_id,
        "ix": index,
        "pm": _profile_match(response.profile_match),
        "fb": response.fallback_reason.value,
        "cat": _catalog_flag(catalog),
    }
    if response.entry is not None:
        event["rp"] = _entry(response.entry)
    else:
        event["rs"] = response.reason.value if response.reason is not None else "no_replacement"
    return event


def client_event(body: TelemetryEvent) -> dict[str, Any]:
    """The event of one `POST /telemetry` body."""
    if isinstance(body, TrackPlayed):
        event: dict[str, Any] = {
            "event": "track_played",
            "ti": body.track_id,
            "sd": body.side,
            "pv": body.preview,
        }
        if body.origin is not None:
            event["o"] = _ORIGIN_CODE[body.origin]
        if body.intent is not None:
            event["i"] = body.intent
        if body.language is not None:
            event["la"] = body.language
        return event
    assert isinstance(body, TapeShared)
    return {
        "event": "tape_shared",
        "mt": body.method,
        "fm": body.format,
        "na": body.side_a_count,
        "nb": body.side_b_count,
        "lg": languages_label(body.languages),
    }
