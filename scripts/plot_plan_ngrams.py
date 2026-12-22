#!/usr/bin/env python3
"""
実験計画の条件ごとに、行動の並び（n-gram）を、同じ条件で繰り返した実験をまとめて分析する。

plot_plan.py が「条件ごとの寿命・死んだ回数」を見るのに対して、こちらは「条件ごとに、どんな行動の並びが
よく出ていたか」を見る。例えば、マップのエネルギーを減らした条件ほど、どの行動列が増えて、どれが減るか。

データ：
  - 計画のまとめ summary.csv（どの実験がどの条件か）
  - サーバーが実験ごとに書くログ data/experiments/<実験>/player_*.jsonl（各 tick の行動）
  エージェント側のログは使わないので、どんなエージェントでも使える。

まとめ方：
  1. 実験 1 本ごとに、n-gram の割合（その行動列の回数 ÷ その実験の n-gram の総数）を出す
     （エージェントが複数いる実験は、エージェントごとに割合を出してから平均する）
  2. 同じ条件の実験どうしで、割合の平均と標準偏差を取る
  回数を全部足してから割合を出すと、長い実験や行動の多い実験に引っ張られるので、そうはしない。

出力（n ごと、範囲ごとに。名前の末尾は範囲。例 _all, _from15000, _to5000, _t5000-10000, _last5000）:
  ngram<n>_by_condition_<範囲>.png
      条件ごとの詳しい図。条件ごとに 1 段で、その条件で多かった行動列の上位を横棒で並べる。
      横棒 = 実験ごとの割合の平均、細い横線 = 標準偏差、点 = 実験 1 本ずつ、点線 = でたらめに選んだときの割合
  ngram<n>_compare_<範囲>.png
      条件どうしの比較。行 = 行動列、列 = 条件、色と数字 = 割合の平均（%）
  ngram<n>_timeline_<範囲>.png（--timeline を付けたとき）
      条件ごとに、時間 × 行動列のヒートマップを、同じ条件の実験で平均したもの
  ngram<n>_<範囲>.csv
      条件 × 行動列ごとの、割合の平均・標準偏差・実験の本数
  ngram<n>_runs_<範囲>.csv
      実験 1 本ごとの割合（条件の中のばらつきを自分で確かめたいとき）

使い方:
    python scripts/plot_plan_ngrams.py summary.csv
    python scripts/plot_plan_ngrams.py summary.csv --n 3,4 --top 10 --invert
    python scripts/plot_plan_ngrams.py summary.csv --range 15000:        # 15000 tick から最後まで
    python scripts/plot_plan_ngrams.py summary.csv --range 5000:10000    # 5000〜9999 tick
    python scripts/plot_plan_ngrams.py summary.csv --range :5000 --last 5000   # 最初の 5000 と最後の 5000 を別々に
    python scripts/plot_plan_ngrams.py summary.csv --timeline 1000       # 時間の変化も（1000 tick ごと）
    python scripts/plot_plan_ngrams.py summary.csv --exp-dir /path/to/data/experiments

数える範囲の指定（学習の途中と終わりでは行動が大きく違うので、学習が落ち着いた後だけで比べたいときなどに使う）:
  --range 始め:終わり  tick を直接書く。始めは含み、終わりは含まない。どちらかを省くと最初から／最後まで。
                       0 以上の数だけ使える（負の数はエラー。「最後の N tick」は --last を使う）
  --last N             各実験の最後の N tick。実験の長さがそろっていないと、実験ごとに指す時刻が違うので警告を出す
  どちらも何回でも指定でき、範囲ごとに別の図・表を出す。何も指定しなければ実験の全体。
  範囲の終わりより短い実験があるときも警告を出す（範囲に 1 tick も入らない実験は除く）。

注意：
  - 行動が無い tick（action が null）では並びを切る（その前後をつなげて数えない）
  - 死んで復活した前後はつなげて数えている（ログに区切りが無いため）
  - でたらめに選んだときの割合は、9 種類の行動を同じ確率で選ぶと仮定したもの（1 / 9^n）

必要なもの: Python 3.9 以上、pandas、matplotlib（pip install pandas matplotlib）
"""
import argparse
import json
import os
import re
import sys
from collections import Counter

import numpy as np
import pandas as pd

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from plot_plan import axis_columns, short, COLORS, INK, INK2  # noqa: E402  (図の体裁も plot_plan.py に合わせる)
import matplotlib.pyplot as plt  # noqa: E402

