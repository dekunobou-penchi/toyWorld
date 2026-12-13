import { Router, type Response } from "express";
import { checkPlan, expandPlan, type ExperimentPlan } from "@game/shared";
import { getRule, LibraryError } from "../rules/library.js";
import { createPlan, deletePlan, getPlan, listPlans } from "../plans/library.js";
import { abortPlan, getRunnerState, loadRuns, requestPause, startPlan } from "../plans/runner.js";
import { planSummary } from "../plans/summary.js";

function sendError(res: Response, err: unknown): void {
    if (err instanceof LibraryError) {
        const status = err.code === "not_found" ? 404 : err.code === "locked" ? 409 : 400;
        res.status(status).json({ ok: false, error: err.code, message: err.message, details: err.details });
        return;
    }
    res.status(500).json({ ok: false, error: "server_error", message: String(err) });
}

/** /api/plans：実験計画 */
export function createPlansRouter(): Router {
    const router = Router();

    router.get("/", (_req, res) => {
        try {
            res.json({ ok: true, plans: listPlans() });
        } catch (err) {
            sendError(res, err);
        }
    });

    router.get("/:name", (req, res) => {
        try {
            const entry = getPlan(req.params.name);
            res.json({ ok: true, entry, runs: loadRuns(entry).runs });
        } catch (err) {
            sendError(res, err);
        }
    });

    // 保存せずに展開だけ（条件の一覧とエラー）
    router.post("/preview", (req, res) => {
        try {
            const plan = req.body.plan as ExperimentPlan;
            const planErrors = checkPlan(plan);
            if (planErrors.length > 0) {
                res.json({ ok: true, planErrors, conditions: [] });
                return;
            }
            const base = getRule(plan.base).rule;
            const conditions = expandPlan(plan, base).map((c) => ({ index: c.index, values: c.values, errors: c.errors }));
            res.json({ ok: true, planErrors: [], conditions });
        } catch (err) {
            sendError(res, err);
        }
    });

    router.post("/", (req, res) => {
        try {
            const { name, plan } = req.body as { name: string; plan: ExperimentPlan };
            res.json({ ok: true, entry: createPlan(String(name ?? ""), plan) });
        } catch (err) {
            sendError(res, err);
        }
    });

    // まとめの CSV：summary.csv（実験ごと）、summary_agents.csv（エージェントごと）
    for (const file of ["summary.csv", "summary_agents.csv"] as const) {
        router.get(`/:name/${file}`, async (req, res) => {
            try {
                const s = await planSummary(req.params.name);
                res.setHeader("Content-Type", "text/csv; charset=utf-8");
                res.setHeader("Content-Disposition", `attachment; filename="${req.params.name}_${file}"`);
                // Excel でも文字化けしないように BOM を付ける
                res.send("\uFEFF" + (file === "summary.csv" ? s.runs : s.agents));
            } catch (err) {
                sendError(res, err);
            }
        });
    }

    // 計画を実行する（途中まで終わっていれば続きから）
    router.post("/:name/run", (req, res) => {
        try {
            res.json({ ok: true, runner: startPlan(req.params.name) });
        } catch (err) {
            sendError(res, err);
        }
    });

    router.delete("/:name", (req, res) => {
        try {
            const runner = getRunnerState();
            if (runner.plan === req.params.name && (runner.status === "waiting_agents" || runner.status === "running")) {
                throw new LibraryError("locked", "実行中の計画は削除できません");
            }
            deletePlan(req.params.name, { force: req.query.force === "1" });
            res.json({ ok: true });
        } catch (err) {
            sendError(res, err);
        }
    });

    return router;
}

/** /api/runner：実験計画の実行係の状態と操作 */
export function createRunnerRouter(): Router {
    const router = Router();
    router.get("/", (_req, res) => res.json({ ok: true, runner: getRunnerState() }));
    // 今の実験が終わったら止める（もう一度で取り消し）
    router.post("/pause", (_req, res) => res.json({ ok: true, runner: requestPause() }));
    // 今の実験をすぐ止める
    router.post("/abort", (_req, res) => res.json({ ok: true, runner: abortPlan() }));
    return router;
}
