import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { runSeed, type RuleRef, type RunEndedMessage, type RunInfo, type RunWaitingMessage } from "@game/shared";
import type { WebSocket } from "ws";
import { getRule, LibraryError } from "../rules/library.js";
import { onAfterJoin, onAfterLeave, onAfterTick, onAfterWatch } from "../game/hooks.js";
import { getAllWatchers } from "../ws/connection.js";
import { startExperiment, stopExperiment } from "../game/experiment.js";
import { getWorld, initWorld } from "../game/world.js";
import { broadcastAdminState } from "../game/tick.js";
import { getPlan, type PlanEntry } from "./library.js";

/*
 * 実験計画の実行係。計画の実験を 1 本ずつ回す。
 *   初期化 → エージェントが run.agents 体 join するまで待つ → 開始 → run.ticks に達したら停止 → 次
 * 順番は「繰り返し 1 回目の全条件 → 2 回目の全条件 → …」（途中で止めても、条件が一通りそろうように）。
 * 進み具合は data/plans/<計画名>.runs.json に残すので、止めても終わった実験の続きから再開できる。
 * 同時に回せる計画は 1 つ。回している間は Admin の初期化・開始・停止は使えない。
 *
 * エージェント側の起動係（scripts/run_agent.py）には、runner_watch で登録した接続に合図を送る。
 *   run_waiting：次の実験を初期化してエージェントを待っている → 起動係はエージェントを起動し直す
 *   run_ended  ：実験が終わった・止まった → 起動係はエージェントを止める
 * 実行中にエージェントが切断したら、その実験は最初からやり直す（同じ実験で MAX_RETRIES 回まで）。
 */

const MAX_RETRIES = 3;

export interface RunRecord {
    condition: number;
    repeat: number;
    seed: number;
    rule: RuleRef;
    status: "pending" | "done";
    /** 終わった実験のログのフォルダ名 */
    experiment: string | null;
    startedAt: string | null;
    endedAt: string | null;
    /** 中止した実験のログのフォルダ名（やり直した分） */
    aborted: string[];
}

export interface RunsFile {
    plan: string;
    runs: RunRecord[];
}

export type RunnerStatus = "idle" | "waiting_agents" | "running" | "paused" | "finished" | "stopped" | "error";

export interface RunnerState {
    status: RunnerStatus;
    plan: string | null;
    /** runs の何番目を回しているか */
    current: number | null;
    /** 今の実験の tick と、必要な tick */
    tick: number;
    ticks: number;
    /** join しているエージェントの数と、必要な数 */
    agents: number;
    agentsRequired: number;
    /** 今の実験が終わったら止める */
    pauseRequested: boolean;
    runs: RunRecord[];
    message: string | null;
}

const ROOT = join(process.cwd(), "..", "..", "data", "plans");
const runsFileOf = (plan: string) => join(ROOT, `${plan}.runs.json`);

let entry: PlanEntry | null = null;
let state: RunnerState = idleState();
/** 今の実験を切断のせいでやり直した回数 */
let retries = 0;

function runInfo(run: RunRecord): RunInfo {
    return {
        plan: entry?.name ?? "",
        condition: run.condition,
        repeat: run.repeat,
        seed: run.seed,
        values: entry?.conditions[run.condition]?.values ?? {},
        experiment: `${entry?.name ?? ""}_c${run.condition + 1}_r${run.repeat + 1}`,
        agents: state.agentsRequired,
        ticks: state.ticks,
    };
}

function sendWatchers(msg: RunWaitingMessage | RunEndedMessage, only?: WebSocket): void {
    const data = JSON.stringify(msg);
    for (const ws of only ? [only] : getAllWatchers()) ws.send(data);
}

function idleState(): RunnerState {
    return { status: "idle", plan: null, current: null, tick: 0, ticks: 0, agents: 0, agentsRequired: 0, pauseRequested: false, runs: [], message: null };
}

