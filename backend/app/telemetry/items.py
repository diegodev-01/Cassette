"""DynamoDB items for anonymous telemetry: attribute names, size guard, encoding.

An event is a flat dict of compact attribute names (built by
`app.telemetry.events`). The store adds the key and the envelope and checks
the size before writing.

Item layout
-----------
Table keys: `pk` (S, hash) = `DATE#YYYY-MM-DD` (UTC day), `sk` (S, range) =
`<ISO 8601 UTC with ms>Z#<uuid4>`, for example `2026-12-04T14:38:19.123Z#...`.
The uuid is random per event and links nothing.

Envelope (set by the store, never by the event):

=============  ==========================================================
`event`        event type: `side_b_generated`, `track_replaced`,
               `track_played`, `tape_shared`
`v`            schema version (`SCHEMA_VERSION`)
`ts`           event time, epoch seconds UTC
`expires_at`   TTL attribute, epoch seconds: `ts` plus the retention days
=============  ==========================================================

Event attributes. Names are short because DynamoDB counts them in the 1 KB
item, which is one write unit:

=====  =========================================================  ============
Name   Meaning                                                    Events
=====  =========================================================  ============
`i`    intent (`SAME_VIBE`, `DEEP_CUT_DISCOVERY`, `PLOT_TWIST`)    all but shared
`lg`   language pool: `any` or codes joined by commas (`en,es`)   all but played
`ms`   `max_side_sec`                                             side_b_generated
`rg`   regenerate: `exclude_track_ids` was not empty              side_b_generated
`g`    Side A canonical genres, top 3: {genre: weight, 2 dec.}    side_b_generated
`f`    Side A profile: {e: energy, v: valence, t: tempo}          side_b_generated
`pm`   profile_match counts: {ex, ar, ge, de, ig} (exact, and     side_b_generated,
       estimated by artist, genre, default, and ignored)          track_replaced
`sm`   source_mix: {l: live, c: catalog}                          side_b_generated
`fb`   fallback_reason                                            side_b_generated,
                                                                  track_replaced
`lm`   language_mix: {in, un: unknown, out}                       side_b_generated
`tr`   result tracks, at most 30: `<track_id>:<o>[:<lang>]`        side_b_generated
       with `o` = `l` live or `c` catalog
`n`    number of result tracks (before any trimming of `tr`)      side_b_generated
`rs`   reason: why the result is empty, or `no_replacement`       side_b_generated,
                                                                  track_replaced
`cat`  catalog (dataset) available: `1`, or `0` for live-only      side_b_generated,
                                                                  track_replaced
`rj`   track_id of the rejected track                             track_replaced
`rp`   replacement, same format as one `tr` entry                 track_replaced
`ix`   `replace_index`                                            track_replaced
`ti`   track_id                                                   track_played
`sd`   side, `A` or `B`                                           track_played
`o`    origin, `l` or `c`                                         track_played
`la`   detected language of the track                             track_played
`pv`   true when only the preview was played                      track_played
`mt`   share method (fixed list)                                  tape_shared
`fm`   tape format (`C-60`, `C-90`)                               tape_shared
`na`   number of Side A tracks                                    tape_shared
`nb`   number of Side B tracks                                    tape_shared
=====  =========================================================  ============

Anything else is dropped (see `ATTRIBUTES`): there is no way to store an IP,
header, user agent, URL, title, artist name, free text or session id.

Size guard
----------
`item_size` counts bytes the way DynamoDB does (names plus values, UTF-8
strings, a number as its digits plus 1, 1 byte per boolean or null, 3 bytes
plus 1 per element for lists and maps). It is an upper bound. An item of
`MAX_ITEM_BYTES` (1000) or more is trimmed, in this order, until it is under:

1. `tr` cut to its first 20 entries, then 10, then 5 (`n` keeps the count)
2. `tr` dropped
3. `f` (profile features)
4. `g` (genres)
5. `pm` (profile counts)
6. `lm` (language mix)
7. `sm` (source mix)
8. `lg` (languages)

The key, the envelope and every other attribute are never dropped. If the item
is still too large, nothing is written (`fit_item` returns None).
"""

import math
import uuid
from collections.abc import Mapping
from datetime import UTC, datetime
from typing import Any

SCHEMA_VERSION = 1

# One write unit covers an item up to 1 KB (1024 bytes). The limit leaves room
# for the estimate being approximate.
MAX_ITEM_BYTES = 1000

EVENT_TYPES = frozenset({"side_b_generated", "track_replaced", "track_played", "tape_shared"})

