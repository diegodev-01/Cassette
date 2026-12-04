"""Language detection: a fixture of real-looking tracks, the tables, and the pool tiers."""

from collections import Counter

import pytest

from app.dataset.heuristics import GENRE_ALIASES, GENRE_PRIORS
from app.recommender.language import (
    ANY_LANGUAGE,
    CHAR_MARKERS,
    ELISIONS,
    PUNCTUATION_MARKERS,
    GENRE_LANGUAGES,
    LATIN_LANGUAGES,
    STOPWORDS,
    SUFFIX_MARKERS,
    SUPPORTED_LANGUAGES,
    TAG_LANGUAGE_PRIORS,
    Detection,
    LanguageCounts,
    LanguagePool,
    LanguageTier,
    count_scripts,
    count_tiers,
    detect_language,
    latin_scores,
    strip_accents,
    tokenize,
)

# (title, artist, tags, true language, expectation)
#
# Expectations:
#   "high"       the detector must return the true language with high confidence.
#   "low"        the true language with low confidence.
#   "ambiguous"  the detector must return None or a low-confidence guess. The
#                true language is what a person would say; the detector is
#                allowed to miss it (or to be wrong, but never with high confidence).
#   "limit"      a documented limit: the exact (language, confidence) in `LIMITS`.
FIXTURE: list[tuple[str, str, list[str], str | None, str]] = [
    # English
    ("Shape of You", "Ed Sheeran", [], "en", "high"),
    ("Love Me Like You Do", "Ellie Goulding", [], "en", "high"),
    ("I Want It That Way", "Backstreet Boys", [], "en", "high"),
    ("Somebody That I Used to Know", "Gotye", [], "en", "high"),
    ("Sweet Dreams (Are Made of This)", "Eurythmics", [], "en", "high"),
    ("Take Me to Church", "Hozier", [], "en", "high"),
    ("Don't Stop Believin'", "Journey", [], "en", "low"),
    ("Baby", "Justin Bieber", [], "en", "low"),
    ("Hips Don't Lie", "Shakira", ["pop"], "en", "low"),
    ("Smells Like Teen Spirit", "Nirvana", ["rock"], "en", "low"),
    ("Psychosocial", "Slipknot", ["metal"], "en", "ambiguous"),
    ("Numb", "Linkin Park", ["alternative"], "en", "ambiguous"),
    ("Bohemian Rhapsody", "Queen", [], "en", "ambiguous"),
    ("Hotel California", "Eagles", ["rock"], "en", "ambiguous"),
    # Spanish
    ("Mañana", "Los Prisioneros", [], "es", "high"),
    ("¿Qué Hiciste?", "Jennifer Lopez", [], "es", "high"),
    ("Eres Tú", "Mocedades", [], "es", "high"),
    ("Corazón Partido", "Alejandro Sanz", [], "es", "low"),
    ("Bailando", "Enrique Iglesias", ["latin"], "es", "low"),
    ("El Mismo Sol", "Alvaro Soler", [], "es", "low"),
    ("Bésame Mucho", "Consuelo Velázquez", [], "es", "low"),
    ("NUEVAYoL", "Bad Bunny", ["latin"], "es", "low"),
    ("Despacito", "Luis Fonsi", ["reggaeton"], "es", "low"),
    ("Mi Gente", "J Balvin", [], "es", "ambiguous"),
    ("Amor Eterno", "Juan Gabriel", [], "es", "ambiguous"),
    ("La Bamba", "Ritchie Valens", [], "es", "ambiguous"),
    ("Taki Taki", "DJ Snake", [], "es", "ambiguous"),
    # Portuguese
    ("Não Quero Dinheiro", "Tim Maia", [], "pt", "high"),
    ("Você Não Entende Nada", "Caetano Veloso", [], "pt", "high"),
    ("Coração Selvagem", "Zé Ramalho", [], "pt", "high"),
    ("Meu Abrigo", "Melim", [], "pt", "low"),
    ("Evidências", "Chitãozinho & Xororó", ["sertanejo"], "pt", "high"),
    ("Sozinho", "Caetano Veloso", ["mpb"], "pt", "low"),
    ("Garota de Ipanema", "Tom Jobim", ["bossa nova"], "pt", "low"),
    # French
    ("Je Ne Regrette Rien", "Édith Piaf", [], "fr", "high"),
    ("La Vie en Rose", "Edith Piaf", [], "fr", "high"),
    ("Alors on danse", "Stromae", [], "fr", "high"),
    ("Tout oublier", "Angèle", [], "fr", "high"),
    ("Dernière Danse", "Indila", [], "fr", "high"),
    ("Formidable", "Stromae", [], "fr", "ambiguous"),
    ("Papaoutai", "Stromae", [], "fr", "ambiguous"),
    # Italian
    ("Con te partirò", "Andrea Bocelli", [], "it", "high"),
    ("Non ho l'età", "Gigliola Cinquetti", [], "it", "high"),
    ("Ti Amo", "Umberto Tozzi", [], "it", "low"),
    ("Il Mondo", "Jimmy Fontana", [], "it", "ambiguous"),
    ("Vorrei", "Mina", [], "it", "low"),
    ("Volare", "Domenico Modugno", [], "it", "ambiguous"),
    ("Azzurro", "Adriano Celentano", [], "it", "ambiguous"),
    # German
    ("Du hast", "Rammstein", [], "de", "high"),
    ("Über den Wolken", "Reinhard Mey", [], "de", "high"),
    ("Atemlos durch die Nacht", "Helene Fischer", [], "de", "high"),
    ("Schrei nach Liebe", "Die Ärzte", [], "de", "high"),
    ("99 Luftballons", "Nena", [], "de", "ambiguous"),
    ("Vom selben Stern", "Ich + Ich", [], "de", "ambiguous"),
    # Japanese
    ("夜に駆ける", "YOASOBI", [], "ja", "high"),
    ("ドラマチック", "YOASOBI", [], "ja", "high"),
    ("千本桜", "初音ミク", [], "ja", "high"),  # kana in the artist
    ("紅蓮華", "LiSA", [], "ja", "ambiguous"),
    ("Lemon", "米津玄師", [], "ja", "ambiguous"),
    # Korean
    ("사랑해", "아이유", [], "ko", "high"),
    ("봄날", "BTS", ["k-pop"], "ko", "high"),
    ("강남스타일", "PSY", [], "ko", "high"),
    ("Gangnam Style", "PSY", ["k-pop"], "ko", "low"),
    ("Dynamite", "BTS", ["k-pop"], "en", "ambiguous"),
    # Chinese
    ("月亮代表我的心", "邓丽君", [], "zh", "low"),
    ("小幸运", "田馥甄", [], "zh", "low"),
    ("告白气球", "周杰伦", ["mandopop"], "zh", "low"),
    # Russian
    ("Группа крови", "Кино", [], "ru", "high"),
    ("Катюша", "Народная", [], "ru", "high"),
    ("Ой у лузі червона калина", "Ukrainian folk", [], None, "limit"),
    # Arabic
    ("حبيبي يا نور العين", "عمرو دياب", [], "ar", "high"),
    ("أنا لحبيبي", "فيروز", [], "ar", "high"),
    # Hindi
    ("तुम ही हो", "Arijit Singh", [], "hi", "high"),
    ("Kal Ho Naa Ho", "Sonu Nigam", ["bollywood"], "hi", "low"),
    ("Tum Hi Ho", "Arijit Singh", [], "hi", "ambiguous"),
]

