/*
 * ゲームの進行に合わせて呼ぶ関数の登録先（実験計画の実行係などが使う）。
 * tick.ts や ws から実行係を直接 import すると循環するので、ここを間に挟む。
 */
type Hook = () => void;
type LeaveHook = (uid: string) => void;

const afterTick: Hook[] = [];
const afterJoin: Hook[] = [];
const afterLeave: LeaveHook[] = [];

export function onAfterTick(h: Hook): void { afterTick.push(h); }
export function onAfterJoin(h: Hook): void { afterJoin.push(h); }
export function onAfterLeave(h: LeaveHook): void { afterLeave.push(h); }

export function runAfterTick(): void { for (const h of afterTick) h(); }
export function runAfterJoin(): void { for (const h of afterJoin) h(); }
export function runAfterLeave(uid: string): void { for (const h of afterLeave) h(uid); }
