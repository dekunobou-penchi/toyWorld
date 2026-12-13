import type { Player, Position, ViewCell, VisiblePlayer } from '../domain.js';
import { DIR_TO_VEC, findFreePosition, getPlayerAt, wrap } from './helpers.js';
import { expandIdSet } from './idset.js';
import { withEmptyShare } from './empty.js';
import type { InitContext, ParamValues, RuleContext, RuleDef } from './types.js';

/*
 * 今のサーバーの挙動をそのままルールにしたもの（デフォルトルール）。
 * 乱数の使い方（何回・どの順で呼ぶか）も含めて Step 1 時点と同じにしてある。
 */

function lookupTable<T>(ctx: RuleContext | InitContext, name: unknown): T {
    const table = ctx.artifacts[name as string];
    if (table === null || table === undefined) {
        throw new Error(`artifact "${String(name)}" がありません`);
    }
    return table as T;
}

/** N（ブロック数）。blockMax は N + 1 */
const blockCount = (map: { blockMax: number }) => map.blockMax - 1;

const blocksParam = { type: 'idSet', default: '1-N' } as const;

/** PR #9 の includeEmpty（true なら 0〜N）を blocks に直す */
function migrateIncludeEmpty(given: ParamValues): ParamValues {
    if (!('includeEmpty' in given)) return given;
    const { includeEmpty, ...rest } = given;
    return 'blocks' in rest ? rest : { ...rest, blocks: includeEmpty === true ? '0-N' : '1-N' };
}

/**
 * ID の集合から 1 つを同じ確率で選ぶ関数を作る（N はマップの設定から一度だけ求める）。
 * 集合が連続（lo〜hi）のときは floor(rng × 個数 + lo) で選ぶ。blocks の無かった頃と乱数の使い方も結果も同じ。
 */
function uniformPicker(blocks: string) {
    let cached: { N: number; ids: number[]; contiguous: boolean } | null = null;
    return (rng: () => number, N: number): number => {
        if (cached === null || cached.N !== N) {
            const ids = expandIdSet(blocks, N);
            cached = { N, ids, contiguous: ids[ids.length - 1] - ids[0] === ids.length - 1 };
        }
        const { ids, contiguous } = cached;
        if (contiguous) return Math.floor(rng() * ids.length + ids[0]);
        return ids[Math.floor(rng() * ids.length)];
    };
}

/** initMap：1マスずつ独立に、blocks の中から同じ確率で選ぶ */
export const randomMap: RuleDef<'initMap'> = {
    name: 'randomMap',
    hook: 'initMap',
    params: { blocks: blocksParam },
    migrate: migrateIncludeEmpty,
    create: (params) => {
        const pick = uniformPicker(params.blocks as string);
        return (ctx) => {
            const { nx, ny } = ctx.params.map;
            const N = blockCount(ctx.params.map);
            const data: number[][] = [];
            for (let y = 0; y < ny; y++) {
                const row: number[] = [];
                for (let x = 0; x < nx; x++) row.push(pick(ctx.rng, N));
                data.push(row);
            }
            return data;
        };
    },
};

/** refill：blocks の中から同じ確率で選ぶ（0 を入れると空きマスも出る） */
export const randomRefill: RuleDef<'refill'> = {
    name: 'randomRefill',
    hook: 'refill',
    params: { blocks: blocksParam },
    migrate: migrateIncludeEmpty,
    create: (params) => {
        const pick = uniformPicker(params.blocks as string);
        return (ctx) => pick(ctx.rng, blockCount(ctx.world.params.map));
    },
};

/** fusion：表を引く */
export const fusionTableLookup: RuleDef<'fusion'> = {
    name: 'tableLookup',
    hook: 'fusion',
    params: {
        table: { type: 'artifact', default: 'fusionTable', artifactType: 'table2d' },
    },
    create: (params) => (ctx, a, b) => lookupTable<number[][]>(ctx, params.table)[a][b],
};

/** energy：表を引く */
export const energyTableLookup: RuleDef<'energy'> = {
    name: 'tableLookup',
    hook: 'energy',
    params: {
        table: { type: 'artifact', default: 'energyTable', artifactType: 'table1d' },
    },
    create: (params) => (ctx, id) => lookupTable<number[]>(ctx, params.table)[id],
};

