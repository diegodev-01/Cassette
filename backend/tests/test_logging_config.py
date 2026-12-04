import importlib
import io
import logging

import pytest

import app.logging_config as logging_config
from app.logging_config import LOG_FORMAT, configure_logging


def owned_handlers() -> list[logging.Handler]:
    return [h for h in logging.getLogger("app").handlers if getattr(h, "_mixtape_owned", False)]


def test_attaches_one_stream_handler_with_the_format():
    configure_logging("INFO")
    logger = logging.getLogger("app")
    (handler,) = owned_handlers()
    assert isinstance(handler, logging.StreamHandler)
    assert handler.formatter is not None
    assert handler.formatter._fmt == LOG_FORMAT == "%(asctime)s %(levelname)s %(name)s: %(message)s"
    assert logger.level == logging.INFO
    assert logger.propagate is False


def test_calling_twice_adds_no_second_handler():
    configure_logging("INFO")
    configure_logging("INFO")
    assert len(owned_handlers()) == 1


def test_reloading_the_module_adds_no_second_handler():
    configure_logging("INFO")
    importlib.reload(logging_config)
    logging_config.configure_logging("INFO")
    assert len(owned_handlers()) == 1


def test_a_second_call_changes_the_level():
    configure_logging("INFO")
    configure_logging("WARNING")
    assert logging.getLogger("app").level == logging.WARNING
    assert len(owned_handlers()) == 1


def test_child_loggers_write_through_the_handler_and_not_to_root():
    configure_logging("INFO")
    (handler,) = owned_handlers()
    stream = io.StringIO()
    handler.setStream(stream)
    root_records: list[logging.LogRecord] = []
    root_handler = logging.Handler()
    root_handler.emit = root_records.append  # type: ignore[method-assign]
    logging.getLogger().addHandler(root_handler)
    try:
        logging.getLogger("app.dataset.loader").info("dataset ready")
        logging.getLogger("app.dataset.loader").debug("hidden")
    finally:
        logging.getLogger().removeHandler(root_handler)
    line = stream.getvalue()
    assert line.endswith("INFO app.dataset.loader: dataset ready\n")
    assert "hidden" not in line
    assert root_records == []


def test_accepts_a_numeric_level():
    configure_logging(logging.ERROR)
    assert logging.getLogger("app").level == logging.ERROR


@pytest.mark.parametrize("level", ["DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"])
def test_every_standard_level_name_is_accepted(level):
    configure_logging(level)
    assert logging.getLogger("app").level == getattr(logging, level)