/** 回している（エージェント待ちか実行中）なら true */
export function isRunnerActive(): boolean {
    return state.status === "waiting_agents" || state.status === "running";
}

export function getRunnerState(): RunnerState {
    const world = getWorld();
    return { ...state, tick: state.status === "running" ? world.tick : state.tick, agents: world.players.size };
}

/** 計画の進み具合（ファイルが無ければ、全部 pending で作る） */
export function loadRuns(plan: PlanEntry): RunsFile {
    const file = runsFileOf(plan.name);
    if (existsSync(file)) return JSON.parse(readFileSync(file, "utf-8")) as RunsFile;
    const runs: RunRecord[] = [];
    for (let r = 0; r < plan.plan.repeats; r++) {
        for (const c of plan.conditions) {
            const rule = getRule(c.rule).rule;
            runs.push({ condition: c.index, repeat: r, seed: runSeed(rule, r), rule: c.rule, status: "pending", experiment: null, startedAt: null, endedAt: null, aborted: [] });
        }
    }
    return { plan: plan.name, runs };
}

function saveRuns(): void {
    if (state.plan === null) return;
    writeFileSync(runsFileOf(state.plan), JSON.stringify({ plan: state.plan, runs: state.runs } satisfies RunsFile, null, 2));
}

/** 計画を回し始める（途中まで終わっていれば続きから） */
export function startPlan(name: string): RunnerState {
    if (isRunnerActive()) throw new LibraryError("locked", `計画 ${state.plan} を実行中です`);
    if (getWorld().running) throw new LibraryError("locked", "実験が動いています。Admin で停止してから実行してください");
    entry = getPlan(name);
    retries = 0;
    const runs = loadRuns(entry);
    state = {
        ...idleState(),
        plan: name,
        ticks: entry.plan.run.ticks,
        agentsRequired: entry.plan.run.agents,
        runs: runs.runs,
    };
    saveRuns();
    next();
    return getRunnerState();
}

/** 今の実験が終わったら止める（もう一度呼ぶと取り消し） */
export function requestPause(): RunnerState {
    if (isRunnerActive()) state.pauseRequested = !state.pauseRequested;
    return getRunnerState();
}

/** 今の実験をすぐ止める。その実験は「未実施」に戻す（ログは残し、aborted に記録する） */
export function abortPlan(): RunnerState {
    if (!isRunnerActive()) return getRunnerState();
    const world = getWorld();
    const run = state.current !== null ? state.runs[state.current] : null;
    if (state.status === "running") {
        stopExperiment(true);
        if (run && world.logPath !== null) run.aborted.push(basename(world.logPath));
    }
    if (run) {
        run.startedAt = null;
        sendWatchers({ type: "run_ended", run: runInfo(run), reason: "aborted", status: "stopped" });
    }
    state.status = "stopped";
    state.current = null;
    state.pauseRequested = false;
    state.message = "中止しました。もう一度「実行」を押すと、未実施の実験から続けます";
    saveRuns();
    broadcastAdminState(world, true);
    return getRunnerState();
}

/** 次の未実施の実験を初期化して、エージェントを待つ */
function next(): void {
    if (entry === null) return;
    const index = state.runs.findIndex((r) => r.status === "pending");
    if (index === -1) {
        state.status = "finished";
        state.current = null;
        state.message = `計画 ${entry.name} の実験 ${state.runs.length} 本が全部終わりました`;
        return;
    }
    if (state.pauseRequested) {
        state.status = "paused";
        state.current = null;
        state.pauseRequested = false;
        state.message = "一時停止しました。「実行」を押すと続けます";
        return;
    }
    const run = state.runs[index];
    const cond = entry.conditions[run.condition];
    try {
        const rule = getRule(run.rule).rule;
        // 初期化で players が空になる。つないでいるエージェントには reset を送って入り直してもらう
        initWorld(rule, { seed: run.seed, ref: run.rule });
        stopExperiment(true);
    } catch (err) {
        state.status = "error";
        state.message = `初期化できませんでした（${run.rule.name} v${run.rule.version}）：${(err as Error).message}`;
        return;
    }
    const world = getWorld();
    world.experimentName = runInfo(run).experiment;
    world.planRun = { plan: entry.name, condition: run.condition, repeat: run.repeat, values: cond.values, seed: run.seed };
    state.current = index;
    state.status = "waiting_agents";
    state.tick = 0;
    state.message = retries > 0 ? `エージェントが切断したので、この実験をやり直しています（${retries} 回目）` : null;
    broadcastAdminState(world, true);
    sendWatchers({ type: "run_waiting", run: runInfo(run) });
    maybeBegin();
}

