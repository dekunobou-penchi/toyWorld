import type { GameParams, TransitionMode } from './domain.js';
import { createRng } from './rng.js';
import { GEN_RULES, type ArtifactType, type ArtifactValue } from './rules/generators.js';
import { expandIdSet } from './rules/idset.js';
import { defaultRuntimeConfig, resolveParamValues, resolveParams, resolveRuntime, RULES } from './rules/registry.js';
import type { HookName, RuleSelection, RuntimeConfig } from './rules/types.js';

/*
 * ルールファイル：世界の法則と実験の回し方を 1 つにまとめた JSON。
 * constants（複数の場所で使う世界の性質）/ operation（回し方）/ artifacts（生成ルールで作るデータ）/ runtime（フックに差すルール）
 */

export interface RuleConstants {
    nx: number;
    ny: number;
    /** ブロックの種類数 */
    N: number;
    lpInitial: number;
    lpDecreasePerTick: number;
    seed: number;
}

export interface RuleOperation {
    tickIntervalSec: number;
    actionsPerTick: number;
    reconnectTimeoutSec: number;
    transition: TransitionMode;
}

export type Table1D = number[];
export type Table2D = number[][];

export interface ArtifactSpec {
    /** レシピ：生成ルールを上から順に適用する。空なら baked をそのまま使う（手で作った表など） */
    pipeline: RuleSelection[];
    /** パイプラインで使う乱数のシード。実験のシード（constants.seed）とは別なので、実験のシードを変えても表は変わらない */
    seed?: number;
    /** 手修正：パイプラインの結果に上書きする差分。1次元表は "ID"、2次元表は "A,B" をキーにする */
    overrides?: Record<string, number>;
    /** 結果。サーバーはこれを使う */
    baked: Table1D | Table2D;
}

/** レシピ（パイプライン＋シード＋手修正）から結果を作る。おかしなところがあれば例外を投げる */
export function bakeArtifact(
    spec: Pick<ArtifactSpec, 'pipeline' | 'seed' | 'overrides'>,
    N: number,
    /** 自分より前にある artifact の結果（fromEnergy などが参照する） */
    others: Record<string, ArtifactValue> = {},
): ArtifactValue {
    if (spec.pipeline.length === 0) throw new Error('パイプラインが空です');
    const rng = createRng(spec.seed ?? 0);
    let value: ArtifactValue | null = null;
    let type: ArtifactType | null = null;
    spec.pipeline.forEach((step, i) => {
        const def = GEN_RULES[step.rule];
        if (def === undefined) throw new Error(`${i + 1} 番目：${step.rule} という生成ルールはありません`);
        if (def.input !== type) {
            throw new Error(i === 0
                ? `${i + 1} 番目：${def.name} は加工ルールなので先頭には置けません`
                : `${i + 1} 番目：${def.name} は ${def.input ?? '生成'} を受け取るルールですが、前の段は ${type} を出します`);
        }
        const params = resolveParamValues(`${i + 1} 番目の ${def.name}`, def.params, step.params);
        value = def.apply(value, params, { N, rng, artifacts: others });
        type = def.output;
    });
    const out = JSON.parse(JSON.stringify(value)) as ArtifactValue;
    for (const [key, v] of Object.entries(spec.overrides ?? {})) {
        if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`overrides の ${key} が数値ではありません`);
        if (type === 'table1d' || type === 'distribution') {
            const id = Number(key);
            // 分布だけは 0 番（空きマスの割合）も直せる
            const min = type === 'distribution' ? 0 : 1;
            if (!Number.isInteger(id) || id < min || id > N) throw new Error(`overrides のキー ${key} は ${min}〜${N} の ID です`);
            (out as number[])[id] = v;
        } else {
            const [a, b] = key.split(',').map(Number);
            if (![a, b].every((x) => Number.isInteger(x) && x >= 1 && x <= N)) throw new Error(`overrides のキー ${key} は "A,B"（1〜${N}）です`);
            (out as number[][])[a][b] = v;
        }
    }
    return out;
}

/**
 * 作り直した artifact と baked がほぼ同じか。Math.exp などの結果は Node（サーバー・make_rule.ts）とブラウザ（エディタ）で
 * 最後の桁が違うことがあるので、ぴったり一致ではなく、ごく小さな差（相対 1e-12）までは同じとみなす。
 */
