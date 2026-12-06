/*
 * 実験計画：元のルールの一部のパラメータを振って、条件ごとのルールファイルを作る。
 *
 *   base     元のルール（ライブラリの名前と版）
 *   axes     振るパラメータ（ルールファイルの中の場所）と値の並び
 *   combine  軸が複数のとき：product = 全部の組み合わせ、zip = 同じ番目どうしを組にする
 *   repeats  同じ条件を何回やるか（r 回目のシード = ルールの seed + r）
 *   run      1 本の実験の長さ（tick）と、開始に必要なエージェントの数
 *
 * パラメータの場所はドットと [番号] で書く。例：
 *   constants.lpDecreasePerTick
 *   runtime.refill.params.alpha
 *   artifacts.targetDistribution.pipeline[0].params.lambda
 */
import { GEN_RULES } from './rules/generators.js';
import { RULES } from './rules/registry.js';
import type { HookName, ParamSpec } from './rules/types.js';
import { bakeArtifact, checkRuleFile, type RuleFile, type RuleRef } from './rulefile.js';
import type { ArtifactValue } from './rules/generators.js';

export type PlanValue = number | string | boolean;

export interface PlanAxis {
    path: string;
    values: PlanValue[];
}

export interface ExperimentPlan {
    format: 'toyworld-plan';
    version: 1;
    base: RuleRef;
    axes: PlanAxis[];
    combine: 'product' | 'zip';
    repeats: number;
    run: {
        /** この tick 数に達したら 1 本の実験を終える */
        ticks: number;
        /** この数のエージェントが join したら開始する */
        agents: number;
    };
}

/** 計画から作った 1 つの条件 */
export interface PlanCondition {
    /** 0 から数える */
    index: number;
    /** 軸の場所 → この条件での値 */
    values: Record<string, PlanValue>;
    rule: RuleFile;
    errors: string[];
}

/** r 回目（0 から）の実験のシード */
export function runSeed(rule: RuleFile, repeat: number): number {
    return rule.constants.seed + repeat;
}

/** 条件のルールをライブラリに保存するときの名前（例 lambda-sweep-c03） */
export function conditionRuleName(planName: string, index: number, count: number): string {
    return `${planName}-c${String(index + 1).padStart(String(count).length, '0')}`;
}

type Token = string | number;

/** "a.b[0].c" → ["a", "b", 0, "c"] */
export function parsePath(path: string): Token[] {
    if (typeof path !== 'string' || path.trim() === '') throw new Error('パラメータの場所が空です');
    const tokens: Token[] = [];
    for (const part of path.split('.')) {
        const m = /^([A-Za-z_][A-Za-z0-9_]*)((?:\[\d+\])*)$/.exec(part);
        if (m === null) throw new Error(`"${path}" の "${part}" は場所の書き方が違います`);
        tokens.push(m[1]);
        for (const idx of m[2].match(/\d+/g) ?? []) tokens.push(Number(idx));
    }
    return tokens;
}

export function getAtPath(obj: unknown, path: string): unknown {
    let cur: unknown = obj;
    for (const t of parsePath(path)) {
        if (cur === null || typeof cur !== 'object') return undefined;
        cur = (cur as Record<string | number, unknown>)[t];
    }
    return cur;
}

/** 場所に値を入れる。最後の params だけは無ければ作る（既定値のままのパラメータを振れるように） */
export function setAtPath(obj: unknown, path: string, value: PlanValue): void {
    const tokens = parsePath(path);
    let cur = obj as Record<string | number, unknown>;
    for (let i = 0; i < tokens.length - 1; i++) {
        const t = tokens[i];
        let next = cur[t];
        if (next === undefined && t === 'params' && i === tokens.length - 2) {
            next = {};
            cur[t] = next;
        }
        if (next === null || typeof next !== 'object') {
            throw new Error(`"${path}" はルールファイルにありません（${tokens.slice(0, i + 1).join('.')} が見つかりません）`);
        }
        cur = next as Record<string | number, unknown>;
    }
    cur[tokens[tokens.length - 1]] = value;
}

/** 振れるパラメータの候補 */
export interface PlanPathOption {
    path: string;
    /** 今の値（未指定なら既定値） */
    value: PlanValue;
    type: 'number' | 'integer' | 'boolean' | 'string';
}

function specType(spec: ParamSpec): PlanPathOption['type'] {
    if (spec.type === 'number') return 'number';
    if (spec.type === 'integer') return 'integer';
    if (spec.type === 'boolean') return 'boolean';
    return 'string';
}

/** ルールファイルの中で振れるパラメータの一覧（エディタの選択肢） */
export function planPathOptions(rule: RuleFile): PlanPathOption[] {
    const out: PlanPathOption[] = [];
    const c = rule.constants;
    out.push({ path: 'constants.nx', value: c.nx, type: 'integer' });
    out.push({ path: 'constants.ny', value: c.ny, type: 'integer' });
    out.push({ path: 'constants.N', value: c.N, type: 'integer' });
    out.push({ path: 'constants.lpInitial', value: c.lpInitial, type: 'number' });
    out.push({ path: 'constants.lpDecreasePerTick', value: c.lpDecreasePerTick, type: 'number' });
    out.push({ path: 'operation.actionsPerTick', value: rule.operation.actionsPerTick, type: 'integer' });
    for (const [name, spec] of Object.entries(rule.artifacts)) {
        if (spec.pipeline.length === 0) continue;
        out.push({ path: `artifacts.${name}.seed`, value: spec.seed ?? 0, type: 'integer' });
        spec.pipeline.forEach((step, i) => {
            const def = GEN_RULES[step.rule];
            if (!def) return;
            for (const [key, ps] of Object.entries(def.params)) {
                out.push({ path: `artifacts.${name}.pipeline[${i}].params.${key}`, value: (step.params?.[key] ?? ps.default) as PlanValue, type: specType(ps) });
            }
        });
    }
    for (const hook of Object.keys(RULES) as HookName[]) {
        const sel = rule.runtime[hook];
        const def = sel ? RULES[hook][sel.rule] : undefined;
        if (!def) continue;
        for (const [key, ps] of Object.entries(def.params)) {
            out.push({ path: `runtime.${hook}.params.${key}`, value: (sel.params?.[key] ?? ps.default) as PlanValue, type: specType(ps) });
        }
    }
    return out;
}

