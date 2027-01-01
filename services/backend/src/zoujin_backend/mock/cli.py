"""`uv run zoujin-mock`: runs the mock on this machine."""

from __future__ import annotations

import argparse
import logging

import uvicorn

from zoujin_backend.mock.app import create_app
from zoujin_backend.mock.core import DEFAULT_SCENARIO, Config


def main(argv: list[str] | None = None) -> None:
    p = argparse.ArgumentParser(prog="zoujin-mock", description="the mock service of api-contract (B-1)")
    p.add_argument("--host", default="127.0.0.1", help="this machine only by default; 0.0.0.0 in a container")
    p.add_argument("--port", type=int, default=8787)
    p.add_argument("--speed", type=float, default=1.0, help="waits in a script times this: 0 = none (CI), 2 = twice")
    p.add_argument("--scenario", default=DEFAULT_SCENARIO, help="first script; POST /__mock/scenario changes it")
    p.add_argument(
        "--allow-origin",
        action="append",
        default=[],
        metavar="ORIGIN",
        help="an extra Origin to allow, e.g. http://localhost:5173 (the web dev server without its proxy)",
    )
    p.add_argument("--log-level", default="info", choices=["debug", "info", "warning", "error"])
    args = p.parse_args(argv)
    if args.speed < 0:
        p.error("--speed cannot be negative")
    logging.basicConfig(level=args.log_level.upper(), format="%(asctime)s %(name)s %(levelname)s %(message)s")
    config = Config(speed=args.speed, scenario=args.scenario, allow_origins=tuple(args.allow_origin))
    uvicorn.run(create_app(config), host=args.host, port=args.port, log_level=args.log_level, ws="websockets-sansio")
