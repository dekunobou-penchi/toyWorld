import { createReadStream, existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { distributionEnergyDensity, effectiveTargetDistribution, type Player, type RuleFile } from "@game/shared";
import { getPlan } from "./library.js";
import { loadRuns } from "./runner.js";

/*
 * 計画のまとめ：実験 1 本を 1 行にした表（CSV）。
 * サーバーのログ（data/experiments/<実験>/）から、その場で数える。
 *
 * 実験ごと（summary.csv）
 *   run, condition, repeat, seed, <軸の値>..., status, experiment, ticks, agents,
 *   deaths, mean_lifetime, max_lifetime, mean_lp, eat, get, fusion（エージェントの平均）,
 *   map_energy_mean / sd / min / max（マップの 1 マスあたりのエネルギーの平均・標準偏差・最小・最大）,
 *   map_energy_target（目標分布から決まるエネルギー密度）, empty_share_mean（空きマスの割合の平均）,
 *   l1_mean（目標分布とのズレの平均。目標分布を使うルールのときだけ）
 * エージェントごと（summary_agents.csv）
 *   run, condition, repeat, seed, <軸の値>..., experiment, agent, deaths, mean_lifetime, max_lifetime, mean_lp, eat, get, fusion
 */

const EXP_ROOT = join(process.cwd(), "..", "..", "data", "experiments");

interface AgentStats {
    name: string;
    deaths: number;
    lifetimes: number[];
    maxLifetime: number;
    lpSum: number;
    ticks: number;
    actions: Record<string, number>;
}

interface RunStats {
    ticks: number;
    agents: AgentStats[];
    mapEnergyMean: number | null;
    mapEnergySd: number | null;
    mapEnergyMin: number | null;
    mapEnergyMax: number | null;
    /** 目標分布から決まるエネルギー密度（目標分布を使うルールのときだけ） */
    mapEnergyTarget: number | null;
    emptyShareMean: number | null;
    l1Mean: number | null;
}

function targetOf(rule: RuleFile): number[] | null {
    // 空きマスの割合（densityRefill などの emptyShare）も含めた目標
    const artifacts = Object.fromEntries(Object.entries(rule.artifacts).map(([k, a]) => [k, a.baked]));
    return effectiveTargetDistribution(rule.runtime, artifacts);
}

async function* lines(file: string): AsyncGenerator<string> {
    if (!existsSync(file)) return;
    const rl = createInterface({ input: createReadStream(file, "utf-8"), crlfDelay: Infinity });
    for await (const line of rl) if (line.trim() !== "") yield line;
}

/** 1 本の実験のログから数える */
export async function runStats(experiment: string): Promise<RunStats | null> {
    const dir = join(EXP_ROOT, experiment);
    if (!existsSync(join(dir, "meta.json"))) return null;
    const meta = JSON.parse(readFileSync(join(dir, "meta.json"), "utf-8")) as { ruleFile: RuleFile; energyTable: number[] | null };
    const energy = meta.energyTable ?? (meta.ruleFile.artifacts.energyTable?.baked as number[] | undefined) ?? [];
    const target = targetOf(meta.ruleFile);
    const N = meta.ruleFile.constants.N;

    const agents = new Map<string, AgentStats>();
    const prevLtime = new Map<string, number>();
    let ticks = 0, energySum = 0, energySq = 0, energyMin = Infinity, energyMax = -Infinity, emptySum = 0, l1Sum = 0;
    for await (const line of lines(join(dir, "world.jsonl"))) {
        const w = JSON.parse(line) as { map: { data: number[][] }; players: Player[] };
        ticks++;
        const counts = new Array(N + 1).fill(0);
        let cells = 0, e = 0;
        for (const row of w.map.data) for (const v of row) { cells++; e += v === 0 ? 0 : energy[v] ?? 0; if (v >= 0 && v <= N) counts[v]++; }
        const d = e / cells;
        energySum += d;
        energySq += d * d;
        energyMin = Math.min(energyMin, d);
        energyMax = Math.max(energyMax, d);
        emptySum += counts[0] / cells;
        if (target) l1Sum += target.reduce((a, p, k) => a + Math.abs(p - counts[k] / cells), 0);
        for (const p of w.players) {
            let a = agents.get(p.uid);
            if (!a) {
                a = { name: p.profile.name, deaths: 0, lifetimes: [], maxLifetime: 0, lpSum: 0, ticks: 0, actions: {} };
                agents.set(p.uid, a);
            }
            // 生存時間（Ltime）が 0 に戻ったら死んで復活した。その直前の Ltime が寿命
            const prev = prevLtime.get(p.uid);
            if (prev !== undefined && prev > 0 && p.Ltime === 0) { a.deaths++; a.lifetimes.push(prev); }
            prevLtime.set(p.uid, p.Ltime);
            a.maxLifetime = Math.max(a.maxLifetime, p.Ltmax);
            a.lpSum += p.lp;
            a.ticks++;
        }
    }
    // 行動の回数は player_<uid>.jsonl から
    for (const f of readdirSync(dir)) {
        const m = /^player_(.+)\.jsonl$/.exec(f);
        if (!m) continue;
        const a = agents.get(m[1]);
        if (!a) continue;
        for await (const line of lines(join(dir, f))) {
            const act = (JSON.parse(line) as { action: string | null }).action;
            if (act) a.actions[act] = (a.actions[act] ?? 0) + 1;
        }
    }
    return {
        ticks,
        agents: [...agents.values()],
        mapEnergyMean: ticks ? energySum / ticks : null,
        mapEnergySd: ticks ? Math.sqrt(Math.max(0, energySq / ticks - (energySum / ticks) ** 2)) : null,
        mapEnergyMin: ticks ? energyMin : null,
        mapEnergyMax: ticks ? energyMax : null,
        mapEnergyTarget: target ? distributionEnergyDensity(target, energy) : null,
        emptyShareMean: ticks ? emptySum / ticks : null,
        l1Mean: ticks && target ? l1Sum / ticks : null,
    };
}

function csvCell(v: unknown): string {
    if (v === null || v === undefined) return "";
    if (typeof v === "number") return Number.isInteger(v) ? String(v) : String(Number(v.toPrecision(8)));
    const s = String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
const csv = (rows: unknown[][]) => rows.map((r) => r.map(csvCell).join(",")).join("\n") + "\n";
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

function agentNumbers(a: AgentStats): (number | null)[] {
    return [a.deaths, mean(a.lifetimes), a.maxLifetime, a.ticks ? a.lpSum / a.ticks : null, a.actions.eat ?? 0, a.actions.get ?? 0, a.actions.fusion ?? 0];
}
const AGENT_COLUMNS = ["deaths", "mean_lifetime", "max_lifetime", "mean_lp", "eat", "get", "fusion"];

/** 計画のまとめ（実験ごと・エージェントごとの 2 つの CSV） */
export async function planSummary(name: string): Promise<{ runs: string; agents: string }> {
    const entry = getPlan(name);
    const runs = loadRuns(entry).runs;
    const axes = entry.plan.axes.map((a) => a.path);
    const head = ["run", "condition", "repeat", "seed", ...axes];
    const runRows: unknown[][] = [[...head, "status", "experiment", "ticks", "agents", ...AGENT_COLUMNS, "map_energy_mean", "map_energy_sd", "map_energy_min", "map_energy_max", "map_energy_target", "empty_share_mean", "l1_mean"]];
    const agentRows: unknown[][] = [[...head, "experiment", "agent", ...AGENT_COLUMNS]];
    for (const [i, r] of runs.entries()) {
        const values = entry.conditions[r.condition]?.values ?? {};
        const base = [i + 1, r.condition + 1, r.repeat + 1, r.seed, ...axes.map((a) => values[a])];
        const s = r.status === "done" && r.experiment ? await runStats(r.experiment) : null;
        if (s === null) {
            runRows.push([...base, r.status, r.experiment]);
            continue;
        }
        // エージェントの平均（複数体のとき）
        const per = s.agents.map(agentNumbers);
        const avg = AGENT_COLUMNS.map((_, k) => mean(per.map((p) => p[k]).filter((v): v is number => v !== null)));
        runRows.push([...base, r.status, r.experiment, s.ticks, s.agents.length, ...avg, s.mapEnergyMean, s.mapEnergySd, s.mapEnergyMin, s.mapEnergyMax, s.mapEnergyTarget, s.emptyShareMean, s.l1Mean]);
        s.agents.forEach((a, k) => agentRows.push([...base, r.experiment, a.name, ...per[k]]));
    }
    return { runs: csv(runRows), agents: csv(agentRows) };
}
