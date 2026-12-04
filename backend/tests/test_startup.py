"""Startup must work with nothing configured: no dataset, no AWS, no keys."""

import logging

from fastapi.testclient import TestClient
from helpers import make_settings
from uvicorn.importer import import_from_string

from app import main


def test_the_start_command_target_imports():
    # `uvicorn app.main:app` resolves this string.
    assert import_from_string("app.main:app") is main.app


def test_lifespan_starts_without_dataset_or_aws(monkeypatch):
    for name in ("AWS_REGION", "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "DATASET_PATH"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setattr(main, "settings", make_settings())
    with TestClient(main.app) as client:
        assert client.get("/health").json() == {"status": "ok"}
        assert main.app.state.vector_index is None
        assert len(main.app.state.feature_index) == 0


def test_lifespan_warns_once_about_both_origin_variables(monkeypatch, caplog):
    monkeypatch.setattr(
        main,
        "settings",
        make_settings(allowed_origins="https://secret-a.example", cors_origins=["https://secret-b.example"]),
    )
    with caplog.at_level(logging.WARNING, logger="app.main"):
        with TestClient(main.app):
            pass
    warnings = [r for r in caplog.records if "ALLOWED_ORIGINS" in r.getMessage()]
    assert len(warnings) == 1
    message = warnings[0].getMessage()
    assert "CORS_ORIGINS" in message
    assert "secret-a" not in message and "secret-b" not in message


def test_lifespan_does_not_warn_with_one_origin_variable(monkeypatch, caplog):
    monkeypatch.setattr(main, "settings", make_settings(allowed_origins="https://a.example"))
    with caplog.at_level(logging.WARNING, logger="app.main"):
        with TestClient(main.app):
            pass
    assert not [r for r in caplog.records if "ORIGINS" in r.getMessage()]
