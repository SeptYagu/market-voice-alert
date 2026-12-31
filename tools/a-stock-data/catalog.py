"""Pinned capability inventory and dependency-aware recipe extraction.

No imports of third-party libraries, network, filesystem writes, or evaluation of
the upstream Markdown occur when constructing or querying the catalog.
"""
import argparse
import ast
import builtins
import hashlib
import html
import json
import re
import symtable
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
VENDOR = ROOT / "vendor" / "a-stock-data"
UPSTREAM = "6fb9221721998d12b4c7f9b6e3839558dfdee47a"
PINNED_SHA256 = {
    "CHANGELOG.md": "24a20c7d3da2692d53d6972272a372bc3e8b0f1d620911bb6001052f30c550b7",
    "LICENSE": "199bab40163ad21135c2c4d5db43bffdadb14ed80762b048f04931cc48700bbf",
    "README.md": "351ab95d195f863078feea34067e932c9bba3e2a51cdc498feefb7536ac8f0c4",
    "SKILL.md": "444c3fa0fa9d694253c10203041f4cd227679a4cef444a380b01cec342145d8f",
    "source-integration-v3.11.0.md": "264142f75072085f8110cbb02de03036259dec750e855da72a74b3d89a1c24b7",
}
def verify_source():
    for name, expected in PINNED_SHA256.items():
        if file_hash(VENDOR / name) != expected:
            raise ValueError(f"Pinned upstream file changed: {name}")

