import { basename } from "node:path";
import type { GameStateMessage, StateMessage } from "@game/shared";
import { lockRule } from "../rules/library.js";
import { getAllConnections, getConnection } from "../ws/connection.js";
import { createTickTimer } from "./ticker.js";
import { View } from "./view.js";
import { getWorld, startGame, stopGame } from "./world.js";
import { setupWorldLog, writeMeta } from "./worldlog.js";

/*
 * 実験の開始と停止（Admin の開始・停止ボタンと、実験計画の実行係の両方から使う）
 */

export type StartError = "not_initialized" | "server_error" | "experimentname_null";

/** 実験を開始する：ログのフォルダを作り、ルールをロックし、tick を動かし始める */
export function startExperiment(): { ok: true; logPath: string } | { ok: false; error: StartError } {
    const world = getWorld();
    if (world.experimentName === null) return { ok: false, error: "experimentname_null" };
    if (!startGame()) return { ok: false, error: "not_initialized" };
    if (world.params === null) return { ok: false, error: "server_error" };

    let path: string;
    try {
        path = setupWorldLog(world.experimentName);
        world.logPath = path;
        writeMeta(world);
    } catch (err) {
        console.error("[experiment] ログのフォルダを作れませんでした", err);
        stopGame();
        return { ok: false, error: "server_error" };
    }

    // ライブラリのルールを使っていたら、その版をロックする
    if (world.ruleRef !== null) {
        try {
            lockRule(world.ruleRef, basename(path));
        } catch (err) {
            console.error("[rules] ロックに失敗しました", err);
        }
    }

    if (world.params.transition === "person") {
        createTickTimer(world.params);
    } else if (world.params.transition === "agent") {
        // agent モードは最初の状態を送って、全員の行動がそろうのを待つ
        for (const p of world.players.values()) {
            const ws = getConnection(p.uid);
            if (ws === undefined) continue;
            const state: StateMessage = { type: "state", you: p, view: View(world, p), sysmsg: null };
            ws.send(JSON.stringify(state));
        }
    }
    broadcastGameState(true, false);
    return { ok: true, logPath: path };
}

/** 実験を止める。reset を true にすると、プレイヤーに「入り直し」を知らせる */
export function stopExperiment(reset = false): void {
    stopGame();
    broadcastGameState(false, reset);
}

export function broadcastGameState(running: boolean, reset: boolean): void {
    const msg: GameStateMessage = { type: "game_state", running, reset };
    for (const ws of getAllConnections()) ws.send(JSON.stringify(msg));
}