/** 必要な数のエージェントがそろったら開始する */
function maybeBegin(): void {
    if (state.status !== "waiting_agents" || state.current === null) return;
    const world = getWorld();
    if (world.players.size < state.agentsRequired) return;
    const r = startExperiment();
    if (!r.ok) {
        state.status = "error";
        state.message = `開始できませんでした：${r.error}`;
        return;
    }
    const run = state.runs[state.current];
    run.startedAt = new Date().toISOString();
    state.status = "running";
    saveRuns();
}

function onTick(): void {
    if (state.status !== "running" || state.current === null) return;
    const world = getWorld();
    if (world.tick < state.ticks) return;
    const run = state.runs[state.current];
    // 入り直しの合図（reset）は次の実験を初期化したときに 1 回だけ送る
    stopExperiment(false);
    run.status = "done";
    run.endedAt = new Date().toISOString();
    run.experiment = world.logPath !== null ? basename(world.logPath) : null;
    state.tick = world.tick;
    retries = 0;
    saveRuns();
    const remaining = state.runs.some((r) => r.status === "pending");
    sendWatchers({ type: "run_ended", run: runInfo(run), reason: "done", status: remaining ? (state.pauseRequested ? "paused" : "continuing") : "finished" });
    // 次の実験を初期化するまでの間に起動係がエージェントを止めても、切断扱い（やり直し）にしない
    state.status = "waiting_agents";
    state.current = null;
    // tick の処理を終えてから次へ
    setImmediate(next);
}

/**
 * エージェント待ちの間に切断したプレイヤーは数に入れない。
 * 実行中に切断したら、その実験を最初からやり直す（ログは残して aborted に記録）。
 */
function onLeave(uid: string): void {
    const world = getWorld();
    if (!world.players.has(uid)) return;
    if (state.status === "waiting_agents") {
        world.players.delete(uid);
        broadcastAdminState(world, true);
        return;
    }
    if (state.status !== "running" || state.current === null) return;
    const run = state.runs[state.current];
    stopExperiment(true);
    if (world.logPath !== null) run.aborted.push(basename(world.logPath));
    run.startedAt = null;
    saveRuns();
    sendWatchers({ type: "run_ended", run: runInfo(run), reason: "aborted", status: "retrying" });
    retries += 1;
    if (retries > MAX_RETRIES) {
        state.status = "error";
        state.current = null;
        state.message = `エージェントの切断が続いたので止めました（同じ実験で ${MAX_RETRIES} 回やり直しました）。エージェントを確かめてから「実行」を押してください`;
        retries = 0;
        broadcastAdminState(world, true);
        return;
    }
    setImmediate(next);
}

/** 起動係が後からつないだとき、今エージェントを待っている実験があれば知らせる */
function onWatch(ws: WebSocket): void {
    if (state.status === "waiting_agents" && state.current !== null) {
        sendWatchers({ type: "run_waiting", run: runInfo(state.runs[state.current]) }, ws);
    }
}

onAfterTick(onTick);
onAfterJoin(maybeBegin);
onAfterLeave(onLeave);
onAfterWatch(onWatch);
