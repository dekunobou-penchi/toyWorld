import { Router } from "express";
import { getWorld, initWorld } from "../game/world.js";
import { checkRuleFile, DEFAULT_GAME_PARAMS, ruleFileFromParams, type GameParams, type RuleFile, type RuleRef } from "@game/shared";
import { getRule, LibraryError } from "../rules/library.js";
import { broadcastAdminState } from "../game/tick.js";
import { startExperiment, stopExperiment } from "../game/experiment.js";
import { isRunnerActive } from "../plans/runner.js";


export function createAdminRouter(): Router {
    const router = Router();
    /*
     * 初期化。どのルールを使うかは次のどれかで指定する（上ほど優先）
     *   rule:     { name, version }  … ライブラリのルールファイル（実験を開始するとロックされる）
     *   ruleFile: RuleFile           … ルールファイルを直接渡す
     *   params:   GameParams         … 旧形式。既定の表・既定のルールのルールファイルに変換して使う
     * seed を渡すとルールファイルのシードを上書きする
     */
    router.post('/init', (req, res) => {
        if (isRunnerActive()) {
            res.status(409).json({ ok: false, error: 'runner_active', message: '実験計画を実行中です' });
            return;
        }
        const body = (req.body ?? {}) as { rule?: RuleRef; ruleFile?: unknown; params?: GameParams; seed?: unknown; experimentName?: unknown };
        let rule: unknown;
        let ref: RuleRef | null = null;
        try {
            if (body.rule !== undefined) {
                ref = { name: String(body.rule.name), version: Number(body.rule.version) };
                rule = getRule(ref).rule;
            } else if (body.ruleFile !== undefined) {
                rule = body.ruleFile;
            } else if (body.params !== undefined && Object.keys(body.params).length !== 0) {
                rule = ruleFileFromParams({ ...DEFAULT_GAME_PARAMS, ...body.params });
            } else {
                rule = ruleFileFromParams(DEFAULT_GAME_PARAMS);
            }
        } catch (err) {
            if (err instanceof LibraryError) {
                res.status(err.code === "not_found" ? 404 : 400).json({ ok: false, error: err.code, message: err.message });
                return;
            }
            throw err;
        }

        const { errors, warnings } = checkRuleFile(rule);
        if (errors.length > 0) {
            res.status(400).json({ ok: false, error: 'invalid_rule', details: errors });
            return;
        }
        const seed = body.seed;
        if (seed !== undefined && seed !== null && !(typeof seed === 'number' && Number.isInteger(seed))) {
            res.status(400).json({ ok: false, error: 'invalid_seed', message: 'seed は整数です' });
            return;
        }
        initWorld(rule as RuleFile, { seed: (seed ?? undefined) as number | undefined, ref });

        const world = getWorld();
        const experiment = body.experimentName;
        world.experimentName = typeof experiment === 'string' && experiment.length !== 0 ? experiment : null;

        broadcastAdminState(world, true);
        res.json({ ok: true, rule: ref, seed: world.ruleFile?.constants.seed, warnings });
        }
    );

    router.post('/start', (_req, res) => {
        if (isRunnerActive()) {
            res.status(409).json({ ok: false, error: 'runner_active', message: '実験計画を実行中です。Admin の実験計画から操作してください' });
            return;
        }
        const r = startExperiment();
        if (!r.ok) {
            res.status(r.error === 'server_error' ? 500 : 400).json({ ok: false, error: r.error });
            return;
        }
        res.json({ok: true});
    });

    router.post('/stop', (_req, res) => {
        if (isRunnerActive()) {
            res.status(409).json({ ok: false, error: 'runner_active', message: '実験計画を実行中です。Admin の実験計画から中止してください' });
            return;
        }
        stopExperiment();
        res.json({ok: true});
    })

    return router;
}
