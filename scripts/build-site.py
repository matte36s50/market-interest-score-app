#!/usr/bin/env python3
"""Copy the files the website needs into a folder for GitHub Pages.

Everything else (pipelines, docs, README, media on hold) stays off the site.
A data file is included when a page or script names it, so a new page needs no
change here. The scoring formula and cut-off are dropped from the ledger file on the way.
"""
import json, re, shutil, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BUILT = ["data/mii_scores.csv", "data/search_social.csv", "data/market_meta.json"]
# Off the site: the explainer film, and the ledger page, whose scores use a
# different method from the main Apex page and disagree with it.
HOLD = {"explainer.js", "mai-ledger.html"}


def pages():
    return [p for e in ("*.html", "*.js", "*.css", "*.svg", "*.png") for p in sorted(ROOT.glob(e)) if p.name not in HOLD]


def data_files(files):
    named = set()
    for p in files:
        if p.suffix in (".html", ".js"):
            named |= set(re.findall(r"data/[\w./-]+\.(?:csv|json)", p.read_text(encoding="utf-8")))
    # Made when the site is built, so a missing one means scoring was skipped.
    missing = [n for n in BUILT if not (ROOT / n).is_file()]
    if missing:
        sys.exit(f"missing {', '.join(missing)}: run node data/pipelines/score_mii.js first")
    return sorted(n for n in named if (ROOT / n).is_file())


def main(out):
    out = Path(out)
    shutil.rmtree(out, ignore_errors=True)
    out.mkdir(parents=True)
    files = pages()
    for p in files:
        shutil.copy2(p, out / p.name)
    for name in data_files(files):
        dest = out / name
        dest.parent.mkdir(parents=True, exist_ok=True)
        if name == "data/ledger/mai_ledger.json":
            ledger = json.loads((ROOT / name).read_text(encoding="utf-8"))
            for key in ("mai_formula", "apex_rule"):
                ledger.pop(key, None)
            dest.write_text(json.dumps(ledger, ensure_ascii=False), encoding="utf-8")
        else:
            shutil.copy2(ROOT / name, dest)
    print(f"{sum(1 for f in out.rglob('*') if f.is_file())} files in {out}")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "_site")
