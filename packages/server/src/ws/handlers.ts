import { RawData } from "ws";
import {  type WebSocket } from 'ws';
import type {  ClientMessage, Player, JoinedMessage, JoinFailedMessage, ErrorMessage, StateMessage} from '@game/shared';
import { View } from '../game/view.js';
import { findFreePosition } from '@game/shared';
import { randomUUID } from 'node:crypto';
import { getWorld } from '../game/world.js';
import { ERROR_CODES } from "@game/shared";
import { registerConnection, getConnection, getUid, registerAdmin, registerWatcher } from "./connection.js";
import { transitionTurn } from "../game/transition.js";
import { runAfterJoin, runAfterWatch } from "../game/hooks.js";

// handleMessage 関数の外、import の下あたり
//const connectionToUid = new Map<WebSocket, string>();

const DEBUG = process.env.TW_DEBUG === "1";

export function handleMessage(ws: WebSocket, data: RawData): void {
        const msg = JSON.parse(data.toString()) as ClientMessage;
         if (msg.type === 'join') {
            console.log(`${msg.profile.name}`);
    
        
    
            //world情報の取得
            const world = getWorld();
            //ワールド初期化確認
            if(!world.initialized || world.params === null || world.map === null || world.rngs === null) {
              const failed: JoinFailedMessage = {
                type: 'join_failed',
                reason: 'map_not_ready',
                text: 'ゲームがまだ準備されていません',
              };
              ws.send(JSON.stringify(failed));
              return;
            }
    
            const pos = findFreePosition(world.map.nx, world.map.ny, world.players, world.rngs.spawn);
            
            if(pos === null) {
              const failed: JoinFailedMessage = {
                type: 'join_failed',
                reason: 'full',
                text: 'マップに空きがありません',
              };
              ws.send(JSON.stringify(failed));
              return;
            };
    
            
    
            // 同じ接続で入り直したときは、前のプレイヤーを消す（残すと行動しないプレイヤーが残って agent モードが止まる）
            const prevUid = getUid(ws);
            if (prevUid !== undefined) world.players.delete(prevUid);

            //uidの発行
            const uid = randomUUID();
            const player: Player = {
              uid,
              profile: msg.profile,
              pos: pos,
              dir: 'N',
              lp: world.params.player.lpInitial,
              hold: 0,
              Ltime: 0,
              Ltmax: 0,
              selectedAction: null,
            };
    
            world.players.set(uid, player);
            //connectionToUid.set(ws, uid);
            registerConnection(ws, uid); 
    
            const joined: JoinedMessage = {
              type: 'joined',
              uid,
              you: player,
              map: { nx: world.map.nx, 
                     ny: world.map.ny, 
                     blockMax: world.map.blockMax 
                    },  
              params: world.params,
            };
            ws.send(JSON.stringify(joined));
            // agent モードで動いている途中に入ったプレイヤーには、すぐ最初の状態を送る
            // （送らないと、そのプレイヤーの行動を待ったまま tick が進まなくなる）
            if (world.running && world.params.transition === 'agent') {
              const state: StateMessage = { type: 'state', you: player, view: View(world, player), sysmsg: null };
              ws.send(JSON.stringify(state));
            }
            runAfterJoin();
    
          };

          if (msg.type === 'action'){
            //const uid = connectionToUid.get(ws);
            const uid = getUid(ws);

            //joinしていないユーザーからのaction
            if(uid === undefined) {
              const err: ErrorMessage = {
                type: 'error',
                code: ERROR_CODES.not_joined,
                text: '参加していません',
              };
              ws.send(JSON.stringify(err));
              return;
            };

            const world = getWorld();
            const player = world.players.get(uid)

            //uidはあるけどplayerが見つからない
            if  (player === undefined){
              const err: ErrorMessage = {
                type: 'error',
                code: ERROR_CODES.not_joined,
                text: 'playerが見つかりません',
              };
              ws.send(JSON.stringify(err));
              return;
            }

            //選択中アクションを更新
            player.selectedAction = msg.action;
            // 行動ごとの表示は TW_DEBUG=1 のときだけ（agent モードは 1 秒に数千行になり、pnpm がメモリを食い続ける）
            if (DEBUG) console.log(`[ws] ${player.profile.name} selected: ${msg.action}`);
            transitionTurn(world);
          };

          if (msg.type === 'admin_join'){
            registerAdmin(ws);
          }

          if (msg.type === 'runner_watch'){
            registerWatcher(ws);
            runAfterWatch(ws);
          }

}