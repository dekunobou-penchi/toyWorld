import { getAllAdmin, getConnection } from "../ws/connection.js";
import { applyAction } from "./action.js";
import { getWorld } from "./world.js";
import { isReady, ruleCtx, targetDistributionOf } from "./rules.js";
import { AdminStateMessage, DEFAULT_GAME_PARAMS, GameParams, distributionEnergyDensity, mapEnergyDensity } from "@game/shared";
import { StateMessage } from "@game/shared";
import { View } from "./view.js";
import { writePlayerLog, writeWorldLog } from "./worldlog.js";
import { World } from "./world.js";
import { runAfterTick } from "./hooks.js";

/** マップ上の今の分布と目標分布のズレ（目標分布を使うルールのときだけ） */
function distributionGap(world: World): AdminStateMessage["distribution"] {
    const target = targetDistributionOf(world);
    if (target === null || world.map === null) return null;
    const N = target.length - 1;
    const counts = new Array(N + 1).fill(0);
    let total = 0;
    // 0 番は空きマス
    for (const row of world.map.data) for (const v of row) { total += 1; if (v >= 0 && v <= N) counts[v] += 1; }
    const current = counts.map((c) => c / total);
    const l1 = target.reduce((acc, p, k) => acc + Math.abs(p - current[k]), 0);
    return { target, current, l1 };
}

/** マップのエネルギー密度と目標の密度 */
function energyDensity(world: World): AdminStateMessage["energy"] {
    const energy = world.artifacts.energyTable;
    if (world.map === null || !Array.isArray(energy)) return null;
    const target = targetDistributionOf(world);
    return {
        density: mapEnergyDensity(world.map.data, energy as number[]),
        target: target === null ? null : distributionEnergyDensity(target, energy as number[]),
    };
}

/** Admin 画面に送るのは、多くても 1 秒にこの回数まで（agent モードは 1 秒に数千 tick 進むことがある） */
const ADMIN_MAX_PER_SEC = 20;
/** 送り切れていないデータがこれより多い Admin 画面には、追いつくまで送らない */
const ADMIN_MAX_BUFFERED = 1024 * 1024;
let lastAdminSend = 0;

/**
 * Admin 画面に今の状態を送る。最新の状態が見えればいいので、速すぎるときは間引く。
 * 間引かないと、画面の描画が追いつかずにサーバー側に送信待ちが溜まり、メモリを食い続ける。
 * force：間引かずに送る（初期化・開始・停止のとき）
 */
export function broadcastAdminState(world: World, force = false): void{
    const admins = getAllAdmin();
    if(admins.length === 0 || world.map === null) return;
    const now = Date.now();
    if (!force && world.running && now - lastAdminSend < 1000 / ADMIN_MAX_PER_SEC) return;
    const ready = admins.filter((ws) => force || ws.bufferedAmount < ADMIN_MAX_BUFFERED);
    if (ready.length === 0) return;
    lastAdminSend = now;
    const admin_state: AdminStateMessage = {
        type: 'admin_state',
        running: world.running,
        map: {nx: world.map.nx, ny: world.map.ny, data: world.map.data},
        players: Array.from(world.players.values()),
        distribution: distributionGap(world),
        energy: energyDensity(world),
    }
    const data = JSON.stringify(admin_state);
    for(const ws of ready) ws.send(data);
}
export function runTick(): void{
    const world = getWorld();
    if(!isReady(world)){
        return;
    }
    world.tick += 1;
    
    for (const p of world.players.values()){
        p.lp -= world.params.player.lpDecreasePerTick;
        p.Ltime += 1;
        if(p.Ltime > p.Ltmax){
            p.Ltmax = p.Ltime;
        }
        if(p.lp <= 0){
            //生存時間の初期化
            p.Ltime = 0;

            //復活後の状態（LP・hold・向き・位置）は respawn ルールが決める
            const r = world.runtime.respawn(ruleCtx(world, world.rngs.respawn), p);
            p.lp = r.lp;
            p.hold = r.hold;
            p.dir = r.dir;
            if( r.pos !== null){
                p.pos.x = r.pos.x;
                p.pos.y = r.pos.y;
            }
        }

        

    }
    for(const p of world.players.values()){
        writePlayerLog(world, p);
    }
    writeWorldLog(world);

    //アクションの適用
    for (const p of world.players.values()){
        applyAction(p,world);
        p.selectedAction = null;
    }

    //LPをプレイヤーに配信
    for (const p of world.players.values()){
        
        const ws = getConnection(p.uid);
        if(ws === undefined) {
            continue;
        }
        const state: StateMessage = {
            type: 'state',
            you: p,
            view: View(world, p),
            sysmsg: null,
        };

        ws.send(JSON.stringify(state));
    }

    broadcastAdminState(world)
    runAfterTick();

}
