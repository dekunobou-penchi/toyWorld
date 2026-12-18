import { WebSocketServer, type WebSocket } from 'ws';
import type { Server } from 'node:http';
import { handleMessage } from './handlers.js';
import { getUid, removeAdmin, removeConnection, removeWatcher } from './connection.js';
import { runAfterLeave } from '../game/hooks.js';



export function setupWebSocketServer(server: Server): WebSocketServer {
  const wss = new WebSocketServer({ server });

  // 接続ごとのエラー（相手が急に落ちた・送信に失敗したなど）でサーバー全体が落ちないようにする
  wss.on('error', (e) => console.error('[ws] サーバーのエラー:', e));

  wss.on('connection', (ws: WebSocket, req) => {
    // 接続ログ
    console.log("Client has connected");
    ws.on('error', (e) => console.error('[ws] 接続のエラー（この接続は閉じます）:', e.message));
    req.socket.on('error', (e) => console.error('[ws] ソケットのエラー:', e.message));

    ws.on('message', (data) => {
      try {
        handleMessage(ws, data);
      } catch (e) {
        console.error('エラー発生:', e)
      }
    });


    ws.on('close', () => {
      // 切断ログ
      console.log('Disconnected');
      const uid = getUid(ws);
      removeConnection(ws);
      if (uid !== undefined) runAfterLeave(uid);
      removeAdmin(ws);
      removeWatcher(ws);
    });
  });

  return wss;
}