import socket

import httpx
from fastapi.testclient import TestClient

from app.main import app

client = TestClient(app)


def test_health_returns_ok():
    response = client.get("/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


def test_cors_allows_frontend_dev_origin():
    origin = "http://localhost:5173"
    response = client.get("/health", headers={"Origin": origin})
    assert response.headers["access-control-allow-origin"] == origin


def test_cors_allows_frontend_preview_origin():
    origin = "http://localhost:4173"
    response = client.get("/health", headers={"Origin": origin})
    assert response.headers["access-control-allow-origin"] == origin


def test_health_allows_head():
    assert client.head("/health").status_code == 200


def test_health_works_without_lifespan():
    # `client` is never entered as a context manager, so no lifespan runs here.
    assert client.get("/health").json() == {"status": "ok"}


def test_health_makes_no_outbound_calls(monkeypatch):
    def forbidden(*args, **kwargs):
        raise AssertionError("/health must not call anything outside the process")

    monkeypatch.setattr(httpx.HTTPTransport, "handle_request", forbidden)
    monkeypatch.setattr(httpx.AsyncHTTPTransport, "handle_async_request", forbidden)
    monkeypatch.setattr(socket.socket, "connect", forbidden)

    class FailingTransport(httpx.AsyncBaseTransport):
        async def handle_async_request(self, request):
            raise AssertionError("/health must not use the shared http client")

    app.state.http_client = httpx.AsyncClient(transport=FailingTransport())
    try:
        assert client.get("/health").status_code == 200
    finally:
        del app.state.http_client

