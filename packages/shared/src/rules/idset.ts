/*
 * ブロックIDの集合を文字で書くための書式。
 *   "1-N"       ブロック全部（N はブロック数。N を変えても書き直さなくていい）
 *   "0-N"       空きマス（0）とブロック全部
 *   "0,3,5-20"  カンマ区切り。a-b は a から b まで
 * 空白は無視する。0 は空きマス。
 */

type Term = number | 'N';
interface Range { from: Term; to: Term }

function parseTerm(s: string, text: string): Term {
    if (s === 'N') return 'N';
    if (!/^\d+$/.test(s)) throw new Error(`"${text}" の "${s}" は ID ではありません（0 以上の整数か N）`);
    return Number(s);
}

/** 書式だけを調べて範囲の並びにする（N がいくつかは見ない） */
function parseRanges(text: string): Range[] {
    if (typeof text !== 'string') throw new Error('ID の集合は文字列で書いてください（例 "1-N"）');
    const body = text.replace(/\s+/g, '');
    if (body === '') throw new Error('ID の集合が空です（例 "1-N"）');
    return body.split(',').map((item) => {
        if (item === '') throw new Error(`"${text}" にカンマが続いています`);
        const parts = item.split('-');
        if (parts.length === 1) {
            const t = parseTerm(parts[0], text);
            return { from: t, to: t };
        }
        if (parts.length === 2) return { from: parseTerm(parts[0], text), to: parseTerm(parts[1], text) };
        throw new Error(`"${text}" の "${item}" は書き方が違います（a-b の形にしてください）`);
    });
}

/** 書式の誤り。なければ null（N に依存しない検査） */
export function idSetSyntaxError(text: unknown): string | null {
    try {
        parseRanges(text as string);
        return null;
    } catch (err) {
        return (err as Error).message;
    }
}

/** ID の集合を、小さい順・重複なしの配列にする。範囲外（0〜N の外）や空の集合はエラー */
export function expandIdSet(text: string, N: number): number[] {
    const value = (t: Term) => (t === 'N' ? N : t);
    const set = new Set<number>();
    for (const r of parseRanges(text)) {
        const a = value(r.from), b = value(r.to);
        if (a > b) throw new Error(`"${text}" の ${a}-${b} は始まりが終わりより大きいです`);
        if (b > N) throw new Error(`"${text}" に N（${N}）より大きい ID ${b} があります`);
        for (let k = a; k <= b; k++) set.add(k);
    }
    return [...set].sort((x, y) => x - y);
}