/** "0.1, 0.05, 0.02" のような文字を値の並びにする（数・true/false・それ以外は文字） */
export function parseValueList(text: string): PlanValue[] {
    return text.split(',').map((s) => s.trim()).filter((s) => s !== '').map((s) => {
        if (s === 'true') return true;
        if (s === 'false') return false;
        const n = Number(s);
        return Number.isFinite(n) ? n : s.replace(/^"(.*)"$/, '$1');
    });
}

/** from から to まで steps 個を等間隔に（整数なら丸める） */
export function linearValues(from: number, to: number, steps: number, integer = false): number[] {
    if (!Number.isInteger(steps) || steps < 1) throw new Error('個数は 1 以上の整数です');
    if (steps === 1) return [integer ? Math.round(from) : from];
    return Array.from({ length: steps }, (_, i) => {
        const v = from + ((to - from) * i) / (steps - 1);
        return integer ? Math.round(v) : Number(v.toPrecision(12));
    });
}

/** 計画そのものの誤り（元のルールに依存しないもの） */
export function checkPlan(x: unknown): string[] {
    const errors: string[] = [];
    const p = x as ExperimentPlan;
    if (typeof p !== 'object' || p === null) return ['計画がオブジェクトではありません'];
    if (p.format !== 'toyworld-plan') errors.push('format が "toyworld-plan" ではありません');
    if (p.version !== 1) errors.push('version が 1 ではありません');
    if (!p.base || typeof p.base.name !== 'string' || !Number.isInteger(p.base.version)) errors.push('元のルール（base）の名前と版が必要です');
    if (!Array.isArray(p.axes)) errors.push('axes は配列です');
    else {
        const seen = new Set<string>();
        p.axes.forEach((a, i) => {
            try { parsePath(a.path); } catch (err) { errors.push(`軸 ${i + 1}：${(err as Error).message}`); }
            if (seen.has(a.path)) errors.push(`軸 ${i + 1}：${a.path} が重なっています`);
            seen.add(a.path);
            if (!Array.isArray(a.values) || a.values.length === 0) errors.push(`軸 ${i + 1}：値が 1 つもありません`);
        });
        if (p.combine === 'zip' && p.axes.length > 1 && new Set(p.axes.map((a) => a.values?.length)).size > 1) {
            errors.push('「同じ番目どうし」で組にするときは、全部の軸の値の数をそろえてください');
        }
    }
    if (p.combine !== 'product' && p.combine !== 'zip') errors.push('combine は product か zip です');
    if (!Number.isInteger(p.repeats) || p.repeats < 1) errors.push('繰り返し回数は 1 以上の整数です');
    if (!p.run || !Number.isInteger(p.run.ticks) || p.run.ticks < 1) errors.push('実験の長さ（tick）は 1 以上の整数です');
    if (!p.run || !Number.isInteger(p.run.agents) || p.run.agents < 1) errors.push('エージェントの数は 1 以上の整数です');
    return errors;
}

/** 軸の値の組を並べる */
function combinations(plan: ExperimentPlan): Record<string, PlanValue>[] {
    if (plan.axes.length === 0) return [{}];
    if (plan.combine === 'zip') {
        return plan.axes[0].values.map((_, i) => Object.fromEntries(plan.axes.map((a) => [a.path, a.values[i]])));
    }
    let out: Record<string, PlanValue>[] = [{}];
    for (const a of plan.axes) out = out.flatMap((combo) => a.values.map((v) => ({ ...combo, [a.path]: v })));
    return out;
}

/**
 * 計画を条件ごとのルールファイルに展開する。
 * 生成ルールのパラメータや N を変えた条件は、パイプラインのある artifact を上から順に作り直す。
 */
export function expandPlan(plan: ExperimentPlan, base: RuleFile): PlanCondition[] {
    return combinations(plan).map((values, index) => {
        const rule = JSON.parse(JSON.stringify(base)) as RuleFile;
        const errors: string[] = [];
        let rebake = false;
        for (const [path, v] of Object.entries(values)) {
            try {
                setAtPath(rule, path, v);
                if (path.startsWith('artifacts.') || path === 'constants.N') rebake = true;
            } catch (err) {
                errors.push((err as Error).message);
            }
        }
        if (rebake && errors.length === 0) {
            const done: Record<string, ArtifactValue> = {};
            for (const [name, spec] of Object.entries(rule.artifacts)) {
                if (spec.pipeline.length === 0 && 'constants.N' in values && rule.constants.N !== base.constants.N) {
                    errors.push(`artifacts.${name} はパイプラインが無いので、N を変えても作り直せません（エディタで生成ルールから作ってください）`);
                    continue;
                }
                if (spec.pipeline.length > 0) {
                    try {
                        spec.baked = bakeArtifact(spec, rule.constants.N, done);
                    } catch (err) {
                        errors.push(`artifacts.${name}：${(err as Error).message}`);
                    }
                }
                done[name] = spec.baked;
            }
        }
        if (errors.length === 0) errors.push(...checkRuleFile(rule).errors);
        return { index, values, rule, errors };
    });
}
