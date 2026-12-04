import json
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Any

import httpx

from app.config import Settings

FIXTURES = Path(__file__).parent / "fixtures"

Handler = Callable[[httpx.Request], httpx.Response | Awaitable[httpx.Response]]


def load_fixture(name: str) -> Any:
    return json.loads((FIXTURES / name).read_text(encoding="utf-8"))


def make_settings(**kwargs: Any) -> Settings:
    # Ignore any local .env so tests are deterministic.
    return Settings(_env_file=None, **kwargs)


def routed_client(routes: dict[str, Handler]) -> httpx.AsyncClient:
    """Client whose requests are answered per host; unknown hosts get a 404."""

    async def handler(request: httpx.Request) -> httpx.Response:
        route = routes.get(request.url.host)
        if route is None:
            return httpx.Response(404)
        result = route(request)
        if isinstance(result, httpx.Response):
            return result
        return await result

    return httpx.AsyncClient(transport=httpx.MockTransport(handler))


def json_response(name: str, status: int = 200) -> Handler:
    data = load_fixture(name)
    return lambda request: httpx.Response(status, json=data)


def status_response(status: int) -> Handler:
    return lambda request: httpx.Response(status, json={"error": "x"})
