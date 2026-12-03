from app.aggregator.adapters.audius import AudiusAdapter
from app.aggregator.adapters.deezer import DeezerAdapter
from app.aggregator.adapters.itunes import ITunesAdapter
from app.aggregator.adapters.jamendo import JamendoAdapter
from app.aggregator.adapters.soundcloud import SoundCloudAdapter
from app.aggregator.base import SourceAdapter
from app.config import Settings

# Spotify and Dataset adapters are added in Phase 2 (task 2.1).
ADAPTER_CLASSES = (
    SoundCloudAdapter,
    DeezerAdapter,
    ITunesAdapter,
    JamendoAdapter,
    AudiusAdapter,
)


def build_adapters(settings: Settings) -> list[SourceAdapter]:
    """Instantiate the adapters enabled by `settings`."""
    return [cls(settings) for cls in ADAPTER_CLASSES if cls.enabled(settings)]


__all__ = ["ADAPTER_CLASSES", "build_adapters"]