# Documented limits: the detector's exact answer.
LIMITS: dict[str, Detection] = {
    # Cyrillic script is treated as Russian: Ukrainian is not told apart.
    "Ой у лузі червона калина": Detection("ru", "high"),
}


def detected(case: tuple[str, str, list[str], str | None, str]) -> Detection:
    title, artist, tags, _, _ = case
    return detect_language(title, artist, tags)


def label(case: tuple[str, str, list[str], str | None, str]) -> str:
    return f"{case[0]} / {case[1]}"


def test_the_fixture_covers_every_language_and_the_ambiguous_cases():
    assert len(FIXTURE) >= 60
    truths = {case[3] for case in FIXTURE if case[3] is not None}
    assert truths == set(SUPPORTED_LANGUAGES)
    assert {case[4] for case in FIXTURE} == {"high", "low", "ambiguous", "limit"}


@pytest.mark.parametrize("case", [c for c in FIXTURE if c[4] == "high"], ids=label)
def test_high_confidence_cases_are_exact(case):
    assert detected(case) == Detection(case[3], "high")


@pytest.mark.parametrize("case", [c for c in FIXTURE if c[4] == "low"], ids=label)
def test_low_confidence_cases_return_the_language_with_low_confidence(case):
    assert detected(case) == Detection(case[3], "low")


