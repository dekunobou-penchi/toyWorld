import { Router, type Response } from "express";
import { checkPlan, expandPlan, type ExperimentPlan } from "@game/shared";
import { getRule, LibraryError } from "../rules/library.js";
import { createPlan, deletePlan, getPlan, listPlans } from "../plans/library.js";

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
            res.json({ ok: true, entry: getPlan(req.params.name) });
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

    router.delete("/:name", (req, res) => {
        try {
            deletePlan(req.params.name);
            res.json({ ok: true });
        } catch (err) {
            sendError(res, err);
        }
    });

    return router;
}
