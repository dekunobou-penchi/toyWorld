import { useEffect, useMemo, useState } from "react";
import {
    conditionRuleName, expandPlan, linearValues, parseValueList, planPathOptions, runSeed,
    type ExperimentPlan, type PlanValue, type RuleFile,
} from "@game/shared";
import * as api from "../api";

interface Props {
    library: api.LibrarySummary[];
    onBack: () => void;
    onRefreshLibrary: () => Promise<void>;
}

/** 編集中の軸（値は一覧か範囲で入れる） */
interface AxisDraft {
    path: string;
    mode: "list" | "range";
    list: string;
    from: string;
    to: string;
    steps: string;
}

const NAME_RE = /^[A-Za-z0-9_-]{1,56}$/;

function axisValues(a: AxisDraft, integer: boolean): { values: PlanValue[]; error: string | null } {
    try {
        if (a.mode === "list") {
            const values = parseValueList(a.list);
            return { values, error: values.length === 0 ? "値を 1 つ以上入れてください" : null };
        }
        const from = Number(a.from), to = Number(a.to), steps = Number(a.steps);
        if (![from, to].every(Number.isFinite)) return { values: [], error: "始まりと終わりは数値です" };
        return { values: linearValues(from, to, steps, integer), error: null };
    } catch (err) {
        return { values: [], error: (err as Error).message };
    }
}

const fmt = (v: PlanValue) => (typeof v === "number" && !Number.isInteger(v) ? String(Number(v.toPrecision(6))) : String(v));

/** 実験計画：一覧・新しい計画の作成・詳細 */
export function Plans({ library, onBack, onRefreshLibrary }: Props) {
    const [plans, setPlans] = useState<api.PlanEntry[]>([]);
    const [selected, setSelected] = useState<string | null>(null);
    const [message, setMessage] = useState("");

    async function refresh() {
        try {
            setPlans(await api.listPlans());
        } catch (err) {
            setMessage(`計画を読めませんでした：${(err as Error).message}`);
        }
    }
    useEffect(() => { refresh(); }, []);

    const cur = plans.find((p) => p.name === selected) ?? null;

    return (
        <>
            <div className="toolbar" role="toolbar" aria-label="ツールバー" style={{ alignItems: "center" }}>
                <button className="btn" onClick={onBack}>← エディタに戻る</button>
                <button className="btn" onClick={() => setSelected(null)}>新しい計画</button>
                <button className="btn" onClick={() => { refresh(); onRefreshLibrary(); }}>一覧を更新</button>
            </div>
            <div className="body">
                <nav className="panel" style={{ flex: "0 1 240px" }} aria-label="計画の一覧">
                    <div className="panel-head">計画</div>
                    <div style={{ padding: "8px 0", display: "flex", flexDirection: "column" }}>
                        <button className={`nav-item ${selected === null ? "current" : ""}`} onClick={() => setSelected(null)}>＋ 新しい計画</button>
                        {plans.map((p) => (
                            <button key={p.name} className={`nav-item ${selected === p.name ? "current" : ""}`} onClick={() => setSelected(p.name)}>
                                <span>{p.name}</span>
                                <span className="sub">{p.conditions.length} 条件 × {p.plan.repeats}</span>
                            </button>
                        ))}
                        {plans.length === 0 && <div className="muted" style={{ padding: "4px 12px" }}>まだありません</div>}
                    </div>
                </nav>
                {cur === null
                    ? <PlanForm library={library} onCreated={async (n) => { await refresh(); await onRefreshLibrary(); setSelected(n); setMessage(`計画 ${n} を作りました`); }} onMessage={setMessage} />
                    : <PlanDetail entry={cur} library={library} onDeleted={async () => { await refresh(); await onRefreshLibrary(); setSelected(null); setMessage(`計画 ${cur.name} を削除しました`); }} onMessage={setMessage} />}
            </div>
            <div className="statusbar" role="status"><span>{message || "　"}</span></div>
        </>
    );
}