/** respawn：ランダムな空きマスに復活 */
export const randomRespawn: RuleDef<'respawn'> = {
    name: 'randomRespawn',
    hook: 'respawn',
    params: {
        resetHold: { type: 'boolean', default: true },
        randomDir: { type: 'boolean', default: false },
    },
    create: (params) => (ctx, player) => {
        const { nx, ny } = ctx.world.map;
        const pos = findFreePosition(nx, ny, ctx.world.players, ctx.rng);
        const dirs = ['N', 'E', 'S', 'W'] as const;
        const dir = params.randomDir ? dirs[Math.floor(ctx.rng() * 4)] : player.dir;
        return {
            pos,
            dir,
            hold: params.resetHold ? 0 : player.hold,
            lp: ctx.world.params.player.lpInitial,
        };
    },
};

/** observe：向いている方向の前方 range マス。他のプレイヤーがいたらそこで視界が切れる（occlusion = false なら切れない） */
export const forwardLine: RuleDef<'observe'> = {
    name: 'forwardLine',
    hook: 'observe',
    params: {
        range: { type: 'integer', default: 5, min: 1 },
        /** false にすると他のプレイヤーがいても視界が切れない（透視） */
        occlusion: { type: 'boolean', default: true },
    },
    create: (params) => (ctx, player) => {
        const range = params.range as number;
        const { nx, ny, data } = ctx.world.map;
        const { dx, dy } = DIR_TO_VEC[player.dir];
        const cells: ViewCell[] = [];
        for (let i = 1; i <= range; i++) {
            const x = wrap(player.pos.x + dx * i, nx);
            const y = wrap(player.pos.y + dy * i, ny);
            const other = getPlayerAt({ x, y }, ctx.world.players, player.uid);
            if (other !== null) {
                const visible: VisiblePlayer = { name: other.profile.name, dir: other.dir, lp: other.lp, hold: other.hold };
                cells.push({ x, y, block: data[y][x], player: visible });
                if (params.occlusion) break;
                continue;
            }
            cells.push({ x, y, block: data[y][x], player: null });
        }
        return cells;
    },
};

/*
 * ---- Step 5 で追加したルール ----
 */

/**
 * 分布 p（長さ N+1、0 番は空きマス）を total 個に割り振る。
 * 端数は小数部分が大きい ID から順に 1 個ずつ足す（同じなら ID が小さい方）。
 * 空きマスの割合が 0 のときは 0 番を端数の配り先に入れない（空きマスを扱う前と結果を同じにするため）。
 */
export function targetCounts(p: readonly number[], total: number): number[] {
    const raw = p.map((v) => v * total);
    const counts = raw.map((v) => Math.floor(v));
    let rest = total - counts.reduce((a, b) => a + b, 0);
    const ids = Array.from({ length: p.length }, (_, k) => k).filter((k) => k > 0 || p[0] > 0);
    const order = ids.sort((a, b) => (raw[b] - counts[b]) - (raw[a] - counts[a]) || a - b);
    for (let k = 0; rest > 0; k = (k + 1) % order.length, rest--) counts[order[k]]++;
    return counts;
}

/** initMap：目標分布どおりの個数のブロックを用意して、シャッフルして並べる */
export const shuffledTarget: RuleDef<'initMap'> = {
    name: 'shuffledTarget',
    hook: 'initMap',
    params: {
        target: { type: 'artifact', default: 'targetDistribution', artifactType: 'distribution' },
    },
    create: (params) => (ctx) => shuffledMap(ctx, lookupTable<number[]>(ctx, params.target)),
};

/** 分布どおりの個数を用意してシャッフルし、マップに並べる（shuffledTarget・densityMap で共通） */
function shuffledMap(ctx: InitContext, dist: readonly number[]): number[][] {
    const { nx, ny } = ctx.params.map;
    const counts = targetCounts(dist, nx * ny);
    const ids: number[] = [];
    counts.forEach((c, id) => { for (let k = 0; k < c; k++) ids.push(id); });
    for (let i = ids.length - 1; i > 0; i--) {
        const j = Math.floor(ctx.rng() * (i + 1));
        [ids[i], ids[j]] = [ids[j], ids[i]];
    }
    const data: number[][] = [];
    for (let y = 0; y < ny; y++) data.push(ids.slice(y * nx, (y + 1) * nx));
    return data;
}