N_ACTIONS = 9   # N/E/S/W/forward/get/eat/put/fusion


# ---------------------------------------------------------------- 読み込み
ACTION_RE = re.compile(r'"action":(null|"([^"\\]*)")')
_CACHE = {}


def read_actions(path):
    """
    player_*.jsonl から各 tick の行動を読む（null は None のまま）。
    1 行には視界（view）なども入っていて重いので、行全体を JSON として読まずに action だけ取り出す。
    取り出せない行だけ JSON として読む。同じファイルは 1 回だけ読む（--range を複数指定したとき）
    """
    if path in _CACHE:
        return _CACHE[path]
    acts = []
    with open(path, encoding="utf-8") as f:
        for line in f:
            if not line.strip():
                continue
            m = ACTION_RE.search(line)
            if m:
                acts.append(None if m.group(1) == "null" else m.group(2))
            else:
                acts.append(json.loads(line).get("action"))
    _CACHE[path] = acts
    return acts


def parse_range(text):
    """
    --range の値を読む。'15000:' → 15000 から最後まで、':5000' → 最初から 4999 まで、'5000:10000' → 5000〜9999。
    返り値: {"slice", "label"（ファイル名用）, "span"（図のタイトル用）, "end"（終わりの tick。無ければ None）, "kind"}
    """
    if ":" not in text:
        sys.exit(f"--range は 始め:終わり の形で書いてください（例 15000:、:5000、5000:10000）: {text}")
    sa, sb = (x.strip() for x in text.split(":", 1))
    try:
        a = int(sa) if sa else None
        b = int(sb) if sb else None
    except ValueError:
        sys.exit(f"--range の始めと終わりは整数で書いてください: {text}")
    if (a is not None and a < 0) or (b is not None and b < 0):
        sys.exit(f"--range には負の数は使えません: {text}\n"
                 f"  最後の N tick を数えたいときは --last N を使ってください（例 --last 5000）")
    if a is not None and b is not None and a >= b:
        sys.exit(f"--range の終わりは始めより大きくしてください: {text}")
    if a is None and b is None:
        return {"slice": slice(None), "label": "all", "span": "whole run", "end": None, "start": 0, "kind": "range"}
    if b is None:
        label, span = f"from{a}", f"ticks {a}-end"
    elif a is None:
        label, span = f"to{b}", f"ticks 0-{b - 1}"
    else:
        label, span = f"t{a}-{b}", f"ticks {a}-{b - 1}"
    return {"slice": slice(a, b), "label": label, "span": span, "end": b, "start": a or 0, "kind": "range"}


def parse_last(n):
    if n <= 0:
        sys.exit(f"--last には 1 以上の tick 数を書いてください: {n}")
    return {"slice": slice(-n, None), "label": f"last{n}", "span": f"last {n} ticks of each run",
            "end": None, "start": 0, "kind": "last", "n": n}


def ngram_counts(acts, n):
    """null で区切りながら n-gram を数える"""
    c = Counter()
    seg = []
    for a in acts + [None]:
        if a is None:
            for i in range(len(seg) - n + 1):
                c[tuple(seg[i:i + n])] += 1
            seg = []
        else:
            seg.append(a)
    return c


def shares(counter):
    tot = sum(counter.values())
    return {k: v / tot for k, v in counter.items()} if tot else {}


def mean_of_dicts(ds):
    """割合の辞書の平均（出てこなかった行動列は 0 とみなす）"""
    keys = set().union(*ds) if ds else set()
    return {k: float(np.mean([d.get(k, 0.0) for d in ds])) for k in keys}


# ---------------------------------------------------------------- 集計
def fmt_value(v):
    """0.047368421 → 0.04737 のように、長い小数を有効数字 4 桁に丸めて図のラベルを短くする"""
    if isinstance(v, (float, np.floating)):
        return f"{v:.4g}"
    return str(v)


def label_of(row, axes):
    if len(axes) == 1:
        return fmt_value(row[axes[0]])
    return ", ".join(f"{short(a)}={fmt_value(row[a])}" for a in axes)


