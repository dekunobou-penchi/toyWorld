import { Router, type Response } from "express";
import { checkRuleFile } from "@game/shared";
import { deleteRule, getRule, LibraryError, listRules, saveRule } from "../rules/library.js";
import { getWorld } from "../game/world.js";
import { getPlan, listPlans } from "../plans/library.js";
import { getRunnerState } from "../plans/runner.js";

function sendError(res: Response, err: unknown): void {
    if (err instanceof LibraryError) {
        const status = err.code === "not_found" ? 404 : err.code === "locked" ? 409 : 400;
        res.status(status).json({ ok: false, error: err.code, message: err.message, details: err.details });
        return;
    }
    res.status(500).json({ ok: false, error: "server_error", message: String(err) });
}

/** /api/rules：ルールライブラリ */
export function createRulesRouter(): Router {
    const router = Router();

    // 一覧（中身は含めない）
    router.get("/", (_req, res) => {
        try {
            // 計画から作った条件のルールには、その計画の名前を付ける（ライブラリでまとめて表示するため）
            const planOf = new Map<string, string>();
            try {
                for (const p of listPlans()) for (const c of p.conditions) planOf.set(`${c.rule.name}@${c.rule.version}`, p.name);
            } catch { /* 計画が読めなくても一覧は返す */ }
            const rules = listRules().map((r) => {
                const plan = planOf.get(`${r.name}@${r.version}`);
                return plan === undefined ? r : { ...r, plan };
            });
            res.json({ ok: true, rules });
        } catch (err) {
            sendError(res, err);
        }
    });

    // 1 つ取得
    router.get("/:name/:version", (req, res) => {
        try {
            res.json({ ok: true, entry: getRule({ name: req.params.name, version: Number(req.params.version) }) });
        } catch (err) {
            sendError(res, err);
        }
    });

    // 保存せずに検証だけ
    router.post("/check", (req, res) => {
        res.json({ ok: true, ...checkRuleFile(req.body.rule) });
    });

    // 保存。version を省略すると新しい版
    router.post("/", (req, res) => {
        try {
            const { name, version, rule } = req.body as { name: string; version?: number; rule: unknown };
            const entry = saveRule(String(name ?? ""), rule, version);
            res.json({ ok: true, name: entry.name, version: entry.version, warnings: checkRuleFile(rule).warnings });
        } catch (err) {
            sendError(res, err);
        }
    });

    // 削除。ロック済みの版は ?force=1 のときだけ消す。今ゲームや計画で使っている版は消さない
    router.delete("/:name/:version", (req, res) => {
        try {
            const ref = { name: req.params.name, version: Number(req.params.version) };
            const same = (r: { name: string; version: number } | null | undefined) => r != null && r.name === ref.name && r.version === ref.version;
            const world = getWorld();
            if (world.initialized && same(world.ruleRef)) {
                throw new LibraryError("locked", `${ref.name} v${ref.version} は今のゲームで使っているので削除できません`);
            }
            const runner = getRunnerState();
            if (runner.plan !== null && (runner.status === "waiting_agents" || runner.status === "running")) {
                let inPlan = false;
                try { inPlan = getPlan(runner.plan).conditions.some((c) => same(c.rule)); } catch { /* 計画が無ければ関係ない */ }
                if (inPlan) throw new LibraryError("locked", `${ref.name} v${ref.version} は実行中の計画 ${runner.plan} で使っているので削除できません`);
            }
            deleteRule(ref, { force: req.query.force === "1" });
            res.json({ ok: true });
        } catch (err) {
            sendError(res, err);
        }
    });

    return router;
}
