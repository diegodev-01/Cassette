"""Chooses the telemetry store from the settings. Never raises."""

import logging

from app.config import Settings
from app.telemetry.dynamo import DynamoTelemetryStore
from app.telemetry.store import NullTelemetryStore, TelemetryStore

logger = logging.getLogger(__name__)


def build_telemetry_store(settings: Settings) -> TelemetryStore:
    """A DynamoDB store when telemetry is enabled and a table and region are set.

    Otherwise a no-op store. Missing AWS credentials are found on the first
    write, not here, and turn the DynamoDB store into a no-op then. No AWS call
    and no credential lookup happens at startup.
    """
    if not settings.telemetry_enabled:
        logger.info("telemetry is off: TELEMETRY_ENABLED is false")
        return NullTelemetryStore()
    if not settings.telemetry_table or not settings.aws_region:
        logger.info("telemetry is off: TELEMETRY_TABLE or AWS_REGION is not set")
        return NullTelemetryStore()
    logger.info("telemetry is on (writes are best effort and rate limited)")
    return DynamoTelemetryStore(
        settings.telemetry_table,
        settings.aws_region,
        ttl_days=settings.telemetry_ttl_days,
        max_writes_per_sec=settings.telemetry_max_writes_per_sec,
    )
