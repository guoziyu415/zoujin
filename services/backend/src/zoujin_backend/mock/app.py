"""One ASGI app from the REST, the WebSocket and the mock's controls (one origin: all but the static files)."""

from __future__ import annotations

import logging
from collections.abc import Awaitable, Callable

from fastapi import FastAPI, Request, Response

from zoujin_backend.mock import rest, ws
from zoujin_backend.mock.core import Config, Mock
from zoujin_backend.origin import csrf_problem

log = logging.getLogger("zoujin.mock")


def create_app(config: Config | None = None) -> FastAPI:
    app = FastAPI(title="zoujin mock", docs_url=None, redoc_url=None, openapi_url=None)
    app.state.mock = Mock(config or Config())
    app.include_router(rest.router)
    app.include_router(rest.control)
    app.add_api_websocket_route("/v1/playthroughs/{pid}/live", ws.endpoint)

    @app.exception_handler(rest.Fail)
    async def on_fail(request: Request, exc: rest.Fail) -> Response:
        return rest.fail_response(app.state.mock, exc)

    @app.middleware("http")
    async def csrf(request: Request, call_next: Callable[[Request], Awaitable[Response]]) -> Response:
        """REST that changes data (POST, DELETE) needs JSON and the right Origin, else 403 (section 0)."""
        m: Mock = app.state.mock
        if request.method in ("POST", "DELETE") and request.url.path.startswith("/v1/"):
            why = csrf_problem(request, m.config.allow_origins)
            if why is not None:
                log.info("%s %s answers 403: %s", request.method, request.url.path, why)
                return rest.fail_response(m, rest.Fail("forbidden"))
        return await call_next(request)

    return app
