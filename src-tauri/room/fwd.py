#!/usr/bin/env python3
"""AI の空間の 127.0.0.1:47180 を、関所の Unix ソケットへつなぐだけの管。中身は見ない。"""
import asyncio

SOCK = "/var/lib/unicrew/sock/proxy.sock"


async def pipe(r, w):
    try:
        while True:
            b = await r.read(65536)
            if not b:
                break
            w.write(b)
            await w.drain()
    except Exception:
        pass
    finally:
        try:
            w.close()
        except Exception:
            pass


async def handle(cr, cw):
    try:
        ur, uw = await asyncio.open_unix_connection(SOCK)
    except Exception:
        cw.close()
        return
    await asyncio.gather(pipe(cr, uw), pipe(ur, cw))


async def main():
    server = await asyncio.start_server(handle, "127.0.0.1", 47180)
    async with server:
        await server.serve_forever()


asyncio.run(main())