def collect(df, axes, exp_dir, ns, rng, timeline):
    """
    返り値: runs = [{condition, label, experiment, repeat, share: {n: {ngram: 割合}}, tl: {n: [ {ngram: 割合} …区間ごと ]}}]
    """
    runs, missing, empty = [], [], []
    for _, row in df.iterrows():
        d = os.path.join(exp_dir, str(row["experiment"]))
        files = sorted(f for f in os.listdir(d) if f.startswith("player_") and f.endswith(".jsonl")) \
            if os.path.isdir(d) else []
        if not files:
            missing.append(str(row["experiment"]))
            continue
        full = [read_actions(os.path.join(d, f)) for f in files]
        length = max(len(a) for a in full)
        per_agent = [a[rng] for a in full]
        if not any(per_agent):
            empty.append((str(row["experiment"]), length))
            continue
        share = {n: mean_of_dicts([shares(ngram_counts(a, n)) for a in per_agent]) for n in ns}
        tl = {}
        if timeline:
            for n in ns:
                L = max(len(a) for a in per_agent)
                tl[n] = [mean_of_dicts([shares(ngram_counts(a[j:j + timeline], n)) for a in per_agent
                                        if len(a) > j])
                         for j in range(0, L - timeline + 1, timeline)]
        runs.append({"condition": int(row["condition"]), "label": label_of(row, axes),
                     "experiment": row["experiment"], "repeat": int(row["repeat"]), "length": length,
                     "share": share, "tl": tl, **{a: row[a] for a in axes}})
    if missing:
        print(f"注意: {len(missing)} 本の実験のログが見つかりませんでした（{exp_dir}）: {missing[:5]}"
              + (" …" if len(missing) > 5 else ""), file=sys.stderr)
    if empty:
        print(f"注意: {len(empty)} 本の実験は範囲に 1 tick も入らないので除きました（実験の長さ）: "
              + ", ".join(f"{e} ({L})" for e, L in empty[:5]) + (" …" if len(empty) > 5 else ""), file=sys.stderr)
    return runs


def by_condition(runs, n):
    """条件ごとに、行動列の割合の平均・標準偏差・本数"""
    out = {}
    for c in sorted({r["condition"] for r in runs}):
        rs = [r for r in runs if r["condition"] == c]
        keys = set().union(*[r["share"][n] for r in rs])
        stats = {}
        for k in keys:
            v = np.array([r["share"][n].get(k, 0.0) for r in rs])
            stats[k] = (v.mean(), v.std(ddof=1) if len(v) > 1 else np.nan, v)
        out[c] = {"label": rs[0]["label"], "runs": rs, "stats": stats}
    return out


def gram_label(g):
    return " > ".join(g)


# ---------------------------------------------------------------- 図
def detail_columns(k, cols):
    """条件の数から、詳細の図を何列に並べるか（--cols で指定がなければ自動）"""
    if cols:
        return max(1, min(cols, k))
    return 1 if k <= 4 else 2 if k <= 10 else 3


def fig_detail(conds, order, n, top, title, path, cols=0):
    """
    条件ごとに 1 枚。その条件で多かった行動列の上位を横棒で。
    条件が多いと縦に長くなりすぎるので、複数列に並べる（条件の順は左上から右へ、行ごとに折り返す）。
    タイトル・軸の名前・行動列の名前が重ならないよう、constrained layout で配置する。
    """
    chance = 1 / N_ACTIONS ** n
    k = len(order)
    ncol = detail_columns(k, cols)
    nrow = int(np.ceil(k / ncol))
    label_w = max(len(gram_label(g)) for c in order for g in conds[c]["stats"]) * 0.055 + 0.3  # 行動列の名前の幅（インチ）
    panel_w = 3.6 + min(label_w, 3.4)
    panel_h = 0.24 * top + 0.75
    fig, axes = plt.subplots(nrow, ncol, figsize=(panel_w * ncol, panel_h * nrow + 0.9), squeeze=False,
                             layout="constrained")
    for ax in axes.flat[k:]:
        ax.axis("off")
    axes = axes.flat
    xmax = max(max((s[0] + (0 if np.isnan(s[1]) else s[1]) for s in conds[c]["stats"].values()), default=0)
               for c in order)
    xmax = max(xmax, max(max(s[2].max() for s in conds[c]["stats"].values()) for c in order)) * 1.08
    for ax, c in zip(axes, order):
        st = conds[c]["stats"]
        best = sorted(st.items(), key=lambda kv: -kv[1][0])[:top]
        y = np.arange(len(best))
        means = [b[1][0] for b in best]
        sds = [0 if np.isnan(b[1][1]) else b[1][1] for b in best]
        ax.barh(y, means, height=0.62, color=COLORS[0], alpha=0.85, zorder=2)
        ax.errorbar(means, y, xerr=sds, fmt="none", ecolor=INK, elinewidth=0.9, capsize=2.5, zorder=3)
        rng = np.random.default_rng(c)
        for i, b in enumerate(best):
            vals = b[1][2]
            ax.scatter(vals, i + rng.uniform(-0.18, 0.18, len(vals)), s=10, color=INK, alpha=0.45,
                       linewidths=0, zorder=4)
        ax.axvline(chance, color=INK2, linestyle=":", linewidth=1, zorder=1)
        ax.set_yticks(y, [gram_label(b[0]) for b in best], fontsize=7 if n >= 5 else 7.5)
        ax.set_ylim(len(best) - 0.5, -0.6)
        ax.set_xlim(0, xmax)
        ax.tick_params(axis="x", labelsize=7.5)
        ax.grid(axis="y", visible=False)
        ax.set_title(f"condition {c}:  {conds[c]['label']}   ({len(conds[c]['runs'])} runs)",
                     loc="left", fontsize=9, color=INK)
    fig.supxlabel(f"share of all {n}-grams in a run (mean over runs)", fontsize=9, color=INK2)
    fig.suptitle(f"{title}\nbar = mean over runs, line = SD, dots = each run, "
                 f"dotted = random choice (1/{N_ACTIONS}^{n} = {chance:.2g})",
                 x=0.01, ha="left", color=INK, fontsize=10)
    fig.savefig(path, dpi=150)
    plt.close(fig)