function nearlySame(a: unknown, b: unknown): boolean {
    if (typeof a === 'number' && typeof b === 'number') {
        return a === b || Math.abs(a - b) <= 1e-12 * Math.max(1, Math.abs(a), Math.abs(b));
    }
    if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => nearlySame(v, b[i]));
    return false;
}

/** レシピから artifact を作る（結果を焼き込んだもの） */
export function makeArtifact(
    pipeline: RuleSelection[],
    seed: number,
    N: number,
    overrides?: Record<string, number>,
    others: Record<string, ArtifactValue> = {},
): ArtifactSpec {
    const spec: ArtifactSpec = { pipeline, seed, baked: [] };
    if (overrides && Object.keys(overrides).length > 0) spec.overrides = overrides;
    spec.baked = bakeArtifact(spec, N, others);
    return spec;
}

/** artifact の形が型どおりかを調べる。問題があればその説明、なければ null */
export function artifactShapeError(type: ArtifactType, value: unknown, N: number): string | null {
    const size = tableSize(N);
    const isNumArr = (v: unknown): v is number[] => Array.isArray(v) && v.every((x) => typeof x === 'number' && Number.isFinite(x));
    if (type === 'table2d') {
        const ok = Array.isArray(value) && value.length === size && value.every((r) => isNumArr(r) && r.length === size);
        return ok ? null : `${size} × ${size} の数値の表が必要です（N = ${N}）`;
    }
    if (!isNumArr(value) || value.length !== size) return `長さ ${size} の数値の配列が必要です（N = ${N}）`;
    if (type === 'distribution') {
        if (value.some((v) => v < 0)) return '割合に負の値があります';
        const sum = value.reduce((x, y) => x + y, 0);
        if (Math.abs(sum - 1) > 1e-6) return `割合の合計が 1 ではありません（${sum}）`;
    }
    return null;
}

export interface RuleFile {
    format: 'toyworld-rules';
    version: 1;
    constants: RuleConstants;
    operation: RuleOperation;
    artifacts: Record<string, ArtifactSpec>;
    runtime: RuntimeConfig;
}

/** ライブラリ上の場所 */
export interface RuleRef {
    name: string;
    version: number;
}

/*
 * ブロックIDの範囲。
 * ID 0 は「空」で、ブロックは 1〜N。表は ID をそのまま添字にするので長さ N+1。
 * エネルギー表・融合表の 0 番は使わない。分布の 0 番は空きマスの割合（0 でもよい）。
 */
export function blockRange(N: number): { min: number; max: number } {
    return { min: 1, max: N + 1 };
}
export function tableSize(N: number): number {
    return N + 1;
}

/** 既定のエネルギー表：エネルギー＝ブロックID */
export function defaultEnergyTable(N: number): Table1D {
    const { min, max } = blockRange(N);
    const t: Table1D = new Array(tableSize(N)).fill(0);
    for (let id = min; id < max; id++) t[id] = id;
    return t;
}

/** 既定の融合表：1〜N の中で A + B を巡回させたもの（A と B が 1 のとき 1、足すほど大きくなり N を超えると 1 に戻る） */
export function defaultFusionTable(N: number): Table2D {
    const size = tableSize(N);
    const t: Table2D = [];
    for (let a = 0; a < size; a++) {
        const row: number[] = [];
        for (let b = 0; b < size; b++) row.push(a === 0 || b === 0 ? 0 : ((a + b - 2) % N) + 1);
        t.push(row);
    }
    return t;
}

/** Admin 画面のフォームで編集できる値（エディタができるまでのつなぎ） */
export interface BasicRuleValues {
    nx: number;
    ny: number;
    N: number;
    lpInitial: number;
    lpDecreasePerTick: number;
    viewRange: number;
    seed: number;
    tickIntervalSec: number;
    actionsPerTick: number;
    reconnectTimeoutSec: number;
    transition: TransitionMode;
}

export function valuesFromParams(p: GameParams): BasicRuleValues {
    return {
        nx: p.map.nx,
        ny: p.map.ny,
        N: p.map.blockMax - p.map.blockMin,
        lpInitial: p.player.lpInitial,
        lpDecreasePerTick: p.player.lpDecreasePerTick,
        viewRange: p.player.viewRange,
        seed: p.seed,
        tickIntervalSec: p.tickIntervalSec,
        actionsPerTick: p.actionsPerTick,
        reconnectTimeoutSec: p.reconnectTimeoutSec,
        transition: p.transition,
    };
}

