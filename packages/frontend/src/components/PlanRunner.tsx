import { useEffect, useState } from "react";

/** /api/plans と /api/runner の中身（使うところだけ） */
interface PlanSummary {
  name: string;
  plan: { repeats: number; run: { ticks: number; agents: number }; axes: { path: string }[] };
  conditions: { index: number; values: Record<string, number | string | boolean> }[];
}

interface RunRecord {
  condition: number;
  repeat: number;
  seed: number;
  rule: { name: string; version: number };
  status: "pending" | "done";
  experiment: string | null;
  aborted: string[];
}

interface RunnerState {
  status: "idle" | "waiting_agents" | "running" | "paused" | "finished" | "stopped" | "error";
  plan: string | null;
  current: number | null;
  tick: number;
  ticks: number;
  agents: number;
  agentsRequired: number;
  pauseRequested: boolean;
  runs: RunRecord[];
  message: string | null;
}

const STATUS_LABEL: Record<RunnerState["status"], string> = {
  idle: "待機中",
  waiting_agents: "エージェント待ち",
  running: "実行中",
  paused: "一時停止",
  finished: "完了",
  stopped: "中止",
  error: "エラー",
};

const fmt = (v: unknown) => (typeof v === "number" && !Number.isInteger(v) ? String(Number(v.toPrecision(6))) : String(v));
const shortPath = (p: string) => p.split(".").pop() ?? p;

/** Admin：実験計画を選んで、1 本ずつ自動で回す */
export function PlanRunner() {
  const [plans, setPlans] = useState<PlanSummary[]>([]);
  const [selected, setSelected] = useState("");
  const [runner, setRunner] = useState<RunnerState | null>(null);
  const [message, setMessage] = useState("");

  async function refreshPlans() {
    const r = await fetch("/api/plans").then((res) => res.json()).catch(() => null);
    if (r?.ok) setPlans(r.plans);
  }
  async function refreshRunner() {
    const r = await fetch("/api/runner").then((res) => res.json()).catch(() => null);
    if (r?.ok) setRunner(r.runner);
  }
  useEffect(() => {
    refreshPlans();
    refreshRunner();
    const t = setInterval(refreshRunner, 1000);
    return () => clearInterval(t);
  }, []);

  async function post(url: string) {
    const r = await fetch(url, { method: "POST" }).then((res) => res.json());
    if (!r.ok) setMessage(String(r.message ?? r.error));
    else { setMessage(""); setRunner(r.runner); }
  }

  const active = runner?.status === "waiting_agents" || runner?.status === "running";
  // 表示・実行する計画：実行中ならその計画、そうでなければ選んだ計画（未選択なら最後に回した計画）
  const target = active ? runner!.plan ?? "" : selected || runner?.plan || "";
  const plan = plans.find((p) => p.name === target) ?? null;
  const [savedRuns, setSavedRuns] = useState<RunRecord[]>([]);
  useEffect(() => {
    if (target === "" || runner?.plan === target) return;
    fetch(`/api/plans/${encodeURIComponent(target)}`).then((res) => res.json()).then((r) => setSavedRuns(r.ok ? r.runs : [])).catch(() => setSavedRuns([]));
  }, [target, runner?.plan]);
  const isRunnerPlan = runner?.plan === target;
  const runs = isRunnerPlan ? runner?.runs ?? [] : savedRuns;
  const done = runs.filter((r) => r.status === "done").length;
  const cur = runner?.current != null ? runs[runner.current] : null;
  const condOf = (i: number) => plan?.conditions[i]?.values ?? {};

  return (
    <div>
      <h3>実験計画の実行</h3>
      <p>計画はルールエディタの「実験計画」で作ります。実行中は下の「初期化」は使えません。</p>
      <div>
        <label>計画:
          <select value={target} disabled={active} onChange={(e) => setSelected(e.target.value)}>
            <option value="">（選んでください）</option>
            {plans.map((p) => (
              <option key={p.name} value={p.name}>{p.name}（{p.conditions.length} 条件 × {p.plan.repeats}）</option>
            ))}
          </select>
        </label>
        <button onClick={() => refreshPlans()}>一覧を更新</button>
      </div>
      <div>
        <button disabled={active || target === ""} onClick={() => post(`/api/plans/${encodeURIComponent(target)}/run`)}>
          {runs.some((r) => r.status === "done") && runs.some((r) => r.status === "pending") ? "実行（続きから）" : "実行"}
        </button>
        <button disabled={!active} onClick={() => post("/api/runner/pause")}>
          {runner?.pauseRequested ? "一時停止を取り消す" : "今の実験が終わったら一時停止"}
        </button>
        <button disabled={!active} onClick={() => { if (window.confirm("今の実験をすぐ止めますか？（その実験は未実施に戻ります）")) post("/api/runner/abort"); }}>
          中止
        </button>
      </div>

      {plan && runner && (
        <div>
          <p>
            状態：<b>{isRunnerPlan ? STATUS_LABEL[runner.status] : done === runs.length && runs.length > 0 ? "完了" : done > 0 ? "途中" : "未実施"}</b>
            {isRunnerPlan && runner.pauseRequested && "（今の実験が終わったら一時停止）"}
            　進み具合：{done} / {runs.length} 本
          </p>
          {isRunnerPlan && cur && (
            <p>
              今の実験：条件 {cur.condition + 1}（
              {plan.plan.axes.map((a) => `${shortPath(a.path)} = ${fmt(condOf(cur.condition)[a.path])}`).join("、") || "軸なし"}
              ）・{cur.repeat + 1} 回目・シード {cur.seed}
              <br />
              {runner.status === "waiting_agents"
                ? `エージェント ${runner.agents} / ${runner.agentsRequired} 体（そろったら開始）`
                : `tick ${runner.tick.toLocaleString()} / ${runner.ticks.toLocaleString()}（${Math.floor((runner.tick / runner.ticks) * 100)}%）`}
            </p>
          )}
          {isRunnerPlan && runner.message && <p>{runner.message}</p>}
          <p>
            まとめ（CSV）：<a href={`/api/plans/${encodeURIComponent(plan.name)}/summary.csv`}>実験ごと</a>
            {" ／ "}<a href={`/api/plans/${encodeURIComponent(plan.name)}/summary_agents.csv`}>エージェントごと</a>
            （終わった実験の分だけ。ログから数えるので少し時間がかかることがあります）
          </p>
          <table>
            <thead>
              <tr>
                <th>#</th>
                <th>条件</th>
                {plan?.plan.axes.map((a) => <th key={a.path} title={a.path}>{shortPath(a.path)}</th>)}
                <th>回</th>
                <th>シード</th>
                <th>状態</th>
                <th>ログ</th>
              </tr>
            </thead>
            <tbody>
              {runs.map((r, i) => (
                <tr key={i} style={{ fontWeight: isRunnerPlan && i === runner.current ? 700 : 400 }}>
                  <td>{i + 1}</td>
                  <td>{r.condition + 1}</td>
                  {plan?.plan.axes.map((a) => <td key={a.path}>{fmt(condOf(r.condition)[a.path])}</td>)}
                  <td>{r.repeat + 1}</td>
                  <td>{r.seed}</td>
                  <td>{r.status === "done" ? "済み" : isRunnerPlan && i === runner.current ? STATUS_LABEL[runner.status] : "未実施"}{r.aborted.length > 0 ? `（中止 ${r.aborted.length} 回）` : ""}</td>
                  <td>{r.experiment ?? ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {message && <p>{message}</p>}
    </div>
  );
}
