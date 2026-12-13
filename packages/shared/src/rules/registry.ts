import type { GameParams } from '../domain.js';
import {
    cone,
    densityMap,
    densityRefill,
    energyTableLookup,
    forwardLine,
    fusionTableLookup,
    mixedRefill,
    randomMap,
    randomRefill,
    randomRespawn,
    shuffledTarget,
    surround,
    densityDistribution,
} from './defaults.js';
import { idSetSyntaxError } from './idset.js';
import type { HookName, ParamSpec, ParamValues, RuleDef, RuleSelection, RuntimeConfig, RuntimeHooks } from './types.js';

/** フックごとの使えるルール一覧。新しいルールはここに足す */
export const RULES: { [H in HookName]: Record<string, RuleDef<H>> } = {
    initMap: { [randomMap.name]: randomMap, [shuffledTarget.name]: shuffledTarget, [densityMap.name]: densityMap },
    refill: { [randomRefill.name]: randomRefill, [mixedRefill.name]: mixedRefill, [densityRefill.name]: densityRefill },
    fusion: { [fusionTableLookup.name]: fusionTableLookup },
    energy: { [energyTableLookup.name]: energyTableLookup },
    respawn: { [randomRespawn.name]: randomRespawn },
    observe: { [forwardLine.name]: forwardLine, [surround.name]: surround, [cone.name]: cone },
};

export function listRules<H extends HookName>(hook: H): RuleDef<H>[] {
    return Object.values(RULES[hook]);
}

function checkParam(where: string, spec: ParamSpec, value: unknown): void {
    switch (spec.type) {
        case 'number':
        case 'integer':
            if (typeof value !== 'number' || Number.isNaN(value)) throw new Error(`${where} は数値が必要です`);
            if (spec.type === 'integer' && !Number.isInteger(value)) throw new Error(`${where} は整数が必要です`);
            if (spec.min !== undefined && value < spec.min) throw new Error(`${where} は ${spec.min} 以上です`);
            if (spec.max !== undefined && value > spec.max) throw new Error(`${where} は ${spec.max} 以下です`);
            break;
        case 'boolean':
            if (typeof value !== 'boolean') throw new Error(`${where} は true / false が必要です`);
            break;
        case 'enum':
            if (typeof value !== 'string' || !spec.options.includes(value)) throw new Error(`${where} は ${spec.options.join(' / ')} のどれかです`);
            break;
        case 'artifact':
            if (typeof value !== 'string') throw new Error(`${where} は artifact の名前が必要です`);
            break;
        case 'idSet': {
            const problem = idSetSyntaxError(value);
            if (problem !== null) throw new Error(`${where}：${problem}`);
            break;
        }
    }
}

/** 宣言されたパラメータに既定値を補い、型と範囲を確かめる（where はエラー表示用の名前） */
export function resolveParamValues(where: string, specs: Record<string, ParamSpec>, given: ParamValues = {}): ParamValues {
    for (const key of Object.keys(given)) {
        if (!(key in specs)) throw new Error(`${where} に ${key} というパラメータはありません`);
    }
    const out: ParamValues = {};
    for (const [key, spec] of Object.entries(specs)) {
        const value = key in given ? given[key] : spec.default;
        checkParam(`${where}.${key}`, spec, value);
        out[key] = value;
    }
    return out;
}

/** フックのルールのパラメータを解決する */
export function resolveParams(def: RuleDef, given: ParamValues = {}): ParamValues {
    return resolveParamValues(`${def.hook}.${def.name}`, def.params, def.migrate ? def.migrate(given) : given);
}

function build<H extends HookName>(hook: H, sel: RuleSelection): RuntimeHooks[H] {
    const def = RULES[hook][sel.rule];
    if (def === undefined) {
        throw new Error(`${hook} に ${sel.rule} というルールはありません`);
    }
    return def.create(resolveParams(def, sel.params));
}

/**
 * 実行ルールが目標にしている分布（空きマスを含む）。initMap・refill のどちらかが target を持っていればその分布、
 * emptyShare も持っていれば densityDistribution（−1 なら目標分布のまま、0 以上なら空きマスの割合を足す）。無ければ null。
 * Admin の分布のズレ、エディタのプレビュー、まとめ CSV で使う。
 */
export function effectiveTargetDistribution(config: RuntimeConfig, artifacts: Record<string, unknown>): number[] | null {
    for (const hook of ['refill', 'initMap'] as HookName[]) {
        const sel = config[hook];
        const def = sel ? RULES[hook][sel.rule] : undefined;
        if (def === undefined || !('target' in def.params)) continue;
        let params: ParamValues;
        try {
            params = resolveParams(def, sel.params);
        } catch {
            return null;
        }
        const dist = artifacts[params.target as string];
        if (!Array.isArray(dist) || Array.isArray(dist[0])) return null;
        if (typeof params.emptyShare === 'number') {
            try {
                return densityDistribution(dist as number[], params.emptyShare);
            } catch {
                return null;
            }
        }
        return dist as number[];
    }
    return null;
}

/** runtime の各ルールのパラメータを今の書き方に直す（エディタで古いルールファイルを開いたとき用） */
export function migrateRuntime(config: RuntimeConfig): RuntimeConfig {
    const out = { ...config };
    for (const hook of Object.keys(RULES) as HookName[]) {
        const sel = config[hook];
        const def = RULES[hook][sel?.rule];
        if (def?.migrate && sel.params) (out as Record<HookName, RuleSelection>)[hook] = { ...sel, params: def.migrate(sel.params) };
    }
    return out;
}

/** runtime の設定から、実際にフックに差す関数の組を作る */
export function resolveRuntime(config: RuntimeConfig): RuntimeHooks {
    return {
        initMap: build('initMap', config.initMap),
        refill: build('refill', config.refill),
        fusion: build('fusion', config.fusion),
        energy: build('energy', config.energy),
        respawn: build('respawn', config.respawn),
        observe: build('observe', config.observe),
    };
}

/**
 * Step 1 時点のサーバーと同じ挙動になる runtime 設定。
 * ルールファイル（Step 3）ができるまでは、これを GameParams から作って使う。
 */
export function defaultRuntimeConfig(params: GameParams): RuntimeConfig {
    return {
        initMap: { rule: 'randomMap', params: { blocks: '0-N' } },
        refill: { rule: 'randomRefill', params: { blocks: '0-N' } },
        fusion: { rule: 'tableLookup', params: { table: 'fusionTable' } },
        energy: { rule: 'tableLookup', params: { table: 'energyTable' } },
        respawn: { rule: 'randomRespawn', params: { resetHold: true, randomDir: false } },
        observe: { rule: 'forwardLine', params: { range: params.player.viewRange } },
    };
}
