"""The scheduler as a runtime child: ``python -m mco.runtime.scheduler_child``.

The same loop as ``bitcadence schedule run``, except that nothing fires while the global STOP is set, and a missing
``schedules.yaml`` is simply "nothing to do" instead of an error. Due schedules are not consumed while held, so each
one runs once when the hold is lifted.
"""

from __future__ import annotations

import argparse
import os

from pathlib import Path

from mco.killswitch import _exists_fail_closed, stop_active


def _plugin_held() -> bool:
    home = Path.home() / ".mco"
    return (stop_active()
            or _exists_fail_closed(home / "runtime" / "maintenance")
            or _exists_fail_closed(home / "plugin-pauses" / "plugins" / "board-scheduler"))


def _plugin_client(gateway_url: str | None):
    from mco.config import get_config
    from mco.orchestrator.client import GatewayClient

    config = get_config()
    token = config.get("MCO_SCHEDULER_AGENT_TOKEN")
    instance, role = os.environ.get("AGENT_INSTANCE_ID"), os.environ.get("AGENT_ROLE")
    if not token or not instance or not role or role == "owner":
        raise RuntimeError("Configure a dedicated board scheduler credential and plugin identity")
    client = GatewayClient(
        base_url=gateway_url or config.get("MCO_GATEWAY_URL") or None,
        token=token,
        role=role,
        instance_id=instance,
    )
    principal = client.identity()
    if (principal.get("instance_id"), principal.get("role")) != (instance, role):
        raise RuntimeError("Board scheduler credential does not match its plugin identity")
    return client


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--gateway-url")
    parser.add_argument("--interval", type=float, default=30.0)
    parser.add_argument("--plugin", action="store_true")
    arguments = parser.parse_args(argv)

    from mco import launcher
    from mco.cli import _gateway_client

    # Loguru's stderr sink is captured by the runtime alongside the other child output.
    if arguments.plugin:
        client = _plugin_client(arguments.gateway_url)
    else:
        client = _gateway_client(gateway_url=arguments.gateway_url)
    hold = _plugin_held if arguments.plugin else stop_active
    launcher.run_forever(client, interval=arguments.interval, hold=hold)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
