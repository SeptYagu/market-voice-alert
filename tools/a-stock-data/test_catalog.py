"""Offline acceptance of inventory, selected recipes, and refusal behavior."""
import ast
import json
import hashlib
import inspect
import io
import subprocess
import sys
import types
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import patch, Mock

import catalog
import query

class CatalogTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.inv = catalog.inventory()
        cls.candidates = catalog.definitions()

    def test_inventory_exactly_matches_pinned_snapshot(self):
        saved = json.loads((catalog.VENDOR / "catalog.json").read_text(encoding="utf-8"))
        self.assertEqual(self.inv, saved)
        endpoints = self.inv["endpoints"]
        self.assertEqual(len(endpoints), 106)
        self.assertEqual(sum(e["role"] == "primary" for e in endpoints), 94)
        self.assertEqual(sum(e["role"] == "backup" for e in endpoints), 12)
        self.assertEqual(len({e["id"] for e in endpoints}), 106)
        self.assertEqual(len(self.inv["aliases"]), 2)
        self.assertIn("em_price_anomaly_count", {e["id"] for e in endpoints})
        self.assertEqual(sum(len(e["variants"]) for e in endpoints), 114)

    def test_all_recipes_without_example_calls(self):
        for entry in self.inv["endpoints"]:
            for name, meta in entry["variants"].items():
                with self.subTest(name=name):
                    code, _, _ = catalog.recipe(name, self.candidates)
                    self.assertEqual(hashlib.sha256(code.encode()).hexdigest(), meta["recipe_sha256"])
                    tree = ast.parse(code)
                    self.assertTrue(any(isinstance(n, ast.FunctionDef) and n.name == name for n in tree.body))
                    self.assertFalse(any(isinstance(n, ast.Expr) and not (
                        isinstance(n.value, ast.Call) and ast.unparse(n.value.func) == "EM_SESSION.headers.update")
                        for n in tree.body))
                    self.assertNotIn("max_retries=Retry", code)
                    self.assertTrue(compile(code, name, "exec"))

    def test_all_definitions_load_without_network(self):
        # Optional TCP packages are intentionally not installed. Stubs only verify
        # definitions can be assembled; do not pretend their clients worked.
        import requests
        import pandas
        import numpy
        mootdx = types.ModuleType("mootdx")
        quotes = types.ModuleType("mootdx.quotes")
        quotes.Quotes = type("Quotes", (), {})
        baostock = types.ModuleType("baostock")
        with patch.dict(sys.modules, {"mootdx": mootdx, "mootdx.quotes": quotes, "baostock": baostock}), \
             patch("socket.create_connection", side_effect=AssertionError("unexpected network")), \
             patch("requests.adapters.HTTPAdapter.send", side_effect=AssertionError("unexpected HTTP")), \
             patch("urllib.request.urlopen", side_effect=AssertionError("unexpected URL")):
            for entry in self.inv["endpoints"]:
                for name in entry["variants"]:
                    with self.subTest(name=name):
                        ns = {"__name__": "offline_test"}
                        exec(catalog.recipe(name, self.candidates)[0], ns)
                        self.assertTrue(callable(ns[name]))
                        self.assertIsInstance(inspect.signature(ns[name]), inspect.Signature)

    def test_private_cli_dry_run_and_refusals(self):
        def run(*args):
            return subprocess.run([sys.executable, str(catalog.ROOT / "tools/a-stock-data/query.py"), *args], capture_output=True, text=True)
        for name in ("ths_kline", "em_price_anomaly_count", "sse_daily_kline", "iwencai_search", "tdx_client", "download_pdf", "baostock_stock_basic"):
            result = run(name, "--dry-run")
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(json.loads(result.stdout)["id"], name)
        for args in (("ths_kline",), ("iwencai_search", "--ack-source-use"), ("tdx_client", "--ack-source-use"), ("download_pdf", "--ack-source-use"), ("not_real", "--dry-run")):
            result = run(*args)
            self.assertEqual(result.returncode, 2)
            self.assertEqual(json.loads(result.stderr)["status"], "not-completed")

    def test_local_calculation_through_real_cli(self):
        rows = [{"date":"2026-12-11","high":10,"low":10,"close":10,"turn":1},
                {"date":"2026-12-14","high":20,"low":20,"close":20,"turn":1}]
        result = subprocess.run([sys.executable, str(catalog.ROOT / "tools/a-stock-data/query.py"), "chip_distribution", "--args", json.dumps([rows])],capture_output=True,text=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        payload = json.loads(result.stdout)
        self.assertEqual(payload["request_count"], 0)
        self.assertAlmostEqual(payload["data"]["avg_cost"], 10.1, delta=.06)
        self.assertTrue(0 <= payload["data"]["profit_ratio"] <= 1)

class GuardTests(unittest.TestCase):
    def tearDown(self):
        # Each execute() is a one-shot process in actual use; restore monkeypatches in tests.
        for p in reversed(getattr(self, "patches", [])):
            p.stop()

    def run_mock(self, name, args, kwargs, responses):
        import requests
        variant = query.get_entry(name)[1]
        code = catalog.recipe(name)[0]
        real = []
        def respond(_adapter, request, **_kw):
            real.append(request)
            status, value = responses.pop(0)
            response = requests.Response()
            response.status_code = status
            response.url = request.url
            response.request = request
            response.headers["Content-Type"] = "application/json"
            class Raw(io.BytesIO):
                def read(self, size=-1, decode_content=False):
                    return super().read(size)
            response.raw = Raw(json.dumps(value).encode())
            return response
        # Preserve original adapter bindings for subsequent isolated tests.
        self.patches = [patch("requests.adapters.HTTPAdapter.send", respond),
                        patch("requests.sessions.get_netrc_auth"),
                        patch("urllib.request.urlopen")]
        for p in self.patches: p.start()
        self.requests = real
        return query.execute(name, args, kwargs, variant, code, 2, 15)

    def test_ths_success_uses_actual_recipe(self):
        ts = int(datetime(2026,12,11,9,30,tzinfo=timezone(timedelta(hours=8))).timestamp()*1000)
        sample = {"status_code":0, "data":{"quote_data":[{"code":"600519","market":"17","data_fields":["1","7","8","9","11","13","19"],"value":[[ts,10,12,9,11,100,1100]]}]}}
        result = self.run_mock("ths_kline", ["600519"], {"period":"m1","start":"2026-12-11","end":"2026-12-11"}, [(200,sample)])
        self.assertEqual(result["request_count"], 1)
        row = result["data"].iloc[0]
        self.assertEqual((row.datetime,row.volume,row.amount),("2026-12-11 09:30",100,1100))
        self.assertTrue(self.requests[0].url.startswith("https://quota-h.10jqka.com.cn/"))

    def test_http_denial_no_fallback(self):
        # A recipe with pagination cannot turn access refusal into empty data or retry.
        with self.assertRaisesRegex(query.StopRequest, "HTTP 429"):
            self.run_mock("market_snapshot", [], {}, [(429,{}),(200,{})])
        self.assertEqual(len(self.requests), 1)

    def test_http_403_stops_tencent_alternates(self):
        with self.assertRaisesRegex(query.StopRequest, "HTTP 403"):
            self.run_mock("tencent_kline", ["600519"], {"count":2}, [(403,{}),(200,{})])
        self.assertEqual(len(self.requests), 1)

    def test_destination_and_budget(self):
        b = query.Budget('URL="https://data.example.com/path"', 1, 10)
        with self.assertRaisesRegex(query.StopRequest, "allowlist"):
            b.before("https://127.0.0.1/private")
        b = query.Budget('URL="https://data.example.com/path"', 1, 10)
        b.before("https://data.example.com/path")
        with self.assertRaisesRegex(query.StopRequest, "budget"):
            b.before("https://data.example.com/path")
        b = query.Budget('URL="https://data.example.com/path"', 1, 10)
        b.MAX_RESPONSE = 1
        with self.assertRaisesRegex(query.StopRequest, "byte budget"):
            b.read(lambda n:b"xx")

if __name__ == "__main__":
    unittest.main()
