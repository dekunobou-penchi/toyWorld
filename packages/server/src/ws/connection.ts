import { WebSocket } from "ws";

const connectionToUid = new Map<WebSocket, string>();
const uidToConnection = new Map<string, WebSocket>();
const adminConnections = new Set<WebSocket>();
// 登録（両方に set）
export function registerConnection(ws: WebSocket, uid: string): void {
  // 同じ接続で入り直したときは、前の uid の対応を消す（残すと同じ接続に二重に送ってしまう）
  const old = connectionToUid.get(ws);
  if (old !== undefined) uidToConnection.delete(old);
  // 両方の Map に入れる
  connectionToUid.set(ws, uid); 
  uidToConnection.set(uid, ws);
}

// 削除（両方から delete）
export function removeConnection(ws: WebSocket): void {
  // ws から uid を引いて、両方から消す
  const uid = connectionToUid.get(ws);
  if(uid === undefined){
    return;
  }
  connectionToUid.delete(ws);
  uidToConnection.delete(uid);
}

// 接続 → uid
export function getUid(ws: WebSocket): string | undefined {
  // ...
  const uid = connectionToUid.get(ws);
  return uid;
}

// uid → 接続
export function getConnection(uid: string): WebSocket | undefined {
  // ...
  const ws = uidToConnection.get(uid);
  return ws;
}

export function getAllConnections(): WebSocket[] {
  return Array.from(uidToConnection.values());
}

const watcherConnections = new Set<WebSocket>();

/** 実験計画の合図を受け取る接続（エージェント側の起動係） */
export function registerWatcher(ws: WebSocket): void {
  watcherConnections.add(ws);
}
export function removeWatcher(ws: WebSocket): void {
  watcherConnections.delete(ws);
}
export function getAllWatchers(): WebSocket[] {
  return Array.from(watcherConnections.values());
}

export function registerAdmin(ws: WebSocket): void {
  adminConnections.add(ws);
} 

export function removeAdmin(ws: WebSocket): void{
  adminConnections.delete(ws);
}

export function getAllAdmin(): WebSocket[] {
  return Array.from(adminConnections.values());
}