def fig_compare(conds, order, n, top, title, path, xlabel="condition"):
    """行 = 行動列、列 = 条件、色 = 割合の平均"""
    per = max(3, int(np.ceil(top / max(1, len(order)))) + 2)   # 各条件の上位から少しずつ集める
    rows = []
    for c in order:
        for g, _ in sorted(conds[c]["stats"].items(), key=lambda kv: -kv[1][0])[:per]:
            if g not in rows:
                rows.append(g)
    M = np.array([[conds[c]["stats"].get(g, (0.0,))[0] for c in order] for g in rows])
    idx = np.argsort(-M.mean(axis=1))[:top]          # 条件をならした平均が大きい順
    rows = [rows[i] for i in idx]
    M = M[idx]
    fig, ax = plt.subplots(figsize=(1.1 * len(order) + 3.6, 0.32 * len(rows) + 1.9))
    im = ax.imshow(M, aspect="auto", cmap="Blues", vmin=0, vmax=max(M.max(), 1e-9), interpolation="nearest")
    for (i, j), v in np.ndenumerate(M):
        ax.text(j, i, f"{v * 100:.1f}", ha="center", va="center", fontsize=7,
                color="white" if v > 0.6 * M.max() else INK)
    ax.set_xticks(range(len(order)), [conds[c]["label"] for c in order], fontsize=8,
                  rotation=0 if len(order) <= 8 else 45)
    ax.set_yticks(range(len(rows)), [gram_label(g) for g in rows], fontsize=7.5)
    ax.set_xlabel(xlabel)
    ax.grid(False)
    ax.set_title(title, loc="left", color=INK, fontsize=10)
    fig.colorbar(im, ax=ax, shrink=0.85, pad=0.02, label=f"share of {n}-grams, mean over runs  (cell text: %)")
    fig.tight_layout()
    fig.savefig(path, dpi=150)
    plt.close(fig)