# One row per upstream README table row (including two non-counted aliases).
# Section mapping and callable names independently matched to SKILL code, not guessed from the marketing headline.
MAP = """
1.1:tencent_quote
1.2:tencent_kline
1.3:tdx_daily_package
1.4:tencent_ticks
1.5:baidu_kline_with_ma
1.6:sina_adjust_factor,apply_adjust
1.8:market_snapshot
1.9:ths_kline
1.7:tdx_client
2.1:eastmoney_reports,eastmoney_industry_reports
alias:eastmoney_industry_reports
2.1:download_pdf
2.2:ths_eps_forecast
2.3:iwencai_search,iwencai_query
2.4:sina_research_reports
3.1:ths_hot_reason
3.2:hsgt_realtime
alias:_load_northbound_history
3.3:eastmoney_concept_blocks
3.4:eastmoney_fund_flow_minute
3.5:dragon_tiger_board
3.9:daily_dragon_tiger
3.6:lockup_expiry
3.7:industry_comparison
3.8:board_fund_flow
4.1:margin_trading
4.2:block_trade
4.3:holder_num_change
4.4:dividend_history
4.5:stock_fund_flow_120d
4.6:chip_distribution
4.7:etf_shares
4.8:etf_pcf
5.1:eastmoney_stock_news
5.2:cls_telegraph
5.3:eastmoney_global_news
5.4:wallstreetcn_lives
5.5:cctv_news
6.1:tdx_finance
6.2:tdx_f10
6.3:eastmoney_stock_info
6.4:sina_financial_report
7.1:cninfo_announcements
6.5:baostock_valuation_history
6.6:baostock_stock_basic
6.7:sw_industry_history,sw_industry_as_of
6.8:st_stock_list
6.9:suspension_list
8.1:em_zt_pool
8.1:em_zb_pool
8.1:em_dt_pool
8.1:em_yzt_pool
8.2:ths_limit_up_pool
8.4:em_stock_monitor
8.5:em_price_anomaly,em_price_anomaly_count
9.1:sina_option_codes
9.1:sina_option_tquote
9.1:sina_option_greeks
10.1:cninfo_irm
10.3:sse_e_interaction
10.2:ths_hot_list
10.2:em_hot_rank
10.2:em_hot_concept
11.1:pboc_social_financing
11.2:nbs_pmi
11.3:chinabond_yield_curve
11.4:repo_fixing_rates
11.5:lpr_history
11.6:macro_calendar
11.7:nbs_data,nbs_catalog
11.8:cny_central_parity
11.8:shibor_rates
12.1:index_constituents
12.2:index_weights
12.3:index_valuation
12.4:trading_calendar
12.5:index_daily
13.1:futures_daily
13.2:options_daily
13.3:futures_position_rank
13.4:futures_realtime
13.7:futures_kline
13.5:a50_futures
13.6:sge_spot
14.1:earnings_forecast
14.2:institution_survey
14.3:holder_trades
14.4:share_buyback
14.5:equity_pledge
14.6:ipo_calendar
15.1:convertible_bonds
16:fund_list
16:fund_nav
16:fund_holdings
16:fund_rank
backup:dragon_tiger_backup
backup:fund_flow_backup
backup:announcements_backup
backup:margin_trading_backup
backup:bse_quote_backup
backup:fund_flow_tencent
backup:board_rank_tencent
backup:stock_boards_tencent
backup:limit_pool_cls
backup:block_trade_tdx
backup:dragon_tiger_tdx
backup:sse_daily_kline
""".strip().splitlines()
# Extra non-counted functions exposed as variants/helpers, not additional market endpoints.
EXTRAS = {
    "tdx_finance": "def tdx_finance(symbol):\n    return tdx_client(check='finance').finance(symbol=symbol)\n",
    "tdx_f10": "def tdx_f10(symbol, name='最新提示'):\n    return tdx_client(check='finance').F10(symbol=symbol, name=name)\n",
    "tdx_legacy_bars": "def tdx_legacy_bars(symbol, frequency=9, offset=1):\n    return tdx_client().bars(symbol=symbol, frequency=frequency, offset=offset)\n",
    "tdx_legacy_quotes": "def tdx_legacy_quotes(symbol):\n    return tdx_client().quotes(symbol=symbol)\n",
    "tdx_legacy_ticks": "def tdx_legacy_ticks(symbol):\n    return tdx_client().transaction(symbol=symbol)\n",
}
STATUS = {
    "market_snapshot": ("sample-ok", "2026-12-31: 2-row public rank response HTTP 200, declared 5587; full pagination and intraday not verified."),
    "ths_kline": ("sample-ok", "2026-12-31: SH600000 m1 241 bars and BJ920982 daily HTTP 200; no auction history verified."),
    "limit_pool_cls": ("sample-ok", "2026-12-31: latest up/broken pools HTTP 200, 79/19 items; other kinds and live not verified."),
    "sse_daily_kline": ("sample-failed", "2026-12-31: public SH600000 sample HTTP 503, stopped; availability unknown."),
    "tdx_client": ("legacy-unavailable", "Upstream reports public bars/quotes/transaction commands empty since 2026-09; only archived, not a live promise."),
    "iwencai_search": ("credentials-required", "Official API key required. No key supplied/read/used; recipe only."),
    "tdx_finance": ("conditional-tcp", "Requires mootdx and explicitly reviewed public TCP service; finance only; no validation here."),
    "tdx_f10": ("conditional-tcp", "Requires mootdx; upstream only 最新提示 currently; no validation here."),
    "baostock_valuation_history": ("conditional-tcp", "Baostock login/transport and coverage require validation; no BJ."),
    "baostock_stock_basic": ("conditional-tcp", "Baostock login/transport and coverage require validation."),
    "st_stock_list": ("conditional-tcp-fallback", "Eastmoney primary; baostock fallback needs validation, must not follow a denial."),
    "download_pdf": ("conditional-local-file", "Research PDF rights and destination must be explicitly authorized; no automatic downloads."),
    "chip_distribution": ("local-calculation", "Model inference from user-supplied adjusted OHLC and turnover; not actual holdings."),
}
# Capabilities with a mixture of direct/local helper variants.
LOCAL = {"chip_distribution", "apply_adjust", "sw_industry_as_of"}
# Source templates are not authorized for execution by cataloging them.
# The original text, including legacy/deprecated code, is preserved exactly.
def clean(s):
    return html.unescape(re.sub(r"</?[^>]+>", "", s)).replace("**", "").strip()

def rows():
    s = (VENDOR / "README.md").read_text(encoding="utf-8")
    body = s.split("## 106 个端点能力清单", 1)[1].split("### 鉴权要求", 1)[0]
    out = []
    group = ""
    for line in body.splitlines():
        if line.startswith("### "):
            group = line[4:]
        if line.startswith("<tr><td"):
            cols = re.findall(r"<td[^>]*>(.*?)</td>", line)
        elif line.startswith("| ") and not line.startswith("| 端点"):
            cols = line.strip("|").split("|")
        else:
            continue
        assert len(cols) == 2, line
        out.append((group, clean(cols[0]), clean(cols[1])))
    if len(out) != len(MAP) or len(out) != 107:
        raise ValueError("Upstream table changed; review manifest instead of guessing")
    return out

