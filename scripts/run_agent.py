#!/usr/bin/env python3
"""
エージェント側の起動係：実験計画の実験ごとに、エージェントを起動し直す。

ゲームサーバーの実行係（Admin の「実験計画の実行」）からの合図を受けて、
  run_waiting（次の実験がエージェントを待っている）→ エージェントのコマンドを起動する
  run_ended  （実験が終わった・止まった）        → エージェントを止める
を繰り返す。実験ごとにプロセスを起動し直すので、学習（Q テーブルなど）は毎回まっさらから始まる。

使い方（エージェントのコマンドは -- の後ろに書く）:
    python run_agent.py --server ws://192.168.0.10:3000 -- python sarsa.py
    python run_agent.py -- python sarsa.py --log {run_dir}/transitions.jsonl

エージェントが 2 体いる計画なら、この起動係を 2 つ動かす（別々のエージェントでもいい）。
同じエージェントを 2 体動かすときは --seed-offset を変えておく（同じシードだと同じ乱数で動いてしまう）:
    python run_agent.py --seed-offset 0    -- python sarsa.py
    python run_agent.py --seed-offset 1000 -- python sarsa.py

エージェントには、今の実験の情報を環境変数で渡す:
    TW_SERVER      ゲームサーバーの URL（--server の値）
    TW_PLAN        計画の名前
    TW_CONDITION   条件の番号（1 から）
    TW_REPEAT      何回目か（1 から）
    TW_SEED        この実験のシード（+ --seed-offset）
    TW_VALUES      この条件で振ったパラメータの値（JSON。例 {"runtime.refill.params.alpha": 0.2}）
    TW_EXPERIMENT  実験名（例 lambda-sweep_c3_r2）
    TW_TICKS       1 本の長さ（tick）
    TW_RUN_DIR     この実験用のフォルダ（--log-dir/実験名。作ってから渡す）
コマンドの中の {experiment} {run_dir} {seed} {plan} {condition} {repeat} も、同じ値に置き換える。

エージェントは、止められるまで動き続けるようにしておくこと（決まったステップ数で終わると、
その実験の途中でエージェントがいなくなり、サーバーはその実験をやり直す）。

必要なもの: Python 3.9 以上、websockets（pip install websockets）
"""
import argparse
import asyncio
import json
import os
import signal
import sys
from datetime import datetime

import websockets


def log(msg: str) -> None:
    print(f"[run_agent {datetime.now():%H:%M:%S}] {msg}", flush=True)


class Launcher:
    def __init__(self, server: str, command: list[str], log_dir: str, once: bool, seed_offset: int = 0):
        self.server = server
        self.seed_offset = seed_offset
        self.command = command
        self.log_dir = log_dir
        self.once = once
        self.proc: asyncio.subprocess.Process | None = None
        self.current: str | None = None
        self.done = False

    async def start_agent(self, run: dict) -> None:
        await self.stop_agent()
        experiment = run["experiment"]
        run_dir = os.path.abspath(os.path.join(self.log_dir, experiment))
        os.makedirs(run_dir, exist_ok=True)
        fields = {
            "experiment": experiment,
            "run_dir": run_dir,
            "seed": str(run["seed"] + self.seed_offset),
            "plan": run["plan"],
            "condition": str(run["condition"] + 1),
            "repeat": str(run["repeat"] + 1),
        }
        args = [a.format(**fields) if "{" in a else a for a in self.command]
        env = {
            **os.environ,
            "TW_SERVER": self.server,
            "TW_PLAN": run["plan"],
            "TW_CONDITION": fields["condition"],
            "TW_REPEAT": fields["repeat"],
            "TW_SEED": fields["seed"],
            "TW_VALUES": json.dumps(run["values"], ensure_ascii=False),
            "TW_EXPERIMENT": experiment,
            "TW_TICKS": str(run["ticks"]),
            "TW_RUN_DIR": run_dir,
        }
        values = ", ".join(f"{k.split('.')[-1]}={v}" for k, v in run["values"].items()) or "軸なし"
        log(f"開始: {experiment}（{values}、シード {fields['seed']}）")
        # 新しいセッションで起動して、止めるときは子プロセスごと止める
        self.proc = await asyncio.create_subprocess_exec(*args, env=env, start_new_session=True)
        self.current = experiment

    async def stop_agent(self) -> None:
        proc, self.proc = self.proc, None
        if proc is None or proc.returncode is not None:
            return
        try:
            os.killpg(proc.pid, signal.SIGTERM)
            await asyncio.wait_for(proc.wait(), timeout=5)
        except asyncio.TimeoutError:
            os.killpg(proc.pid, signal.SIGKILL)
            await proc.wait()
        except ProcessLookupError:
            pass
        log(f"停止: {self.current}")

    async def handle(self, msg: dict) -> None:
        if msg.get("type") == "run_waiting":
            await self.start_agent(msg["run"])
        elif msg.get("type") == "run_ended":
            await self.stop_agent()
            reason = "終了" if msg["reason"] == "done" else "中止・やり直し"
            log(f"{reason}: {msg['run']['experiment']}（計画の状態: {msg['status']}）")
            if msg["status"] == "finished":
                log(f"計画 {msg['run']['plan']} の実験が全部終わりました")
                if self.once:
                    self.done = True

    async def run(self) -> None:
        while not self.done:
            try:
                async with websockets.connect(self.server) as ws:
                    log(f"サーバーにつなぎました: {self.server}（合図を待っています）")
                    await ws.send(json.dumps({"type": "runner_watch"}))
                    async for raw in ws:
                        await self.handle(json.loads(raw))
                        if self.done:
                            break
            except (OSError, websockets.exceptions.WebSocketException) as e:
                log(f"サーバーにつなげません（{e}）。3 秒後にもう一度つなぎます")
                await self.stop_agent()
                await asyncio.sleep(3)
        await self.stop_agent()


def main() -> None:
    if "--" not in sys.argv:
        print("エージェントのコマンドを -- の後ろに書いてください。例: python run_agent.py -- python sarsa.py", file=sys.stderr)
        sys.exit(2)
    i = sys.argv.index("--")
    p = argparse.ArgumentParser(description="実験計画の実験ごとにエージェントを起動し直す")
    p.add_argument("--server", default="ws://localhost:3000", help="ゲームサーバーの WebSocket の URL")
    p.add_argument("--log-dir", default="runs", help="実験ごとのフォルダを作る場所（TW_RUN_DIR）")
    p.add_argument("--once", action="store_true", help="計画が全部終わったら起動係も終わる")
    p.add_argument("--seed-offset", type=int, default=0, help="エージェントに渡すシード（TW_SEED）に足す数。同じエージェントを複数動かすときに変える")
    opts = p.parse_args(sys.argv[1:i])
    command = sys.argv[i + 1:]
    if not command:
        print("-- の後ろにエージェントのコマンドがありません", file=sys.stderr)
        sys.exit(2)
    launcher = Launcher(opts.server, command, opts.log_dir, opts.once, opts.seed_offset)
    try:
        asyncio.run(launcher.run())
    except KeyboardInterrupt:
        log("止めました")


if __name__ == "__main__":
    main()