@pytest.mark.parametrize("case", [c for c in FIXTURE if c[4] == "ambiguous"], ids=label)
def test_ambiguous_cases_are_none_or_low(case):
    result = detected(case)
    assert result.language is None or result.confidence == "low"
    if result.language is None:
        assert result.confidence == "low"


@pytest.mark.parametrize("case", [c for c in FIXTURE if c[4] == "limit"], ids=label)
def test_documented_limits(case):
    assert detected(case) == LIMITS[case[0]]


def test_fixture_accuracy_is_reported(capsys):
    """Prints the accuracy of the detector on the fixture (run with `-s`).

    Correct: the detected language is the true one. Missed: None. Wrong: another
    language. High-confidence answers must never be wrong.
    """
    judged = [c for c in FIXTURE if c[3] is not None]
    outcome: Counter[str] = Counter()
    high_wrong = 0
    for case in judged:
        result = detected(case)
        if result.language == case[3]:
            outcome["correct"] += 1
        elif result.language is None:
            outcome["missed"] += 1
        else:
            outcome["wrong"] += 1
            if result.confidence == "high":
                high_wrong += 1
    total = len(judged)
    answered = outcome["correct"] + outcome["wrong"]
    with capsys.disabled():
        print(
            f"\nlanguage fixture: {total} judged cases, correct={outcome['correct']} "
            f"({outcome['correct'] / total:.0%}), missed={outcome['missed']}, "
            f"wrong={outcome['wrong']}; precision when answering "
            f"{outcome['correct'] / answered:.0%}"
        )
    assert high_wrong == 0
    assert outcome["correct"] / total >= 0.7
    assert outcome["correct"] / answered >= 0.85


# --- script ----------------------------------------------------------------------


@pytest.mark.parametrize(
    "title,artist,expected",
    [
        ("こんにちは", "", Detection("ja", "high")),
        ("カタカナ", "", Detection("ja", "high")),
        ("漢字とかな", "", Detection("ja", "high")),  # Han with kana is Japanese
        ("한글", "", Detection("ko", "high")),
        ("Привет", "", Detection("ru", "high")),
        ("مرحبا", "", Detection("ar", "high")),
        ("नमस्ते", "", Detection("hi", "high")),
        ("漢字", "", Detection("zh", "low")),  # kanji-only could be Japanese
        ("Hello", "한글", Detection("ko", "high")),  # a script in the artist counts
    ],
)
def test_script_decides_before_markers(title, artist, expected):
    assert detect_language(title, artist) == expected


def test_a_script_overrides_latin_markers_and_tags():
    assert detect_language("The Love 사랑", "Someone", ["latin"]) == Detection("ko", "high")


def test_the_dominant_non_latin_script_wins_a_mix():
    # Three Hangul letters against one Cyrillic letter.
    assert detect_language("사랑해Я", "").language == "ko"


def test_scripts_without_a_language_are_left_to_the_tags():
    # Greek and Hebrew are not supported: no language, and not "mostly Latin".
    assert detect_language("Μαζί", "") == Detection(None, "low")
    assert detect_language("שלום", "", ["latin"]) == Detection("es", "low")


def test_count_scripts_ignores_digits_and_punctuation():
    counts = count_scripts("Ab 12 !? ひ한Я")
    assert counts["latin"] == 2
    assert counts["kana"] == 1 and counts["hangul"] == 1 and counts["cyrillic"] == 1
    assert sum(counts.values()) == 5


