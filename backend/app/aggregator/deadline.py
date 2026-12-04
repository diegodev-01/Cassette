"""Overall-deadline helper shared by Side B resolution and `POST /tracks/resolve`."""

import asyncio
from collections.abc import Sequence
from typing import Any


async def wait_until_deadline(
    tasks: Sequence["asyncio.Task[Any]"], deadline: float
) -> int:
    """Wait for `tasks` for at most `deadline` seconds, then cancel the rest.

    Returns how many tasks were still pending at the deadline. Never raises
    because of the deadline. When the caller itself is cancelled, the tasks
    are cancelled too and the cancellation propagates. On return every task
    is done (finished, failed or cancelled).
    """
    pending = 0
    try:
        if tasks:
            _, not_done = await asyncio.wait(tasks, timeout=deadline)
            pending = len(not_done)
    finally:
        for task in tasks:
            if not task.done():
                task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
    return pending
