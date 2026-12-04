import logging

import pytest


@pytest.fixture(autouse=True)
def _isolate_app_logging(monkeypatch):
    """Keep `configure_logging` from changing logging for the whole test run.

    The app lifespan calls it, and it sets `propagate=False` on the `app`
    logger, which would hide records from `caplog` in every later test. By
    default the lifespan call is a no-op. Tests of the wiring replace it
    again. The `app` logger state is restored after each test anyway.
    """
    from app import main

    monkeypatch.setattr(main, "configure_logging", lambda level="INFO": None)
    logger = logging.getLogger("app")
    handlers = list(logger.handlers)
    level, propagate = logger.level, logger.propagate
    yield
    logger.handlers[:] = handlers
    logger.setLevel(level)
    logger.propagate = propagate


@pytest.fixture(autouse=True)
def _fresh_live_cache():
    """The live lookup cache lives on the shared `app`: start every test empty."""
    from app.main import app

    if hasattr(app.state, "live_cache"):
        del app.state.live_cache
    yield
    if hasattr(app.state, "live_cache"):
        del app.state.live_cache