def test_empty_input_gives_no_language():
    assert detect_language("", "") == Detection(None, "low")
    assert detect_language("  ", " ", []) == Detection(None, "low")
    assert detect_language("123", "!!!") == Detection(None, "low")


# --- Latin-script markers ------------------------------------------------------------


def test_title_tokens_weigh_more_than_artist_tokens():
    # The same word is worth 2 in the title and 1 in the artist.
    assert latin_scores("amor", "")["es"] == 2
    assert latin_scores("", "amor")["es"] == 1
    assert latin_scores("amor", "amor")["es"] == 3


def test_a_single_artist_word_is_not_enough():
    assert detect_language("Zzz", "Los Lobos") == Detection(None, "low")


def test_threshold_and_margin_decide_the_confidence():
    # One title stopword: score 2, low.
    assert detect_language("Eres", "") == Detection("es", "low")
    # Two: score 4, high.
    assert detect_language("Eres Tú", "") == Detection("es", "high")
    # A tie gives None.
    assert detect_language("La", "") == Detection(None, "low")
    # Loses by less than the margin: "amor" is Spanish and Portuguese.
    assert detect_language("Amor", "") == Detection(None, "low")


def test_accent_less_spellings_match():
    assert detect_language("Corazon Roto", "").language == "es"
    assert detect_language("Nao Quero", "").language == "pt"


def test_elisions_and_contractions():
    assert detect_language("J'aime", "").language == "fr"
    assert detect_language("Don’t Stop", "").language == "en"  # typographic apostrophe
    assert detect_language("C'est la vie", "").language == "fr"


def test_noise_words_do_not_count():
    assert tokenize("Song (Remix) feat. Someone [Live]") == ["song", "someone"]
    assert detect_language("Amor (Remix) (Live Version)", "").language is None


def test_title_beats_artist_on_a_conflict():
    # Spanish title, English artist name: the title weighs double.
    assert detect_language("Eres Tú", "The Love").language == "es"


def test_a_text_that_is_not_mostly_latin_skips_the_markers():
    # Mostly Greek letters: markers are ignored, only tags can speak.
    assert detect_language("Αγάπη amor", "", []).language is None


def test_every_table_uses_supported_languages_only():
    supported = set(SUPPORTED_LANGUAGES)
    assert set(CHAR_MARKERS) <= supported
    assert set(PUNCTUATION_MARKERS) <= supported
    assert set(SUFFIX_MARKERS) <= supported
    assert set(STOPWORDS) <= supported
    assert set(TAG_LANGUAGE_PRIORS) <= supported
    assert {lang for langs in ELISIONS.values() for lang in langs} <= supported
    assert set(STOPWORDS) == set(LATIN_LANGUAGES)  # one list per Latin-script language


def test_stopword_lists_are_about_20_to_80_words():
    for language, words in STOPWORDS.items():
        assert len(set(words)) == len(words), language
        assert 20 <= len(words) <= 80, language


def test_strip_accents():
    assert strip_accents("corazón") == "corazon"
    assert strip_accents("ñandú") == "nandu"
    assert strip_accents("plain") == "plain"


# --- tags -------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "tag,language",
    [
        ("latin", "es"),
        ("Reggaeton", "es"),
        ("música mexicana", "es"),
        ("Musica Mexicana", "es"),
        ("urbano latino", "es"),
        ("sertanejo", "pt"),
        ("MPB", "pt"),
        ("bossa nova", "pt"),
        ("Forró", "pt"),
        ("brazilian", "pt"),
        ("Variété française", "fr"),
        ("chanson", "fr"),
        ("J-Pop", "ja"),
        ("j pop", "ja"),
        ("anime", "ja"),
        ("K-Pop", "ko"),
        ("c-pop", "zh"),
        ("Mandopop", "zh"),
        ("Bollywood", "hi"),
        ("Schlager", "de"),
    ],
)
def test_tags_give_a_low_confidence_language(tag, language):
    assert detect_language("Zzz", "Qqq", [tag]) == Detection(language, "low")


def test_tags_never_override_markers():
    # A Spanish title with a French-associated tag stays Spanish, high.
    assert detect_language("Eres Tú", "", ["chanson"]) == Detection("es", "high")
    # A low marker result also stands: tags are only for "no result".
    assert detect_language("Eres", "", ["chanson"]) == Detection("es", "low")