function PlanForm({ library, onCreated, onMessage }: { library: api.LibrarySummary[]; onCreated: (name: string) => void; onMessage: (m: string) => void }) {
    const [name, setName] = useState("");
    const [baseKey, setBaseKey] = useState("");
    const [base, setBase] = useState<RuleFile | null>(null);
    const [axes, setAxes] = useState<AxisDraft[]>([]);
    const [combine, setCombine] = useState<"product" | "zip">("product");
    const [repeats, setRepeats] = useState("1");
    const [ticks, setTicks] = useState("1000");
    const [agents, setAgents] = useState("1");
    const [saving, setSaving] = useState(false);

    const choices = [...library].sort((a, b) => a.name.localeCompare(b.name) || b.version - a.version);
    useEffect(() => {
        if (baseKey === "") { setBase(null); return; }
        const [n, v] = baseKey.split("@");
        api.getRule(n, Number(v)).then((e) => setBase(e.rule)).catch((err) => onMessage(`元のルールを読めませんでした：${(err as Error).message}`));
    }, [baseKey]);

    const options = useMemo(() => (base ? planPathOptions(base) : []), [base]);
    const optionOf = (path: string) => options.find((o) => o.path === path);

    const axisResults = axes.map((a) => axisValues(a, optionOf(a.path)?.type === "integer"));
    const plan: ExperimentPlan | null = base === null ? null : {
        format: "toyworld-plan", version: 1,
        base: { name: baseKey.split("@")[0], version: Number(baseKey.split("@")[1]) },
        axes: axes.map((a, i) => ({ path: a.path, values: axisResults[i].values })),
        combine,
        repeats: Number(repeats),
        run: { ticks: Number(ticks), agents: Number(agents) },
    };

    const formErrors: string[] = [];
    if (!NAME_RE.test(name)) formErrors.push("計画の名前は英数字・_・- の 56 文字までです");
    if (base === null) formErrors.push("元のルールを選んでください");
    axes.forEach((a, i) => { if (axisResults[i].error) formErrors.push(`軸 ${i + 1}：${axisResults[i].error}`); });
    if (new Set(axes.map((a) => a.path)).size < axes.length) formErrors.push("同じパラメータの軸が 2 つあります");
    if (combine === "zip" && axes.length > 1 && new Set(axisResults.map((r) => r.values.length)).size > 1) formErrors.push("「同じ番目どうし」のときは、全部の軸の値の数をそろえてください");
    if (!(Number.isInteger(Number(repeats)) && Number(repeats) >= 1)) formErrors.push("繰り返しは 1 以上の整数です");
    if (!(Number.isInteger(Number(ticks)) && Number(ticks) >= 1)) formErrors.push("実験の長さは 1 以上の整数です");
    if (!(Number.isInteger(Number(agents)) && Number(agents) >= 1)) formErrors.push("エージェントの数は 1 以上の整数です");

    const conditions = useMemo(() => {
        if (plan === null || formErrors.some((e) => e.startsWith("軸") || e.startsWith("同じ") || e.startsWith("「同じ"))) return [];
        return expandPlan(plan, base!);
    }, [JSON.stringify(plan)]);
    const badConditions = conditions.filter((c) => c.errors.length > 0);
    const runs = conditions.length * (Number(repeats) || 0);

    const setAxis = (i: number, patch: Partial<AxisDraft>) => setAxes(axes.map((a, j) => (j === i ? { ...a, ...patch } : a)));
    const addAxis = () => {
        const used = new Set(axes.map((a) => a.path));
        const o = options.find((x) => !used.has(x.path)) ?? options[0];
        if (!o) return;
        setAxes([...axes, { path: o.path, mode: "list", list: fmt(o.value), from: String(o.value), to: String(o.value), steps: "3" }]);
    };

    async function save() {
        if (plan === null) return;
        setSaving(true);
        try {
            await api.createPlan(name, plan);
            onCreated(name);
        } catch (err) {
            const e = err as api.RuleApiError;
            onMessage(`作れませんでした：${e.message}${e.details ? `（${e.details.slice(0, 3).join(" / ")}）` : ""}`);
        } finally {
            setSaving(false);
        }
    }

    return (
        <>
            <main className="panel" style={{ flex: "1 1 520px" }}>
                <div className="panel-head">新しい計画</div>
                <div className="panel-body">
                    <fieldset className="box">
                        <legend>基本</legend>
                        <table className="grid">
                            <tbody>
                                <tr><td><label htmlFor="pl-name">計画の名前</label></td>
                                    <td className="input"><input id="pl-name" type="text" value={name} placeholder="lambda-sweep" onChange={(e) => setName(e.target.value)} /></td></tr>
                                <tr><td><label htmlFor="pl-base">元のルール</label></td>
                                    <td className="input">
                                        <select id="pl-base" value={baseKey} onChange={(e) => { setBaseKey(e.target.value); setAxes([]); }}>
                                            <option value="">選んでください</option>
                                            {[null, ...new Set(choices.map((r) => r.plan).filter((p): p is string => p !== undefined))].map((plan) => {
                                                const rs = choices.filter((r) => (r.plan ?? null) === plan);
                                                if (rs.length === 0) return null;
                                                return (
                                                    <optgroup key={plan ?? ""} label={plan === null ? "ルール" : `計画 ${plan}`}>
                                                        {rs.map((r) => <option key={`${r.name}@${r.version}`} value={`${r.name}@${r.version}`}>{r.name} v{r.version}{r.locked ? "（ロック済み）" : ""}</option>)}
                                                    </optgroup>
                                                );
                                            })}
                                        </select>
                                    </td></tr>
                            </tbody>
                        </table>
                    </fieldset>

                    <fieldset className="box">
                        <legend>振るパラメータ（軸）</legend>
                        {axes.length === 0 && <div className="muted">軸がないと、元のルールのまま 1 条件になります</div>}
                        {axes.map((a, i) => {
                            const o = optionOf(a.path);
                            const r = axisResults[i];
                            return (
                                <div key={i} style={{ borderTop: i > 0 ? "1px solid #D0D0D0" : undefined, paddingTop: i > 0 ? 8 : 0 }}>
                                    <div className="row" style={{ marginTop: 0 }}>
                                        <label htmlFor={`ax-path-${i}`}>軸 {i + 1}</label>
                                        <select id={`ax-path-${i}`} style={{ maxWidth: 420 }} value={a.path} onChange={(e) => {
                                            const no = optionOf(e.target.value);
                                            setAxis(i, { path: e.target.value, list: no ? fmt(no.value) : "", from: String(no?.value ?? ""), to: String(no?.value ?? "") });
                                        }}>
                                            {options.map((x) => <option key={x.path} value={x.path}>{x.path}</option>)}
                                        </select>
                                        <span className="muted">今の値 {o ? fmt(o.value) : "—"}</span>
                                        <button className="btn small" onClick={() => setAxes(axes.filter((_, j) => j !== i))}>削除</button>
                                    </div>
                                    <div className="row">
                                        <span role="group" aria-label={`軸 ${i + 1} の値の入れ方`} style={{ display: "flex" }}>
                                            <button className={`btn small ${a.mode === "list" ? "active" : ""}`} aria-pressed={a.mode === "list"} onClick={() => setAxis(i, { mode: "list" })}>一覧</button>
                                            <button className={`btn small ${a.mode === "range" ? "active" : ""}`} aria-pressed={a.mode === "range"} disabled={o !== undefined && o.type !== "number" && o.type !== "integer"} onClick={() => setAxis(i, { mode: "range" })}>範囲</button>
                                        </span>
                                        {a.mode === "list" ? (
                                            <input aria-label={`軸 ${i + 1} の値（カンマ区切り）`} type="text" style={{ width: 280 }} value={a.list} placeholder="0.01, 0.02, 0.05" onChange={(e) => setAxis(i, { list: e.target.value })} />
                                        ) : (
                                            <>
                                                <input aria-label="始まり" type="number" step="any" style={{ width: 80 }} value={a.from} onChange={(e) => setAxis(i, { from: e.target.value })} />
                                                <span>から</span>
                                                <input aria-label="終わり" type="number" step="any" style={{ width: 80 }} value={a.to} onChange={(e) => setAxis(i, { to: e.target.value })} />
                                                <span>まで</span>
                                                <input aria-label="個数" type="number" min={1} style={{ width: 56 }} value={a.steps} onChange={(e) => setAxis(i, { steps: e.target.value })} />
                                                <span>段階</span>
                                            </>
                                        )}
                                    </div>
                                    <div className={r.error ? "mark-error" : "muted"} style={{ fontSize: 12, marginTop: 4 }}>
                                        {r.error ? `✕ ${r.error}` : `${r.values.length} 個：${r.values.map(fmt).join(", ")}`}
                                    </div>
                                </div>
                            );
                        })}
                        <div className="row">
                            <button className="btn" disabled={base === null} onClick={addAxis}>＋ 軸を追加</button>
                            {axes.length > 1 && (
                                <span role="group" aria-label="軸の組み合わせ方" style={{ display: "flex", alignItems: "center", gap: 6 }}>
                                    <span>組み合わせ方</span>
                                    <button className={`btn small ${combine === "product" ? "active" : ""}`} aria-pressed={combine === "product"} onClick={() => setCombine("product")}>全部の組み合わせ</button>
                                    <button className={`btn small ${combine === "zip" ? "active" : ""}`} aria-pressed={combine === "zip"} onClick={() => setCombine("zip")}>同じ番目どうし</button>
                                </span>
                            )}
                        </div>
                    </fieldset>

                    <fieldset className="box">
                        <legend>実験の回し方</legend>
                        <table className="grid">
                            <tbody>
                                <tr><td><label htmlFor="pl-rep">繰り返し（シードを変えて）</label></td>
                                    <td className="input"><input id="pl-rep" type="number" min={1} value={repeats} onChange={(e) => setRepeats(e.target.value)} /></td></tr>
                                <tr><td><label htmlFor="pl-ticks">1 本の長さ（tick）</label></td>
                                    <td className="input"><input id="pl-ticks" type="number" min={1} value={ticks} onChange={(e) => setTicks(e.target.value)} /></td></tr>
                                <tr><td><label htmlFor="pl-agents">開始に必要なエージェントの数</label></td>
                                    <td className="input"><input id="pl-agents" type="number" min={1} value={agents} onChange={(e) => setAgents(e.target.value)} /></td></tr>
                            </tbody>
                        </table>
                    </fieldset>

                    {formErrors.length > 0 && <ul className="error-list">{formErrors.map((e) => <li key={e}>{e}</li>)}</ul>}
                    <div className="row" style={{ marginTop: 0 }}>
                        <button className="btn primary" disabled={saving || formErrors.length > 0 || badConditions.length > 0 || conditions.length === 0} onClick={save}>
                            計画を作る（ルール {conditions.length} 個をライブラリに保存）
                        </button>
                    </div>
                </div>
            </main>
            <aside className="panel" style={{ flex: "1 1 420px" }} aria-label="条件の一覧">
                <div className="panel-head">条件の一覧</div>
                <div className="panel-body">
                    {conditions.length === 0 ? <div className="muted">元のルールと軸を決めると、ここに条件が並びます</div> : (
                        <>
                            <div>
                                <b>{conditions.length} 条件 × 繰り返し {Number(repeats) || 0} = 実験 {runs} 本</b>
                                <span className="muted">（合計 {(runs * (Number(ticks) || 0)).toLocaleString()} tick）</span>
                            </div>
                            {badConditions.length > 0 && <div className="mark-error">✕ 作れない条件が {badConditions.length} 個あります</div>}
                            <div className="scroll">
                                <table className="grid full">
                                    <thead>
                                        <tr><th>ルール名</th>{axes.map((a, i) => <th key={i} className="num" title={a.path}>{a.path.split(".").pop()}</th>)}<th>状態</th></tr>
                                    </thead>
                                    <tbody>
                                        {conditions.map((c) => (
                                            <tr key={c.index}>
                                                <td>{conditionRuleName(name || "plan", c.index, conditions.length)}</td>
                                                {axes.map((a, i) => <td key={i} className="num">{fmt(c.values[a.path])}</td>)}
                                                <td>{c.errors.length === 0 ? "OK" : <span className="mark-error" title={c.errors.join("\n")}>✕ {c.errors[0]}</span>}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                            {base && <div className="muted" style={{ fontSize: 12 }}>シード：{Array.from({ length: Math.min(Number(repeats) || 0, 5) }, (_, r) => runSeed(base, r)).join(", ")}{Number(repeats) > 5 ? " …" : ""}（ルールの seed から 1 ずつ）</div>}
                        </>
                    )}
                </div>
            </aside>
        </>
    );
}

function PlanDetail({ entry, library, onDeleted, onMessage }: { entry: api.PlanEntry; library: api.LibrarySummary[]; onDeleted: () => void; onMessage: (m: string) => void }) {
    const p = entry.plan;
    const lockedOf = (n: string, v: number) => library.find((r) => r.name === n && r.version === v)?.locked ?? false;
    const anyLocked = entry.conditions.some((c) => lockedOf(c.rule.name, c.rule.version));
    async function remove() {
        if (anyLocked) {
            const n = entry.conditions.filter((c) => lockedOf(c.rule.name, c.rule.version)).length;
            const typed = window.prompt(
                `計画 ${entry.name} には実験済みの条件が ${n} 個あります。\n計画と条件のルール ${entry.conditions.length} 個を削除します。実験ログ（ルールの中身のコピーを含む）は残りますが、実行記録が消えるので、この計画の集計CSVは出せなくなります。\n本当に削除するなら、計画名「${entry.name}」を入力してください`,
            );
            if (typed === null) return;
            if (typed.trim() !== entry.name) { onMessage("名前が一致しないので削除しませんでした"); return; }
        } else if (!window.confirm(`計画 ${entry.name} と、その条件のルール ${entry.conditions.length} 個を削除しますか？`)) return;
        try {
            await api.deletePlan(entry.name, anyLocked);
            onDeleted();
        } catch (err) {
            onMessage(`削除できませんでした：${(err as Error).message}`);
        }
    }
    return (
        <main className="panel" style={{ flex: "999 1 640px" }}>
            <div className="panel-head">{entry.name}</div>
            <div className="panel-body">
                <table className="grid">
                    <tbody>
                        <tr><th scope="row">元のルール</th><td>{p.base.name} v{p.base.version}</td></tr>
                        <tr><th scope="row">実験の本数</th><td>{entry.conditions.length} 条件 × 繰り返し {p.repeats} = {entry.conditions.length * p.repeats} 本</td></tr>
                        <tr><th scope="row">1 本の長さ</th><td>{p.run.ticks.toLocaleString()} tick</td></tr>
                        <tr><th scope="row">エージェント</th><td>{p.run.agents} 体</td></tr>
                        <tr><th scope="row">組み合わせ方</th><td>{p.axes.length <= 1 ? "—" : p.combine === "product" ? "全部の組み合わせ" : "同じ番目どうし"}</td></tr>
                        <tr><th scope="row">作成</th><td>{entry.createdAt.replace("T", " ").slice(0, 16)}</td></tr>
                    </tbody>
                </table>
                <div className="scroll">
                    <table className="grid full">
                        <thead>
                            <tr><th>ルール</th>{p.axes.map((a) => <th key={a.path} className="num" title={a.path}>{a.path.split(".").pop()}</th>)}<th>状態</th></tr>
                        </thead>
                        <tbody>
                            {entry.conditions.map((c) => (
                                <tr key={c.index}>
                                    <td>{c.rule.name} v{c.rule.version}</td>
                                    {p.axes.map((a) => <td key={a.path} className="num">{fmt(c.values[a.path])}</td>)}
                                    <td>{lockedOf(c.rule.name, c.rule.version) ? <b>実験済み（ロック）</b> : "未実施"}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
                <div className="row" style={{ marginTop: 0 }}>
                    <span>まとめ（CSV）：</span>
                    <a className="btn" style={{ display: "inline-flex", alignItems: "center", textDecoration: "none" }} href={`/api/plans/${encodeURIComponent(entry.name)}/summary.csv`}>実験ごと</a>
                    <a className="btn" style={{ display: "inline-flex", alignItems: "center", textDecoration: "none" }} href={`/api/plans/${encodeURIComponent(entry.name)}/summary_agents.csv`}>エージェントごと</a>
                </div>
                <div className="row" style={{ marginTop: 0 }}>
                    <button className="btn" title={anyLocked ? "実験に使った条件があります。名前を入力すると削除できます" : undefined} onClick={remove}>{anyLocked ? "この計画を削除（実験済み）" : "この計画を削除"}</button>
                </div>
            </div>
        </main>
    );
}