/**
 * 補充で選ばれる確率：(1 − α)·p*(k) + α·d(k)（k = 0 は空きマス）
 * d(k) は不足分（目標個数 − 今の個数、負は 0）に比例した分布。不足が無いときは p* を使う。
 * 補充を呼ぶ時点で取ったマス（at）は 0 になっているが、これから埋めるマスなので数えない。
 */
export function refillProbabilities(p: readonly number[], map: readonly (readonly number[])[], alpha: number, at?: Position): number[] {
    const N = p.length - 1;
    const total = map.length * (map[0]?.length ?? 0);
    const counts = new Array(N + 1).fill(0);
    map.forEach((row, y) => row.forEach((v, x) => {
        if (at !== undefined && at.x === x && at.y === y) return;
        if (v >= 0 && v <= N) counts[v]++;
    }));
    const deficit = p.map((v, k) => Math.max(0, v * total - counts[k]));
    const D = deficit.reduce((a, b) => a + b, 0);
    return p.map((v, k) => (1 - alpha) * v + alpha * (D > 0 ? deficit[k] / D : v));
}

/** refill：目標分布と、目標に足りない分を α で混ぜた確率で選ぶ（取ったマスに出す） */
export const mixedRefill: RuleDef<'refill'> = {
    name: 'mixedRefill',
    hook: 'refill',
    params: {
        alpha: { type: 'number', default: 0.2, min: 0, max: 1, step: 0.05 },
        target: { type: 'artifact', default: 'targetDistribution', artifactType: 'distribution' },
    },
    create: (params) => (ctx, pos) => {
        const q = refillProbabilities(lookupTable<number[]>(ctx, params.target), ctx.world.map.data, params.alpha as number, pos);
        const u = ctx.rng();
        let acc = 0;
        for (let k = 0; k < q.length; k++) {
            acc += q[k];
            if (u < acc) return k;
        }
        return q.length - 1;
    },
};

/**
 * 空きマスの割合。−1（既定）なら目標分布の 0 番の割合をそのまま使う（生成ルール「空きマスの割合を足す」で決めた値を
 * initMap と refill で共有するため）。0〜0.99 を指定すると、目標分布のブロックの部分にその割合の空きマスを足して使う。
 */
const emptyShareParam = { type: 'number', default: -1, min: -1, max: 0.99 } as const;

/** densityMap・densityRefill が使う分布：emptyShare が −1 なら目標分布のまま、それ以外なら空きマスの割合を足す */
export function densityDistribution(target: readonly number[], emptyShare: number): number[] {
    if (emptyShare < 0) {
        const sum = target.reduce((a, b) => a + b, 0);
        if (!(sum > 0)) throw new Error('目標分布が空です');
        // 合計はふつう 1（ルールファイルのチェック済み）。丸めの差だけなら割り直さない
        return Math.abs(sum - 1) < 1e-9 ? [...target] : target.map((v) => v / sum);
    }
    return withEmptyShare(target, emptyShare);
}

/** initMap：ブロックは目標分布の割合、空きマスは emptyShare（−1 なら目標分布の 0 番）の割合で用意してシャッフル */
export const densityMap: RuleDef<'initMap'> = {
    name: 'densityMap',
    hook: 'initMap',
    params: {
        target: { type: 'artifact', default: 'targetDistribution', artifactType: 'distribution' },
        emptyShare: emptyShareParam,
    },
    create: (params) => (ctx) => shuffledMap(ctx, densityDistribution(lookupTable<number[]>(ctx, params.target), params.emptyShare as number)),
};

/**
 * refill：mixedRefill と同じ確率 (1 − α)·p'(k) + α·d(k) で選ぶ。p' は densityDistribution（空きマスの割合を含む分布）。
 * ただし空きマスがもう目標の個数（p'(0) × マス数、四捨五入）以上あるときは、空きマスは選ばない。
 * 空きマスは取れないので、上限が無いと補充で出た空きマスが溜まり続け、量が目標から下がっていくため。
 */