def fig_timeline(conds, order, n, top, window, start, title, path):
    """条件ごとに、時間 × 行動列（同じ条件の実験で平均）"""
    k = len(order)
    fig, axes = plt.subplots(k, 1, figsize=(10.5, (0.27 * top + 0.95) * k + 0.8), squeeze=False,
                             layout="constrained")
    axes = axes[:, 0]
    mats, rowsets = [], []
    for c in order:
        rs = conds[c]["runs"]
        m = min(len(r["tl"][n]) for r in rs)
        avg = [mean_of_dicts([r["tl"][n][j] for r in rs]) for j in range(m)]
        best = [g for g, _ in sorted(conds[c]["stats"].items(), key=lambda kv: -kv[1][0])[:top]]
        mats.append(np.array([[w.get(g, 0.0) for w in avg] for g in best]))
        rowsets.append(best)
    vmax = max((m.max() for m in mats if m.size), default=1.0) or 1.0
    for ax, c, M, best in zip(axes, order, mats, rowsets):
        if not M.size:
            ax.axis("off")
            continue
        im = ax.imshow(M, aspect="auto", cmap="Blues", vmin=0, vmax=vmax, interpolation="nearest",
                       extent=[start, start + M.shape[1] * window, len(best) - 0.5, -0.5])
        ax.set_yticks(range(len(best)), [gram_label(g) for g in best], fontsize=7)
        ax.grid(False)
        ax.set_title(f"condition {c}:  {conds[c]['label']}   ({len(conds[c]['runs'])} runs)",
                     loc="left", fontsize=9, color=INK)
    axes[-1].set_xlabel("tick (from the start of the run)")
    fig.suptitle(title, x=0.01, ha="left", color=INK, fontsize=10)
    fig.colorbar(im, ax=list(axes), shrink=0.6, pad=0.01, label=f"share of {n}-grams per {window} ticks (mean over runs)")
    fig.savefig(path, dpi=150)
    plt.close(fig)


def warn_lengths(runs, sp):
    """実験の長さがそろっていない・範囲より短い実験があるときに知らせる"""
    lens = sorted({r["length"] for r in runs})
    short_ones = lambda k: [f'{r["experiment"]} ({r["length"]})' for r in runs if r["length"] < k]
    if sp["kind"] == "last":
        if len(lens) > 1:
            print(f"注意: 実験の長さがそろっていません（最短 {lens[0]}、最長 {lens[-1]} tick）。"
                  f"--last {sp['n']} は各実験の最後の {sp['n']} tick を数えるので、実験ごとに指す時刻が違います", file=sys.stderr)
        s = short_ones(sp["n"])
        if s:
            print(f"注意: {len(s)} 本の実験は {sp['n']} tick より短いので、実験の全体を数えています: "
                  + ", ".join(s[:5]) + (" …" if len(s) > 5 else ""), file=sys.stderr)
    elif sp["end"] is None and sp["start"] > 0 and len(lens) > 1:
        print(f"注意: 実験の長さがそろっていません（最短 {lens[0]}、最長 {lens[-1]} tick）。"
              f"{sp['start']} tick から最後までを数えるので、範囲に入る tick 数が実験ごとに違います", file=sys.stderr)
    elif sp["end"] is not None:
        s = short_ones(sp["end"])
        if s:
            print(f"注意: {len(s)} 本の実験は範囲の終わり（{sp['end']} tick）より短いので、範囲の一部だけを数えています: "
                  + ", ".join(s[:5]) + (" …" if len(s) > 5 else ""), file=sys.stderr)


