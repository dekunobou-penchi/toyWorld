#!/usr/bin/env python3
"""
実験計画のまとめ（summary.csv）から、振ったパラメータと結果の関係をグラフにする。

例：マップのエネルギーを条件ごとに減らしていった計画で、エネルギーを減らすと生存時間がどう変わるかを見る。

  横軸：振ったパラメータの値（軸が 1 つならそれ。--x で指定もできる）
  縦軸：指標ごとに 1 枚ずつ並べる（既定：最長寿命・平均寿命・死んだ回数）
  点  ：実験 1 本（繰り返しごと）。重ならないよう横に少しずらす
  線  ：条件ごとの平均。縦棒は標準偏差（繰り返しが 2 回以上のとき）

もう 1 枚、横軸を「実際に測ったマップの 1 マスあたりのエネルギーの平均（map_energy_mean）」にした図も出す。
振ったパラメータとマップのエネルギーが比例するとは限らないので、実際のエネルギーで並べたものも見られるように。

使い方:
    # Admin かエディタの計画の詳細から summary.csv をダウンロードしてから
    python scripts/plot_plan.py summary.csv
    python scripts/plot_plan.py summary.csv --x artifacts.energyTable.pipeline[0].params.Eend --invert-x
    python scripts/plot_plan.py summary.csv --metrics max_lifetime,deaths,mean_lp
    python scripts/plot_plan.py summary.csv --x constants.lpDecreasePerTick --group runtime.refill.params.alpha

出力（--out を指定しなければ summary.csv と同じフォルダ）:
    <ファイル名>_by_<横軸>.png          振ったパラメータで並べた図
    <ファイル名>_by_map_energy.png      マップのエネルギー（実測）で並べた図
    <ファイル名>_by_<横軸>_table.csv    条件ごとの平均・標準偏差・本数

注意：
    mean_lifetime（平均寿命）は「死んで終わった命」の長さの平均。最後まで生き残った命は入らないので、
    1 回も死ななかった実験は平均寿命が空になり、図には出ない（その分は deaths = 0 として見える）。
    ずっと生き残るようになった条件を比べるときは max_lifetime（最長寿命）を主に見るといい。

必要なもの: Python 3.9 以上、pandas、matplotlib（pip install pandas matplotlib）
"""
import argparse
import os
import re
import sys

import numpy as np
import pandas as pd
import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt

# summary.csv の列のうち、軸（振ったパラメータ）ではないもの
FIXED_HEAD = ["run", "condition", "repeat", "seed"]
RESULT_COLS = ["status", "experiment", "ticks", "agents", "agent", "deaths", "mean_lifetime", "max_lifetime",
               "mean_lp", "eat", "get", "fusion", "map_energy_mean", "map_energy_sd", "map_energy_min",
               "map_energy_max", "map_energy_target", "empty_share_mean", "l1_mean"]

LABELS = {
    "max_lifetime": "max lifetime (ticks)",
    "mean_lifetime": "mean lifetime of finished lives (ticks)",
    "deaths": "deaths per run",
    "mean_lp": "mean LP",
    "eat": "eat count", "get": "get count", "fusion": "fusion count",
    "map_energy_mean": "mean energy per cell on the map",
    "empty_share_mean": "share of empty cells",
}

# カテゴリの色（--group のとき）。固定の順番で使う
COLORS = ["#257de0", "#f47230", "#00b894", "#6a4ce2", "#f2a600", "#ee7fac", "#008a17", "#ec4647"]
INK, INK2, GRID = "#191919", "#666666", "#e7e7e7"

plt.rcParams.update({
    "axes.edgecolor": "#c2c2c2", "axes.labelcolor": INK2, "xtick.color": INK2, "ytick.color": INK2,
    "axes.grid": True, "grid.color": GRID, "grid.linewidth": 0.6,
    "axes.spines.top": False, "axes.spines.right": False, "font.size": 9,
})


def axis_columns(df):
    cols = list(df.columns)
    if "seed" in cols and "status" in cols:
        return cols[cols.index("seed") + 1: cols.index("status")]
    return [c for c in cols if c not in FIXED_HEAD + RESULT_COLS]


def safe(name):
    return re.sub(r"[^0-9A-Za-z_.-]+", "_", name).strip("_")[:60]