def test_conflicting_tags_cancel_out():
    assert detect_language("Zzz", "", ["latin", "k-pop"]) == Detection(None, "low")
    assert detect_language("Zzz", "", ["latin", "salsa", "k-pop"]) == Detection("es", "low")


def test_unknown_tags_and_english_genres_say_nothing():
    assert detect_language("Zzz", "", ["metal", "pop", "rock", "english"]) == Detection(None, "low")


def test_tag_language_priors_do_not_collide():
    seen: dict[str, str] = {}
    from app.recommender.language import _tag_key  # noqa: PLC0415

    for language, tags in TAG_LANGUAGE_PRIORS.items():
        for tag in tags:
            key = _tag_key(tag)
            assert seen.setdefault(key, language) == language, tag


def test_tag_table_names_match_known_genre_aliases():
    # The documented examples from the genre alias table must resolve.
    assert {"k-pop", "j-pop", "c-pop", "música mexicana", "urbano latino", "reggaeton"} <= set(
        GENRE_ALIASES
    )
    for tag in ("k-pop", "j-pop", "c-pop", "música mexicana", "urbano latino", "reggaeton"):
        assert detect_language("Zzz", "", [tag]).language is not None
    assert "latin" in GENRE_PRIORS
    assert detect_language("Zzz", "", ["latin"]).language == "es"


# --- the pool ---------------------------------------------------------------------------


def pool(*codes: str) -> LanguagePool:
    return LanguagePool.of(codes)


def test_any_language_has_no_restriction():
    assert not ANY_LANGUAGE.restricted
    assert ANY_LANGUAGE.label() == "any"
    assert ANY_LANGUAGE.tier("ja") is LanguageTier.IN
    assert ANY_LANGUAGE.tier(None) is LanguageTier.UNKNOWN
    assert ANY_LANGUAGE.fits_genres(["latin"])


def test_tiers_of_a_pool_with_a_latin_language():
    p = pool("en", "es")
    assert p.restricted and p.accepts_unknown
    assert p.tier("es") is LanguageTier.IN
    assert p.tier("en") is LanguageTier.IN
    assert p.tier(None) is LanguageTier.UNKNOWN
    assert p.tier("ja") is LanguageTier.OUT
    assert p.tier("fr") is LanguageTier.OUT


def test_unknown_counts_as_out_for_a_pool_without_a_latin_language():
    for p in (pool("ja"), pool("ja", "ko", "ru")):
        assert not p.accepts_unknown
        assert p.tier(None) is LanguageTier.OUT
        assert p.tier("ja") is LanguageTier.IN
        assert p.tier("en") is LanguageTier.OUT
    assert pool("ja", "de").accepts_unknown


def test_pool_label_orders_codes_by_display_order():
    assert pool("es", "en").label() == "en,es"
    assert pool("hi", "ja", "pt").label() == "pt,ja,hi"


def test_count_tiers_adds_up():
    languages = ["es", "es", None, "ja", "en", None]
    counts = count_tiers(languages, pool("es"))
    assert counts == LanguageCounts(in_pool=2, unknown=2, out_of_pool=2)
    assert counts.in_pool + counts.unknown + counts.out_of_pool == len(languages)
    assert count_tiers(languages, pool("ja")) == LanguageCounts(1, 0, 5)
    assert count_tiers(languages, ANY_LANGUAGE) == LanguageCounts(4, 2, 0)


def test_genres_tied_to_a_language_fit_only_matching_pools():
    assert GENRE_LANGUAGES["latin"] == {"es", "pt"}
    assert pool("es").fits_genres(["latin"])
    assert pool("pt", "ja").fits_genres(["latin"])
    assert not pool("en").fits_genres(["latin"])
    assert not pool("ja", "ko").fits_genres(["latin"])
    # Other genres, or any genre that is not tied, fit everything.
    assert pool("en").fits_genres(["metal"])
    assert pool("en").fits_genres(["latin", "pop"])
    assert pool("en").fits_genres([])
