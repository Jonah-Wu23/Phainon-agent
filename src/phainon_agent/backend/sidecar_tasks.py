import asyncio


class SidecarTasks:
    def __init__(self, emit, redact_error, on_idle):
        self.active = {}
        self.emit = emit
        self.redact_error = redact_error
        self.on_idle = on_idle

    def start(self, ctx, slot, operation, *args, **kwargs):
        cid = ctx.conversation_id
        tasks = self.active.setdefault(cid, {})

        async def emit(event, payload):
            await self.emit(ctx, event, payload)

        async def run():
            try:
                await operation(ctx, *args, emit=emit, **kwargs)
            except Exception as exc:
                error = {'code': type(exc).__name__, 'message': self.redact_error(str(exc))}
                if turn_id := getattr(exc, 'phainon_turn_id', None):
                    error['turn_id'] = turn_id
                if not isinstance(slot, str):
                    await emit('conversation.failed', error)
                else:
                    await emit('execution.followup.failed', {**error, 'source_turn_id': slot})
            finally:
                del tasks[slot]
                if not tasks:
                    del self.active[cid]
                    await self.on_idle()

        tasks[slot] = asyncio.create_task(run())

    async def aclose(self):
        tasks = [task for group in self.active.values() for task in group.values()]
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
