import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkPlan, conditionRuleName, expandPlan, type ExperimentPlan, type PlanValue, type RuleRef } from "@game/shared";
import { deleteRule, getRule, LibraryError, saveRule } from "../rules/library.js";

/*
 * 実験計画のライブラリ：data/plans/<名前>.json
 * 作るときに、条件ごとのルールファイルを「<計画名>-c01」などの名前でルールライブラリに保存する。
 * 計画は作ったあと変更しない（変えたいときは新しい計画を作る）。
 */

export interface PlanConditionEntry {
    index: number;
    values: Record<string, PlanValue>;
    rule: RuleRef;
}

export interface PlanEntry {
    name: string;
    plan: ExperimentPlan;
    conditions: PlanConditionEntry[];
    createdAt: string;
}

const ROOT = join(process.cwd(), "..", "..", "data", "plans");
const NAME_RE = /^[A-Za-z0-9_-]{1,56}$/;

function fileOf(name: string): string {
    return join(ROOT, `${name}.json`);
}

function checkName(name: string): void {
    if (!NAME_RE.test(name)) throw new LibraryError("invalid_name", "計画の名前は英数字・_・- の 56 文字までです");
}

export function listPlans(): PlanEntry[] {
    if (!existsSync(ROOT)) return [];
    return readdirSync(ROOT)
        .map((f) => /^(.+)\.json$/.exec(f)?.[1])
        .filter((n): n is string => n !== undefined && NAME_RE.test(n))
        .map((n) => getPlan(n))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function getPlan(name: string): PlanEntry {
    checkName(name);
    if (!existsSync(fileOf(name))) throw new LibraryError("not_found", `計画 ${name} はありません`);
    return JSON.parse(readFileSync(fileOf(name), "utf-8")) as PlanEntry;
}

/** 計画を作る。条件ごとのルールファイルもルールライブラリに保存する */
export function createPlan(name: string, plan: ExperimentPlan): PlanEntry {
    checkName(name);
    if (existsSync(fileOf(name))) throw new LibraryError("invalid_name", `計画 ${name} はもうあります。別の名前にしてください`);
    const planErrors = checkPlan(plan);
    if (planErrors.length > 0) throw new LibraryError("invalid_rule", "計画にエラーがあります", planErrors);

    const base = getRule(plan.base).rule;
    const conditions = expandPlan(plan, base);
    const errors = conditions.flatMap((c) => c.errors.map((e) => `条件 ${c.index + 1}：${e}`));
    if (errors.length > 0) throw new LibraryError("invalid_rule", "作れない条件があります", errors);

    const names = conditions.map((c) => conditionRuleName(name, c.index, conditions.length));
    const taken = names.filter((n) => existsSync(join(process.cwd(), "..", "..", "data", "rules", n)));
    if (taken.length > 0) throw new LibraryError("invalid_name", `同じ名前のルールがもうあります：${taken.join(", ")}`);

    const entry: PlanEntry = {
        name,
        plan,
        conditions: conditions.map((c, i) => {
            const saved = saveRule(names[i], c.rule);
            return { index: c.index, values: c.values, rule: { name: saved.name, version: saved.version } };
        }),
        createdAt: new Date().toISOString(),
    };
    mkdirSync(ROOT, { recursive: true });
    writeFileSync(fileOf(name), JSON.stringify(entry, null, 2));
    return entry;
}

/** 計画を消す。実験に使った（ロックされた）条件が 1 つでもあれば消せない。条件のルールも一緒に消す */
/** force にすると、実験に使った条件のルールも消す。実験ログ自体は消さない（実行記録 runs.json は消える） */
export function deletePlan(name: string, opts: { force?: boolean } = {}): void {
    const entry = getPlan(name);
    const locked = entry.conditions.filter((c) => {
        try { return getRule(c.rule).locked; } catch { return false; }
    });
    if (locked.length > 0 && !opts.force) throw new LibraryError("locked", `計画 ${name} は実験に使われているので削除できません`);
    for (const c of entry.conditions) {
        try { deleteRule(c.rule, { force: opts.force }); } catch { /* もう無ければそのまま */ }
    }
    rmSync(fileOf(name));
    rmSync(join(ROOT, `${name}.runs.json`), { force: true });
}