export const densityRefill: RuleDef<'refill'> = {
    name: 'densityRefill',
    hook: 'refill',
    params: {
        target: { type: 'artifact', default: 'targetDistribution', artifactType: 'distribution' },
        emptyShare: emptyShareParam,
        alpha: { type: 'number', default: 0.2, min: 0, max: 1 },
    },
    create: (params) => {
        let cache: { src: readonly number[]; dist: number[] } | null = null;
        return (ctx, pos) => {
            const src = lookupTable<number[]>(ctx, params.target);
            if (cache === null || cache.src !== src) cache = { src, dist: densityDistribution(src, params.emptyShare as number) };
            const map = ctx.world.map.data;
            const total = map.length * (map[0]?.length ?? 0);
            let empties = 0;
            map.forEach((row, y) => row.forEach((v, x) => { if (v === 0 && !(x === pos.x && y === pos.y)) empties++; }));
            const q = refillProbabilities(cache.dist, map, params.alpha as number, pos);
            if (empties >= Math.round(cache.dist[0] * total)) q[0] = 0;
            const sum = q.reduce((a, b) => a + b, 0);
            const u = ctx.rng() * sum;
            let acc = 0;
            for (let k = 0; k < q.length; k++) {
                acc += q[k];
                if (u < acc) return k;
            }
            return q.length - 1;
        };
    },
};

/** 自分から見て前に f、右に s 進んだマス */
function relative(player: Readonly<Player>, f: number, s: number, nx: number, ny: number): Position {
    const { dx, dy } = DIR_TO_VEC[player.dir];
    // 右向きのベクトルは前向きを時計回りに 90° 回したもの
    const rx = -dy;
    const ry = dx;
    return { x: wrap(player.pos.x + dx * f + rx * s, nx), y: wrap(player.pos.y + dy * f + ry * s, ny) };
}

function cellAt(ctx: RuleContext, player: Readonly<Player>, pos: Position): ViewCell {
    const other = getPlayerAt(pos, ctx.world.players, player.uid);
    const visible: VisiblePlayer | null = other === null ? null : { name: other.profile.name, dir: other.dir, lp: other.lp, hold: other.hold };
    return { x: pos.x, y: pos.y, block: ctx.world.map.data[pos.y][pos.x], player: visible };
}

/**
 * observe：自分の周り（前後左右と斜め、半径 radius）のマス。自分のマスは含まない。
 * 並びは自分から見て「前の列から後ろの列へ、各列は左から右へ」。他のプレイヤーで視界は切れない。
 */
export const surround: RuleDef<'observe'> = {
    name: 'surround',
    hook: 'observe',
    params: {
        radius: { type: 'integer', default: 1, min: 1 },
    },
    create: (params) => (ctx, player) => {
        const r = params.radius as number;
        const { nx, ny } = ctx.world.map;
        const cells: ViewCell[] = [];
        for (let f = r; f >= -r; f--) {
            for (let s = -r; s <= r; s++) {
                if (f === 0 && s === 0) continue;
                cells.push(cellAt(ctx, player, relative(player, f, s, nx, ny)));
            }
        }
        return cells;
    },
};

/**
 * observe：向いている方向に広がる扇形。前に d 進んだ列では左右 d マスまで見える（d = 1〜range）。
 * 並びは「近い列から遠い列へ、各列は左から右へ」。他のプレイヤーで視界は切れない。
 */
export const cone: RuleDef<'observe'> = {
    name: 'cone',
    hook: 'observe',
    params: {
        range: { type: 'integer', default: 3, min: 1 },
    },
    create: (params) => (ctx, player) => {
        const range = params.range as number;
        const { nx, ny } = ctx.world.map;
        const cells: ViewCell[] = [];
        for (let d = 1; d <= range; d++) {
            for (let s = -d; s <= d; s++) cells.push(cellAt(ctx, player, relative(player, d, s, nx, ny)));
        }
        return cells;
    },
};

/** マップの 1 マスあたりのエネルギー（空きマスは 0）。エネルギー密度 */
export function mapEnergyDensity(map: readonly (readonly number[])[], energy: readonly number[]): number {
    let cells = 0, sum = 0;
    for (const row of map) for (const v of row) { cells++; if (v !== 0) sum += energy[v] ?? 0; }
    return cells === 0 ? 0 : sum / cells;
}

/** 分布どおりに並んだときのエネルギー密度 Σ p(k)·e(k)（空きマスは 0） */
export function distributionEnergyDensity(dist: readonly number[], energy: readonly number[]): number {
    return dist.reduce((a, p, k) => a + (k === 0 ? 0 : p * (energy[k] ?? 0)), 0);
}