/** フォームの値から、既定の表・既定のルールを使ったルールファイルを作る */
export function ruleFileFromValues(v: BasicRuleValues): RuleFile {
    const constants: RuleConstants = {
        nx: v.nx, ny: v.ny, N: v.N, lpInitial: v.lpInitial, lpDecreasePerTick: v.lpDecreasePerTick, seed: v.seed,
    };
    const params = paramsFrom(constants, {
        tickIntervalSec: v.tickIntervalSec, actionsPerTick: v.actionsPerTick,
        reconnectTimeoutSec: v.reconnectTimeoutSec, transition: v.transition,
    }, v.viewRange);
    return {
        format: 'toyworld-rules',
        version: 1,
        constants,
        operation: {
            tickIntervalSec: v.tickIntervalSec,
            actionsPerTick: v.actionsPerTick,
            reconnectTimeoutSec: v.reconnectTimeoutSec,
            transition: v.transition,
        },
        artifacts: {
            energyTable: { pipeline: [], baked: defaultEnergyTable(v.N) },
            fusionTable: { pipeline: [], baked: defaultFusionTable(v.N) },
        },
        runtime: defaultRuntimeConfig(params),
    };
}

/**
 * 旧形式の params からルールファイルを作る（過去の実験の再現用）。
 * 空きマスを出せるようになる前と同じ挙動にするため、blocks は既定の "1-N"（空きマスなし）にする。
 */
export function ruleFileFromParams(p: GameParams): RuleFile {
    const rule = ruleFileFromValues(valuesFromParams(p));
    rule.runtime.initMap = { rule: 'randomMap' };
    rule.runtime.refill = { rule: 'randomRefill' };
    return rule;
}

function paramsFrom(c: RuleConstants, o: RuleOperation, viewRange: number): GameParams {
    const { min, max } = blockRange(c.N);
    return {
        tickIntervalSec: o.tickIntervalSec,
        actionsPerTick: o.actionsPerTick,
        reconnectTimeoutSec: o.reconnectTimeoutSec,
        map: { nx: c.nx, ny: c.ny, blockMin: min, blockMax: max },
        player: { lpInitial: c.lpInitial, lpDecreasePerTick: c.lpDecreasePerTick, viewRange },
        transition: o.transition,
        seed: c.seed,
    };
}

/**
 * ルールファイルから GameParams を作る。
 * エージェントへの joined メッセージや既存のコードは GameParams を見ているので、互換のために残す。
 */
export function gameParamsFromRuleFile(rf: RuleFile): GameParams {
    const obs = rf.runtime.observe;
    const range = typeof obs.params?.range === 'number' ? obs.params.range : 0;
    return paramsFrom(rf.constants, rf.operation, range);
}