# ---------------------------------------------------------------- main
def main():
    ap = argparse.ArgumentParser(description="実験計画の条件ごとに、繰り返した実験の n-gram をまとめて分析する")
    ap.add_argument("csv", help="計画のまとめ summary.csv")
    ap.add_argument("--exp-dir", default=None,
                    help="サーバーの実験ログのフォルダ（既定: このリポジトリの data/experiments）")
    ap.add_argument("--n", default="2,3,4", help="n-gram の n（カンマ区切り）")
    ap.add_argument("--top", type=int, default=12, help="図に出す行動列の数")
    ap.add_argument("--range", action="append", default=None,
                    help="数える tick の範囲 始め:終わり（例 15000:、:5000、5000:10000）。0 以上の数だけ。何回でも指定できる")
    ap.add_argument("--last", action="append", type=int, default=None, metavar="N",
                    help="各実験の最後の N tick を数える。何回でも指定できる")
    ap.add_argument("--timeline", type=int, default=0, metavar="TICKS",
                    help="時間 × 行動列の図も出す（この tick 数ごとに区切る。例 1000）")
    ap.add_argument("--cols", type=int, default=0,
                    help="条件ごとの詳細の図を何列に並べるか（既定: 条件の数から自動。4 以下は 1 列、10 以下は 2 列、それより多いと 3 列）")
    ap.add_argument("--condition", default=None, help="この条件の番号だけ分析する（カンマ区切り。例 1,3）")
    ap.add_argument("--invert", action="store_true", help="条件を軸の値の大きい順に並べる（「減らしていく」向き）")
    ap.add_argument("--out", default=None, help="出力フォルダ（既定: summary.csv と同じ場所の <ファイル名>_ngrams/）")
    # 「--range -5000:」のように負の数で始まる値は argparse がオプションと間違えて分かりにくいエラーになるので、
    # 「--range=-5000:」に直して parse_range まで届け、そこで「負の数は使えない。--last を使う」と知らせる
    argv = sys.argv[1:]
    fixed = []
    i = 0
    while i < len(argv):
        if argv[i] == "--range" and i + 1 < len(argv) and argv[i + 1].startswith("-") and ":" in argv[i + 1]:
            fixed.append(f"--range={argv[i + 1]}")
            i += 2
        else:
            fixed.append(argv[i])
            i += 1
    args = ap.parse_args(fixed)

    df = pd.read_csv(args.csv, encoding="utf-8-sig")
    if "status" in df.columns:
        df = df[df["status"] == "done"].copy()
    if df.empty:
        sys.exit("終わった実験（status = done）がありません")
    if args.condition:
        keep = {int(x) for x in args.condition.split(",") if x.strip()}
        df = df[df["condition"].isin(keep)]
    axes = axis_columns(df)
    exp_dir = args.exp_dir or os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "data", "experiments")
    ns = [int(x) for x in args.n.split(",") if x.strip()]
    out = args.out or os.path.join(os.path.dirname(os.path.abspath(args.csv)),
                                   os.path.splitext(os.path.basename(args.csv))[0] + "_ngrams")
    os.makedirs(out, exist_ok=True)

    # 条件の並び（軸が 1 つで数値ならその値の順、そうでなければ条件の番号順）
    cond_val = df.groupby("condition")[axes[0]].first() if len(axes) == 1 else None
    numeric = cond_val is not None and pd.api.types.is_numeric_dtype(cond_val)

    specs = [parse_range(t) for t in (args.range or [])] + [parse_last(k) for k in (args.last or [])]
    if not specs:
        specs = [parse_range(":")]
    for sp in specs:
        rng, rlabel, span = sp["slice"], sp["label"], sp["span"]
        runs = collect(df, axes, exp_dir, ns, rng, args.timeline)
        if not runs:
            sys.exit(f"ログが読める実験がありません。--exp-dir を確かめてください（今: {os.path.abspath(exp_dir)}）")
        warn_lengths(runs, sp)
        present = sorted({r["condition"] for r in runs})
        order = sorted(present, key=lambda c: cond_val[c]) if numeric else present
        if args.invert:
            order = order[::-1]
        axis_name = short(axes[0]) if len(axes) == 1 else "condition"
        for n in ns:
            conds = by_condition(runs, n)
            base = f"ngram{n}"
            fig_detail(conds, order, n, args.top,
                       f"action {n}-grams per condition ({axis_name}), {span}",
                       os.path.join(out, f"{base}_by_condition_{rlabel}.png"), cols=args.cols)
            fig_compare(conds, order, n, args.top,
                        f"action {n}-grams across conditions ({axis_name}), {span}",
                        os.path.join(out, f"{base}_compare_{rlabel}.png"),
                        xlabel=axes[0] if len(axes) == 1 else "condition")
            if args.timeline:
                fig_timeline(conds, order, n, args.top, args.timeline, sp["start"],
                             f"action {n}-grams over time per condition ({axis_name}), {span}"
                             + ("  (x = ticks from the start of the last part)" if sp["kind"] == "last" else ""),
                             os.path.join(out, f"{base}_timeline_{rlabel}.png"))
            # 表
            rows = []
            for c in order:
                for g, (m, s, v) in sorted(conds[c]["stats"].items(), key=lambda kv: -kv[1][0]):
                    rows.append({"condition": c, "label": conds[c]["label"], "ngram": gram_label(g),
                                 "mean_share": m, "sd_share": s, "n_runs": len(v)})
            pd.DataFrame(rows).to_csv(os.path.join(out, f"{base}_{rlabel}.csv"), index=False, encoding="utf-8-sig")
            per_run = [{"condition": r["condition"], "label": r["label"], "repeat": r["repeat"],
                        "experiment": r["experiment"], "ngram": gram_label(g), "share": v}
                       for r in runs for g, v in r["share"][n].items()]
            pd.DataFrame(per_run).to_csv(os.path.join(out, f"{base}_runs_{rlabel}.csv"), index=False,
                                         encoding="utf-8-sig")
        print(f"[{rlabel}] {len(runs)} runs, {len(order)} conditions → {out}")
    print(f"output: {out}")


if __name__ == "__main__":
    main()
