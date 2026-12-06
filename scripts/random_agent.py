#!/usr/bin/env python3
"""
ランダムに行動するだけのエージェント（run_agent.py で動かすエージェントのひな形・動作確認用）。

    python run_agent.py -- python random_agent.py

- サーバーの URL は環境変数 TW_SERVER（無ければ ws://localhost:3000）
- 止められるまで動き続ける（run_agent.py が実験の終わりに止める）
- reset（入り直しの合図）が来たら join し直す
- TW_RUN_DIR があれば、そこに受け取った状態の数を書く
"""
import asyncio
import json
import os
import random

import websockets

ACTIONS = ["N", "E", "S", "W", "forward", "get", "eat", "put", "fusion"]


async def main() -> None:
    server = os.environ.get("TW_SERVER", "ws://localhost:3000")
    name = f"random-{os.getpid()}"
    rng = random.Random(int(os.environ.get("TW_SEED", "0")))
    states = 0
    async with websockets.connect(server) as ws:
        join = json.dumps({"type": "join", "profile": {"name": name}})
        await ws.send(join)
        async for raw in ws:
            msg = json.loads(raw)
            if msg["type"] == "join_failed":
                await asyncio.sleep(0.3)
                await ws.send(join)
            elif msg["type"] == "game_state" and msg.get("reset"):
                await ws.send(join)
            elif msg["type"] == "state":
                states += 1
                await ws.send(json.dumps({"type": "action", "action": rng.choice(ACTIONS)}))
                run_dir = os.environ.get("TW_RUN_DIR")
                if run_dir and states % 1000 == 0:
                    with open(os.path.join(run_dir, "random_agent.txt"), "w") as f:
                        f.write(f"states={states}\n")


if __name__ == "__main__":
    asyncio.run(main())