# Attribute names an event may carry. The store drops any other.
ATTRIBUTES = frozenset(
    {
        "event",
        "i", "lg", "ms", "rg", "g", "f", "pm", "sm", "fb", "lm", "tr", "n", "rs", "cat",
        "rj", "rp", "ix",
        "ti", "sd", "o", "la", "pv",
        "mt", "fm", "na", "nb",
    }
)  # fmt: skip

# Names the store sets itself. An event cannot override them.
ENVELOPE = frozenset({"pk", "sk", "v", "ts", "expires_at"})

# (attribute, keep first N entries or None to drop it), tried in this order.
TRIM_STEPS: tuple[tuple[str, int | None], ...] = (
    ("tr", 20),
    ("tr", 10),
    ("tr", 5),
    ("tr", None),
    ("f", None),
    ("g", None),
    ("pm", None),
    ("lm", None),
    ("sm", None),
    ("lg", None),
)

Item = dict[str, Any]


def format_time(moment: datetime) -> str:
    """ISO 8601 UTC with milliseconds: `2026-12-04T14:38:19.123Z`."""
    moment = moment.astimezone(UTC)
    return moment.strftime("%Y-%m-%dT%H:%M:%S.") + f"{moment.microsecond // 1000:03d}Z"


def build_item(
    event: Mapping[str, Any], now: datetime, ttl_days: int, event_id: uuid.UUID | None = None
) -> tuple[Item, int]:
    """The item of `event`, and how many attributes were dropped as not allowed.

    Raises ValueError when `event` has no known `event` type.
    """
    if event.get("event") not in EVENT_TYPES:
        raise ValueError("unknown event type")
    now = now.astimezone(UTC)
    kept = {name: value for name, value in event.items() if name in ATTRIBUTES}
    stamp = int(now.timestamp())
    item: Item = {
        "pk": f"DATE#{now:%Y-%m-%d}",
        "sk": f"{format_time(now)}#{event_id or uuid.uuid4()}",
        **kept,
        "v": SCHEMA_VERSION,
        "ts": stamp,
        "expires_at": stamp + ttl_days * 86400,
    }
    return item, len(event) - len(kept)


def _number_text(value: int | float) -> str:
    if isinstance(value, float):
        if not math.isfinite(value):
            raise ValueError("non-finite number")
        return repr(value)
    return str(value)


def _value_size(value: Any) -> int:
    if value is None or isinstance(value, bool):
        return 1
    if isinstance(value, str):
        return len(value.encode())
    if isinstance(value, (int, float)):
        return len(_number_text(value)) + 1
    if isinstance(value, (list, tuple)):
        return 3 + sum(1 + _value_size(element) for element in value)
    if isinstance(value, Mapping):
        return 3 + sum(len(str(k).encode()) + 1 + _value_size(v) for k, v in value.items())
    raise TypeError(f"unsupported value type: {type(value).__name__}")


def item_size(item: Mapping[str, Any]) -> int:
    """An upper bound of the DynamoDB size of `item`, in bytes."""
    return sum(len(name.encode()) + _value_size(value) for name, value in item.items())


def fit_item(item: Item, limit: int = MAX_ITEM_BYTES) -> Item | None:
    """`item`, trimmed in the documented order until it is under `limit` bytes.

    Returns a new item, or None when even the fully trimmed one is too large.
    The argument is not changed.
    """
    fitted = dict(item)
    if item_size(fitted) < limit:
        return fitted
    for name, keep in TRIM_STEPS:
        if name not in fitted:
            continue
        if keep is None:
            del fitted[name]
        elif isinstance(fitted[name], list) and len(fitted[name]) > keep:
            fitted[name] = fitted[name][:keep]
        else:
            continue
        if item_size(fitted) < limit:
            return fitted
    return None


def to_dynamo(value: Any) -> dict[str, Any]:
    """The DynamoDB JSON form of a value (`{"S": ...}`, `{"N": ...}`, ...)."""
    if value is None:
        return {"NULL": True}
    if isinstance(value, bool):
        return {"BOOL": value}
    if isinstance(value, str):
        return {"S": value}
    if isinstance(value, (int, float)):
        return {"N": _number_text(value)}
    if isinstance(value, (list, tuple)):
        return {"L": [to_dynamo(element) for element in value]}
    if isinstance(value, Mapping):
        return {"M": {str(k): to_dynamo(v) for k, v in value.items()}}
    raise TypeError(f"unsupported value type: {type(value).__name__}")
