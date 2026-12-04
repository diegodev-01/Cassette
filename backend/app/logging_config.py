"""Logging for the app's own loggers (`app.*`).

uvicorn configures only its own loggers, so without this module the INFO lines
of the dataset, the vector index and Side B never reach the console.
"""

import logging

LOG_FORMAT = "%(asctime)s %(levelname)s %(name)s: %(message)s"
APP_LOGGER = "app"

# Marks the handler this module owns. It lives on the handler, not in a module
# variable, so a module reload still finds the handler and adds no second one.
_OWNED = "_mixtape_owned"


def configure_logging(level: str | int = "INFO") -> None:
    """Attach one stream handler to the `app` logger. Safe to call repeatedly."""
    logger = logging.getLogger(APP_LOGGER)
    handler = next((h for h in logger.handlers if getattr(h, _OWNED, False)), None)
    if handler is None:
        handler = logging.StreamHandler()
        setattr(handler, _OWNED, True)
        logger.addHandler(handler)
    handler.setFormatter(logging.Formatter(LOG_FORMAT))
    logger.setLevel(level)
    # The handler above is the only output: do not repeat lines on the root logger.
    logger.propagate = False