def short(path):
    """artifacts.energyTable.pipeline[0].params.Eend → energyTable…Eend のように短くする（図のラベル用）"""
    parts = path.split(".")
    return path if len(parts) <= 3 else f"{parts[1]} … {parts[-1]}"


def summarize(df, x, metrics, group):
    keys = [x] + ([group] if group else [])
    rows = []
    for k, g in df.groupby(keys, sort=True):
        k = k if isinstance(k, tuple) else (k,)
        row = dict(zip(keys, k))
        row["n_runs"] = len(g)
        for m in metrics:
            v = g[m].dropna()
            row[f"{m}_mean"] = v.mean() if len(v) else np.nan
            row[f"{m}_sd"] = v.std(ddof=1) if len(v) > 1 else np.nan
            row[f"{m}_n"] = len(v)
        rows.append(row)
    return pd.DataFrame(rows)


def plot(df, x, metrics, group, title, path, invert, numeric_x, xlabel):
    n = len(metrics)
    fig, axes = plt.subplots(n, 1, figsize=(7.5, 2.5 * n + 0.8), sharex=True, squeeze=False)
    axes = axes[:, 0]
    groups = [(None, df)] if not group else list(df.groupby(group, sort=True))
    # カテゴリの横軸（文字列など）は、出てきた順に 0, 1, 2 … に置く
    if not numeric_x:
        cats = list(dict.fromkeys(df[x].tolist()))
        pos = {c: i for i, c in enumerate(cats)}
    xs_all = np.sort(df[x].unique()) if numeric_x else None
    span = (xs_all.max() - xs_all.min()) if numeric_x and len(xs_all) > 1 else 1.0
    step = np.min(np.diff(xs_all)) if numeric_x and len(xs_all) > 1 else 1.0
    rng = np.random.default_rng(0)

    for ax, m in zip(axes, metrics):
        for gi, (gval, g) in enumerate(groups):
            color = COLORS[gi % len(COLORS)] if group else COLORS[0]
            gx = g[x].map(pos) if not numeric_x else g[x]
            jitter = rng.uniform(-0.12, 0.12, len(g)) * (step if numeric_x else 1.0)
            ax.scatter(gx + jitter, g[m], s=16, color=color, alpha=0.35, linewidths=0, zorder=2)
            s = summarize(g, x, [m], None)
            sx = s[x].map(pos) if not numeric_x else s[x]
            ax.plot(sx, s[f"{m}_mean"], color=color, linewidth=2, marker="o", markersize=5, zorder=3,
                    label=(f"{short(group)} = {gval}" if group else None))
            if s[f"{m}_sd"].notna().any():
                ax.errorbar(sx, s[f"{m}_mean"], yerr=s[f"{m}_sd"], fmt="none", ecolor=color,
                            elinewidth=1, capsize=3, zorder=3)
        ax.set_ylabel(LABELS.get(m, m))
        ax.set_ylim(bottom=0)
        if m == "mean_lifetime" and "deaths" in df.columns:
            nod = int((df["deaths"] == 0).sum())
            if nod:
                ax.set_title(f"{nod} run(s) with no deaths are not shown (no finished life)",
                             loc="right", fontsize=7.5, color=INK2)
    if group:
        axes[0].legend(frameon=False, fontsize=8, loc="lower left", bbox_to_anchor=(0, 1.02), ncol=4)
    if not numeric_x:
        axes[-1].set_xticks(range(len(cats)), [str(c) for c in cats])
    if invert:
        axes[-1].invert_xaxis()
    axes[-1].set_xlabel(xlabel)
    fig.suptitle(title, x=0.01, ha="left", color=INK, fontsize=10)
    fig.text(0.01, 0.005, "dots = one run each, line = mean per condition, bars = SD", color=INK2, fontsize=7.5)
    fig.tight_layout(rect=(0, 0.02, 1, 1))
    fig.savefig(path, dpi=150)
    plt.close(fig)


