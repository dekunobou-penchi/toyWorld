/*
 * ゲームの進行に合わせて呼ぶ関数の登録先（実験計画の実行係などが使う）。
 * tick.ts や ws から実行係を直接 import すると循環するので、ここを間に挟む。
 */
import type { WebSocket } from 'ws';

type Hook = () => void;
type LeaveHook = (uid: string) => void;
type WatchHook = (ws: WebSocket) => void;

const afterTick: Hook[] = [];
const afterJoin: Hook[] = [];
const afterLeave: LeaveHook[] = [];
const afterWatch: WatchHook[] = [];

export function onAfterTick(h: Hook): void { afterTick.push(h); }
export function onAfterJoin(h: Hook): void { afterJoin.push(h); }
export function onAfterLeave(h: LeaveHook): void { afterLeave.push(h); }
/** 起動係が runner_watch で登録したとき（今エージェントを待っている実験があれば知らせる） */
export function onAfterWatch(h: WatchHook): void { afterWatch.push(h); }

export function runAfterTick(): void { for (const h of afterTick) h(); }
export function runAfterJoin(): void { for (const h of afterJoin) h(); }
export function runAfterLeave(uid: string): void { for (const h of afterLeave) h(uid); }
export function runAfterWatch(ws: WebSocket): void { for (const h of afterWatch) h(ws); }