def file_hash(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

def referenced(source):
    """Names referenced at the module or global level, including nested functions."""
    table = symtable.symtable(source, "<recipe>", "exec")
    result = {s.get_name() for s in table.get_symbols() if s.is_referenced()}
    def visit(t):
        for s in t.get_symbols():
            if s.is_global() and s.is_referenced():
                result.add(s.get_name())
        for child in t.get_children():
            visit(child)
    for child in table.get_children():
        visit(child)
    return result - set(dir(builtins)) - {"__name__", "__file__"}

def definitions():
    doc = (VENDOR / "SKILL.md").read_text(encoding="utf-8")
    candidates = {}
    for match in re.finditer(r"^\x60\x60\x60python[ \t]*\n(.*?)^\x60\x60\x60[ \t]*$", doc, re.M | re.S):
        block = match[1]
        first = doc.count("\n", 0, match.start()) + 2
        tree = ast.parse(block)
        funcs = [n for n in tree.body if isinstance(n, (ast.FunctionDef, ast.ClassDef))]
        if not funcs:
            continue
        last = max(n.end_lineno for n in funcs)
        for node in tree.body:
            # Never include usage examples, network invocations, top-level retry
            # adapter mounts or arbitrary top-level expressions.
            if node.lineno > last:
                continue
            if isinstance(node, (ast.FunctionDef, ast.ClassDef)):
                names = [node.name]
            elif isinstance(node, (ast.Import, ast.ImportFrom)):
                names = [a.asname or (a.name.split(".")[0] if isinstance(node, ast.Import) else a.name) for a in node.names]
            elif isinstance(node, ast.Assign) and all(isinstance(t, ast.Name) for t in node.targets):
                names = [t.id for t in node.targets]
            else:
                continue
            start = min([node.lineno] + [d.lineno for d in getattr(node, "decorator_list", [])])
            code = "\n".join(block.splitlines()[start-1:node.end_lineno])
            if names == ["EM_SESSION"]:
                # Preserve the immediately following original default-UA setup;
                # intentionally do not include the upstream automatic retry adapter.
                code += '\n' + block.splitlines()[node.end_lineno]
                item = (first + start - 1, first + node.end_lineno, code, names)
            else:
                item = (first + start - 1, first + node.end_lineno - 1, code, names)
            for name in names:
                candidates.setdefault(name, []).append(item)
    for i, (name, code) in enumerate(EXTRAS.items()):
        candidates[name] = [(10000 + i, 10000 + i, code.rstrip(), [name])]
    return candidates

def recipe(name, candidates=None):
    candidates = candidates or definitions()
    # For a name in a function, select nearest preceding binding. If the
    # function explicitly calls a helper defined later, select that helper.
    selected = {}
    missing = set()
    conflicts = []
    def add(symbol, before):
        options = candidates.get(symbol)
        if not options:
            missing.add(symbol)
            return
        prior = [n for n in options if n[0] <= before]
        item = prior[-1] if prior else options[0]
        key = item[0]
        if key in selected:
            return
        for old in selected.values():
            if set(item[3]) & set(old[3]) and item[2] != old[2]:
                # Imports of overlapping names from same module can coexist.
                if not item[2].startswith(("import ", "from ")) or not old[2].startswith(("import ", "from ")):
                    conflicts.append((symbol, key, old[0]))
        selected[key] = item
        for dep in referenced(item[2]) - set(item[3]):
            add(dep, key)
    add(name, 20000)
    if missing:
        raise ValueError(f"{name} unresolved dependencies: {sorted(missing)}")
    if conflicts:
        raise ValueError(f"{name} duplicate binding: {conflicts}")
    # Original source order; imports first (some later common helpers deliberately
    # depend on imports in another section); functions resolved at call time.
    imports = [v for v in selected.values() if v[2].startswith(("import ", "from "))]
    rest = [v for v in selected.values() if v not in imports]
    # Decorators/defaults need earlier bindings. In upstream blocks these precede
    # consumers; reorder generated wrapper last.
    lines = ["# Adapted from a-stock-data (Apache-2.0), pinned " + UPSTREAM,
             "# Original and license: vendor/a-stock-data/. No example calls or retries.",
             "from __future__ import annotations", ""]
    for item in sorted(imports) + sorted(rest):
        lines.extend([f"# SKILL.md lines {item[0]}–{item[1]}" if item[0] < 10000 else "# Local adapter for documented method", item[2], ""])
    code = "\n".join(lines)
    compile(code, f"{name}.py", "exec")
    imports = set()
    for node in ast.parse(code).body:
        if isinstance(node, ast.Import):
            imports.update(a.name.split(".")[0] for a in node.names)
        elif isinstance(node, ast.ImportFrom) and node.module:
            imports.add(node.module.split(".")[0])
    dependencies = sorted(imports - sys.stdlib_module_names)
    return code, dependencies, sorted([[v[0], v[1]] for v in selected.values() if v[0] < 10000])

def inventory():
    verify_source()
    items = []
    aliases = []
    cand = definitions()
    for (group, title, description), row in zip(rows(), MAP):
        section, names = row.split(":")
        names = names.split(",")
        if section == "alias":
            aliases.append({"title": title, "functions": names, "reason": description})
            continue
        batches = [names] if names != ["em_price_anomaly", "em_price_anomaly_count"] else [[n] for n in names]
        if names == ["tdx_client"]:
            batches = [["tdx_client", "tdx_legacy_bars", "tdx_legacy_quotes", "tdx_legacy_ticks"]]
        for batch in batches:
            primary = batch[0]
            state, note = STATUS.get(primary, ("unverified", "Upstream implementation preserved; no independent endpoint live acceptance."))
            variants = {}
            for n in batch:
                code, deps, spans = recipe(n, cand)
                if n == "ths_eps_forecast":
                    deps.append("lxml")
                if n in ("sw_industry_history", "pboc_social_financing", "index_constituents", "index_weights", "index_valuation", "margin_trading_backup", "etf_shares"):
                    # Exact workbook engine selected by incoming format. Preserve both optional readers.
                    deps.extend(["xlrd", "openpyxl"])
                operation = ("local" if n in LOCAL else
                             "recipe-only" if state.startswith(("conditional", "legacy")) or state == "credentials-required" else "guarded-http")
                variants[n] = {"dependencies": sorted(set(deps)), "operation": operation, "source_lines": spans, "recipe_sha256": hashlib.sha256(code.encode()).hexdigest(), "local_only": n in LOCAL}
            auth = ("API-key-required" if primary == "iwencai_search" else
                    "local-no-source-auth" if primary == "chip_distribution" else
                    "anonymous-cookie-claimed" if primary == "bse_quote_backup" else
                    "public-TCP/login-conditional" if "tcp" in state or state == "legacy-unavailable" else
                    "no-user-key-claimed-by-upstream")
            items.append({"auth": auth, "id": primary, "section": section, "group": group, "name": title + ("（按标的聚合）" if primary == "em_price_anomaly_count" else ""), "description": description,
                          "role": "backup" if section == "backup" else "primary", "status": state, "evidence": note, "variants": variants})
    if len(items) != 106 or len({v["id"] for v in items}) != 106 or sum(v["role"] == "backup" for v in items) != 12:
        raise ValueError("Endpoint count/uniqueness mismatch")
    return {"version": "3.11.3", "upstream_commit": UPSTREAM, "license": "Apache-2.0",
            "files": PINNED_SHA256,
            "endpoint_count": 106, "primary_count": 94, "backup_count": 12, "aliases": aliases, "endpoints": items}

def main():
    parser = argparse.ArgumentParser(description="Private on-demand catalog; no network or service.")
    subs = parser.add_subparsers(dest="command", required=True)
    subs.add_parser("list")
    s = subs.add_parser("show"); s.add_argument("entry")
    r = subs.add_parser("recipe"); r.add_argument("entry")
    subs.add_parser("verify")
    args = parser.parse_args()
    inv = inventory()
    if args.command == "verify":
        if inv != json.loads((VENDOR / "catalog.json").read_text(encoding="utf-8")):
            parser.error("Pinned source/catalog mismatch; do not run")
        print("106 capabilities (94 primary, 12 backup) and all variants verified against pinned snapshot")
        return
    if args.command == "list":
        print(json.dumps(inv, ensure_ascii=False, indent=2))
        return
    item = next((i for i in inv["endpoints"] if args.entry in i["variants"]), None)
    if item is None:
        parser.error("Unknown capability or variant")
    if args.command == "show":
        print(json.dumps(item, ensure_ascii=False, indent=2))
    else:
        print(recipe(args.entry)[0], end="")

if __name__ == "__main__":
    main()
