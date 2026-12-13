/**
 * 空きマスの割合で量を調整する：ブロック同士の割合は target のまま、空きマス（0）の割合を emptyShare にした分布。
 *   0 番 = s、ブロック k = (1 − s)·p(k) / Σⱼ≥1 p(j)
 * target に 0 番（空きマス）の割合が入っていても、それは使わずにブロックの部分だけを使う。
 * マップのエネルギー密度は (1 − s)·Σ p(k)·e(k) になり、s で量だけを変えられる。
 */
export function withEmptyShare(p: readonly number[], emptyShare: number): number[] {
    const blocks = p.reduce((a, v, k) => a + (k === 0 ? 0 : v), 0);
    if (!(blocks > 0)) throw new Error('目標分布にブロック（1〜N）の割合がありません');
    return p.map((v, k) => (k === 0 ? emptyShare : ((1 - emptyShare) * v) / blocks));
}