def main():
    ap = argparse.ArgumentParser(description="実験計画の summary.csv から、振ったパラメータと結果の関係をグラフにする")
    ap.add_argument("csv", help="計画のまとめ summary.csv")
    ap.add_argument("--x", default=None, help="横軸にする列（振ったパラメータの場所）。軸が 1 つなら省略できる")
    ap.add_argument("--group", default=None, help="線を分ける列（軸が 2 つあるとき、もう片方の軸など）")
    ap.add_argument("--metrics", default="max_lifetime,mean_lifetime,deaths",
                    help="縦軸にする列（カンマ区切り）。例 max_lifetime,mean_lifetime,deaths,mean_lp")
    ap.add_argument("--invert-x", action="store_true",
                    help="横軸を右ほど小さくする（「減らしていく」向きで左から右に読みたいとき）")
    ap.add_argument("--xlabel", default=None, help="横軸の名前（既定は列名）")
    ap.add_argument("--out", default=None, help="出力フォルダ（既定は summary.csv と同じ場所）")
    args = ap.parse_args()

    df = pd.read_csv(args.csv, encoding="utf-8-sig")   # BOM 付きでも読めるように
    if "status" in df.columns:
        df = df[df["status"] == "done"].copy()
    if df.empty:
        sys.exit("終わった実験（status = done）がありません")
    axes_cols = axis_columns(df)

    x = args.x
    if x is None:
        if len(axes_cols) == 1:
            x = axes_cols[0]
        else:
            sys.exit(f"振ったパラメータが {len(axes_cols)} つあるので --x で横軸を指定してください: {axes_cols}")
    for c in [x] + ([args.group] if args.group else []):
        if c not in df.columns:
            sys.exit(f"列 {c} がありません。使える列: {list(df.columns)}")
    metrics = [m.strip() for m in args.metrics.split(",") if m.strip()]
    missing = [m for m in metrics if m not in df.columns]
    if missing:
        sys.exit(f"列 {missing} がありません")
    for m in metrics + ["map_energy_mean"]:
        if m in df.columns:
            df[m] = pd.to_numeric(df[m], errors="coerce")
    numeric_x = pd.api.types.is_numeric_dtype(df[x])

    out = args.out or os.path.dirname(os.path.abspath(args.csv))
    os.makedirs(out, exist_ok=True)
    stem = os.path.splitext(os.path.basename(args.csv))[0]
    n_cond = df[x].nunique()
    reps = df.groupby(x).size()
    title = (f"{stem}: {', '.join(metrics)} vs {short(x)}\n"
             f"{len(df)} runs, {n_cond} conditions, "
             + (f"{reps.min()} repeats each" if reps.min() == reps.max() else f"{reps.min()}–{reps.max()} repeats each"))

    p1 = os.path.join(out, f"{stem}_by_{safe(x)}.png")
    plot(df, x, metrics, args.group, title, p1, args.invert_x, numeric_x, args.xlabel or x)
    table = summarize(df, x, metrics + (["map_energy_mean"] if "map_energy_mean" in df.columns else []),
                      args.group)
    t1 = os.path.join(out, f"{stem}_by_{safe(x)}_table.csv")
    table.to_csv(t1, index=False, encoding="utf-8-sig")
    print(f"output: {p1}\noutput: {t1}")

    # 実測のマップのエネルギーで並べた図（条件ごとの平均エネルギーを横軸に）
    if "map_energy_mean" in df.columns and df["map_energy_mean"].notna().any() and x != "map_energy_mean":
        e = df.groupby(x)["map_energy_mean"].mean()
        d2 = df.copy()
        d2["map_energy_mean_cond"] = d2[x].map(e)
        p2 = os.path.join(out, f"{stem}_by_map_energy.png")
        plot(d2, "map_energy_mean_cond", metrics, args.group,
             f"{stem}: {', '.join(metrics)} vs measured map energy\n"
             f"x = mean energy per cell over the run, averaged per condition ({short(x)})",
             p2, args.invert_x, True, "mean energy per cell on the map (measured, per condition)")
        print(f"output: {p2}")

    # 端末にも条件ごとの平均を出す
    show = [x] + ([args.group] if args.group else []) + ["n_runs"] + \
           [f"{m}_mean" for m in metrics] + (["map_energy_mean_mean"] if "map_energy_mean_mean" in table else [])
    with pd.option_context("display.width", 160, "display.max_columns", 20):
        print(table[show].round(2).to_string(index=False))


if __name__ == "__main__":
    main()
