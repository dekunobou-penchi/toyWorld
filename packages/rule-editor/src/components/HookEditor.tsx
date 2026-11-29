import { DEFAULT_GAME_PARAMS, defaultRuntimeConfig, listRules, RULES, type HookName, type RuleSelection } from "@game/shared";
import { ParamTable } from "./ParamTable";

interface Props {
    hook: HookName;
    selection: RuleSelection;
    disabled: boolean;
    artifactsByType: Record<string, string[]>;
    N: number;
    onChange: (sel: RuleSelection) => void;
}

/** ルールを切り替えたときの初期値：新規作成と同じルールならそのパラメータ（randomRefill の blocks: "0-N" など） */
function initialSelection(hook: HookName, rule: string): RuleSelection {
    const d = defaultRuntimeConfig(DEFAULT_GAME_PARAMS)[hook];
    return d.rule === rule ? { ...d } : { rule };
}

/** ② runtime：フックに差すルールとそのパラメータ */
export function HookEditor({ hook, selection, disabled, artifactsByType, N, onChange }: Props) {
    const rules = listRules(hook);
    const def = RULES[hook][selection.rule];
    return (
        <>
            <fieldset className="box">
                <legend>ルール</legend>
                <label htmlFor={`${hook}-rule`} style={{ position: "absolute", width: 1, height: 1, overflow: "hidden" }}>使うルール</label>
                <select id={`${hook}-rule`} style={{ width: "100%" }} disabled={disabled} value={selection.rule}
                    onChange={(e) => onChange(initialSelection(hook, e.target.value))}>
                    {!def && <option value={selection.rule}>{selection.rule}</option>}
                    {rules.map((r) => <option key={r.name} value={r.name}>{r.name}</option>)}
                </select>
            </fieldset>
            <fieldset className="box">
                <legend>パラメータ</legend>
                {def ? (
                    <ParamTable
                        idPrefix={hook}
                        specs={def.params}
                        values={selection.params ?? {}}
                        disabled={disabled}
                        artifactsByType={artifactsByType}
                        N={N}
                        onChange={(params) => onChange({ ...selection, params })}
                    />
                ) : (
                    <div className="mark-error">{selection.rule} というルールはありません</div>
                )}
            </fieldset>
        </>
    );
}