export interface RuleFileCheck {
    errors: string[];
    warnings: string[];
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isPosInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1;
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** ルールファイルの検証。errors が 1 つでもあればライブラリに保存できない・実験に使えない */
export function checkRuleFile(x: unknown): RuleFileCheck {
    const errors: string[] = [];
    const warnings: string[] = [];
    if (!isObj(x)) return { errors: ['ルールファイルがオブジェクトではありません'], warnings };
    if (x.format !== 'toyworld-rules') errors.push('format が "toyworld-rules" ではありません');
    if (x.version !== 1) errors.push('version が 1 ではありません');

    const c = x.constants;
    let N = 0;
    if (!isObj(c)) {
        errors.push('constants がありません');
    } else {
        for (const k of ['nx', 'ny', 'N'] as const) if (!isPosInt(c[k])) errors.push(`constants.${k} は 1 以上の整数です`);
        for (const k of ['lpInitial', 'lpDecreasePerTick'] as const) if (!isNum(c[k])) errors.push(`constants.${k} は数値です`);
        if (!(typeof c.seed === 'number' && Number.isInteger(c.seed))) errors.push('constants.seed は整数です');
        if (isPosInt(c.N)) N = c.N;
    }

    const o = x.operation;
    if (!isObj(o)) {
        errors.push('operation がありません');
    } else {
        for (const k of ['tickIntervalSec', 'actionsPerTick', 'reconnectTimeoutSec'] as const) if (!isNum(o[k])) errors.push(`operation.${k} は数値です`);
        if (o.transition !== 'person' && o.transition !== 'agent') errors.push('operation.transition は person か agent です');
    }

    const a = x.artifacts;
    if (!isObj(a)) {
        errors.push('artifacts がありません');
    } else if (N > 0) {
        const size = tableSize(N);
        // 上から順に作るので、前の artifact の結果だけを参照できる
        const built: Record<string, ArtifactValue> = {};
        for (const [name, spec] of Object.entries(a)) {
            if (!isObj(spec) || !Array.isArray(spec.baked)) {
                errors.push(`artifacts.${name}.baked がありません`);
                continue;
            }
            const before = { ...built };
            built[name] = spec.baked as ArtifactValue;
            const pipeline = Array.isArray(spec.pipeline) ? spec.pipeline : [];
            if (pipeline.length === 0) {
                if (isObj(spec.overrides) && Object.keys(spec.overrides).length > 0) {
                    warnings.push(`artifacts.${name}：パイプラインが空なので overrides は使われません（baked をそのまま使います）`);
                }
                continue;
            }
            if (!(typeof spec.seed === 'number' && Number.isInteger(spec.seed))) {
                errors.push(`artifacts.${name}.seed は整数です（パイプラインの乱数に使います）`);
                continue;
            }
            try {
                const rebaked = bakeArtifact(spec as unknown as ArtifactSpec, N, before);
                // 古いルールファイルも読めるように、食い違いはエラーではなく警告にする（サーバーは baked を使う）
                if (!nearlySame(rebaked, spec.baked)) {
                    warnings.push(`artifacts.${name}：baked がレシピから作り直した結果と一致しません（手で直すなら overrides に書いてください）`);
                }
            } catch (err) {
                errors.push(`artifacts.${name}：${(err as Error).message}`);
            }
        }
        const e = a.energyTable;
        if (!isObj(e) || !Array.isArray(e.baked)) {
            errors.push('artifacts.energyTable がありません');
        } else if (e.baked.length !== size || !e.baked.every(isNum)) {
            errors.push(`energyTable は長さ ${size} の数値の配列です（N = ${N}）`);
        }
        const f = a.fusionTable;
        if (!isObj(f) || !Array.isArray(f.baked)) {
            errors.push('artifacts.fusionTable がありません');
        } else {
            const rows = f.baked as unknown[];
            const okShape = rows.length === size && rows.every((r) => Array.isArray(r) && r.length === size && r.every(isNum));
            if (!okShape) {
                errors.push(`fusionTable は ${size} × ${size} の数値の表です（N = ${N}）`);
            } else {
                const { min, max } = blockRange(N);
                const bad = (rows as number[][]).some((r, i) => i >= min && i < max && r.some((v, j) => j >= min && j < max && (!Number.isInteger(v) || v < min || v >= max)));
                if (bad) errors.push(`fusionTable の結果は ${min}〜${max - 1} のブロックIDです`);
            }
        }
    }

    const r = x.runtime;
    if (!isObj(r)) {
        errors.push('runtime がありません');
    } else {
        try {
            const config = r as unknown as RuntimeConfig;
            resolveRuntime(config);
            // ルールが参照している artifact があって、形が合っているか
            if (isObj(a) && N > 0) {
                for (const hook of Object.keys(RULES) as HookName[]) {
                    const def = RULES[hook][config[hook].rule];
                    const params = resolveParams(def, config[hook].params);
                    for (const [key, spec] of Object.entries(def.params)) {
                        if (spec.type === 'idSet') {
                            try {
                                expandIdSet(params[key] as string, N);
                            } catch (err) {
                                errors.push(`runtime.${hook}.${key}：${(err as Error).message}`);
                            }
                            continue;
                        }
                        if (spec.type !== 'artifact') continue;
                        const name = params[key] as string;
                        const art = a[name];
                        if (!isObj(art)) {
                            errors.push(`runtime.${hook}.${key}：artifacts に ${name} がありません`);
                            continue;
                        }
                        const problem = artifactShapeError(spec.artifactType, art.baked, N);
                        if (problem !== null) errors.push(`artifacts.${name}（runtime.${hook} が ${spec.artifactType} として使う）：${problem}`);
                    }
                }
            }
        } catch (err) {
            errors.push(`runtime: ${(err as Error).message}`);
        }
    }
    return { errors, warnings };
}
