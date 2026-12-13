
import type{
    Action,
    GameParams,
    MapMeta,
    Player,
    Profile,
    ViewCell,
} from './domain.js'
import type { ErrorCode, ResultCode} from './constants.js'

/** system message */
export interface SysMsg {
    code: ResultCode;
    text: string;
}

// client to server
/** Registration for participation */
export interface JoinMessage {
    type: 'join';
    profile: Profile;
    /** 再接続時　uid */
    uid?: string;
}

/** アクション選択 */
export interface ActionMessage {
    type: 'action';
    action: Action;
}



// server to client
/** 参加成功 */
export interface JoinedMessage {
    type: 'joined';
    uid: string;
    you: Player;
    map: MapMeta;
    params: GameParams;
}

/** 参加失敗 */
export interface JoinFailedMessage {
  type: 'join_failed';
  reason: 'map_not_ready' | 'full';
  text: string;
}

/** 状態更新（ティックごとに配信） */
export interface StateMessage {
  type: 'state';
  you: Player;
  view: ViewCell[];
  sysmsg: SysMsg | null;
}

/** エラー */
export interface ErrorMessage {
  type: 'error';
  code: ErrorCode;
  text: string;
  /** どのメッセージに対するエラーか（任意） */
  context?: string;
}

export interface GameStateMessage {
  type: 'game_state';
  running: boolean;
  reset?: boolean;
}

//管理者側の状態管理用インターフェース  
export interface AdminJoinMessage {
  type: 'admin_join';
}

export interface AdminStateMessage { 
  type: 'admin_state';
  running: boolean;
  map: {nx: number, ny: number, data: number[][]};
  players: Player[];
  /** 目標分布を使うルールのときだけ：目標と今の割合（長さ N+1）と、そのズレ（L1） */
  distribution?: { target: number[]; current: number[]; l1: number } | null;
  /** マップのエネルギー密度（1 マスあたりのエネルギー）と、目標分布から決まる密度（目標分布を使うルールのときだけ） */
  energy?: { density: number; target: number | null } | null;
}


/** エージェント側の起動係（run_agent.py）が、実験計画の実行係の合図を受け取るために送る */
export interface RunnerWatchMessage {
  type: 'runner_watch';
}

/** 実験計画の 1 本ぶんの情報（起動係がエージェントに環境変数で渡す） */
export interface RunInfo {
  plan: string;
  /** 条件の番号（0 から） */
  condition: number;
  /** 何回目か（0 から） */
  repeat: number;
  seed: number;
  /** 軸の場所 → この条件での値 */
  values: Record<string, number | string | boolean>;
  /** 実験名（ログのフォルダ名の一部） */
  experiment: string;
  /** 開始に必要なエージェントの数と、1 本の長さ */
  agents: number;
  ticks: number;
}

/** 次の実験を初期化して、エージェントの join を待っている（起動係はエージェントを起動し直す） */
export interface RunWaitingMessage {
  type: 'run_waiting';
  run: RunInfo;
}

/** 実験が終わった・止まった（起動係はエージェントを止める） */
export interface RunEndedMessage {
  type: 'run_ended';
  run: RunInfo;
  /** done = 最後まで回った、aborted = 中止・エージェントの切断でやり直し */
  reason: 'done' | 'aborted';
  /** 計画の状態（finished なら全部終わった） */
  status: string;
}

export type ServerMessage =
  | RunWaitingMessage
  | RunEndedMessage
  | JoinedMessage
  | JoinFailedMessage
  | StateMessage
  | ErrorMessage
  | GameStateMessage
  | AdminStateMessage

export type ClientMessage = JoinMessage | ActionMessage | AdminJoinMessage | RunnerWatchMessage;
