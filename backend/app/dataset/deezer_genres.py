"""Deezer genre IDs and the canonical genre each one maps to.

Shared by the dataset builder (`scripts/build_dataset.py`, which reads
`/chart/{id}/tracks` per genre) and Side B discovery (`app.recommender.discovery`).
Every value is a key of `app.dataset.heuristics.GENRE_PRIORS` (a test checks it).

Deezer's own genre names are localised, so genres are matched by ID.
"""

DEEZER_GENRES: dict[int, str] = {
    132: "pop",
    152: "rock",
    85: "alternative",
    106: "electronic",
    116: "hip-hop",
    165: "r&b",
    129: "jazz",
    98: "classical",
    144: "reggae",
    197: "latin",
    464: "metal",
    466: "folk",
}

# Canonical genre -> Deezer genre ID, for the genres that have a chart.
DEEZER_GENRE_IDS: dict[str, int] = {label: gid for gid, label in DEEZER_GENRES.items()}
