import { createContext, ReactNode, useEffect, useRef, useState } from "react";
import { GameClient } from "../ws/client";
import { AdminStateMessage, Player, ServerMessage } from "@game/shared";



export interface AdminContextValue{
    client: GameClient | null;
    map: {nx: number, ny: number, data: number[][]} | null;
    running: boolean;
    players: Player[] | [];
    distribution: AdminStateMessage["distribution"];
    energy: AdminStateMessage["energy"];
    /** エネルギー密度の推移（実験を開始するたびに空にする。最新の HISTORY 件まで） */
    energyHistory: number[];
}

const HISTORY = 600;

export const AdminContext = createContext<AdminContextValue | null>(null);

export function AdminProvider({ children }: { children: ReactNode}){

    const [client, setClient] = useState<GameClient | null>(null);
    const [map, setMap] = useState<{nx: number, ny: number, data: number[][]} | null>(null);
    const [running, setRunning] = useState(false);
    const [players, setPlayer] = useState<Player[] | []>([]);
    const [distribution, setDistribution] = useState<AdminStateMessage["distribution"]>(null);
    const [energy, setEnergy] = useState<AdminStateMessage["energy"]>(null);
    const [energyHistory, setEnergyHistory] = useState<number[]>([]);
    const wasRunning = useRef(false);

    useEffect(() => {
        const c = new GameClient();
        c.connect(
            (msg: ServerMessage) => {
            handleServerMessage(msg);
            },
            () => {
                c.send({type: 'admin_join'});
            }
        );

        setClient(c);

        return () => {
            c.disconnect();
        };
    }, []);

    function handleServerMessage(msg: ServerMessage) {
        if (msg.type === 'admin_state') {
            setMap(msg.map);
            setPlayer(msg.players);
            setRunning(msg.running);
            setDistribution(msg.distribution ?? null);
            setEnergy(msg.energy ?? null);
            // 開始したら推移を空にする。動いている間だけ記録する
            if (msg.running && !wasRunning.current) setEnergyHistory([]);
            wasRunning.current = msg.running;
            const d = msg.energy?.density;
            if (msg.running && d !== undefined) setEnergyHistory((h) => [...h.slice(-(HISTORY - 1)), d]);
        }
    }

    const value: AdminContextValue = {
        client,
        map,
        running,
        players,
        distribution,
        energy,
        energyHistory,
    };

    return (
        <AdminContext.Provider value={value}>
            {children}
        </AdminContext.Provider>
    )
}