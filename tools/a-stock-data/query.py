"""Explicit, bounded, private on-demand research runner for pinned recipes.

No server, scheduler, API route, account credentials, or automatic polling.
This is a candidate research entry point, not a production market-data adapter.
"""
import argparse
import ast
from contextlib import redirect_stdout
import importlib.util
import io
import json
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

import catalog

class StopRequest(BaseException):
    """Abort the whole operation, not just one upstream retry/fallback branch."""

class Budget:
    MAX_RESPONSE = 8 * 1024 * 1024
    MAX_TOTAL = 32 * 1024 * 1024
    def __init__(self, code, max_requests, seconds):
        self.hosts = set()
        for node in ast.walk(ast.parse(code)):
            if isinstance(node, ast.Constant) and isinstance(node.value, str):
                for host in re.findall(r'https?://([a-zA-Z0-9.-]+)(?=[:/]|$)', node.value):
                    if "." in host and not re.match(r"\d+\.\d+\.\d+\.\d+$", host):
                        self.hosts.add(host.lower())
        self.max_requests = max_requests
        self.requests = 0
        self.bytes = 0
        self.end = time.monotonic() + seconds
        self.last = -100.0
        self.stopped = None
    def abort(self, message):
        self.stopped = message
        raise StopRequest(message)
    def before(self, url):
        if self.stopped:
            self.abort(self.stopped)
        p = urllib.parse.urlsplit(url)
        if p.scheme not in ("http", "https") or p.hostname not in self.hosts or p.username or p.password:
            self.abort("Destination not in the pinned recipe's public host allowlist")
        if self.requests >= self.max_requests:
            self.abort("Request budget exhausted; no automatic retry")
        wait = max(0, 1.0 - (time.monotonic() - self.last))
        if time.monotonic() + wait >= self.end:
            self.abort("Time budget exhausted")
        time.sleep(wait)
        self.requests += 1
        self.last = time.monotonic()
    def status(self, status):
        # No silent retry, host switch, credential substitution, or redirection
        # on denial, rate limits, gateway failure or unexplained HTTP status.
        if status != 404 and not 200 <= status < 300:
            self.abort(f"Upstream HTTP {status}; stopped (not an empty market result)")
    def timeout(self, value):
        remaining = self.end - time.monotonic()
        if remaining <= 0:
            self.abort("Time budget exhausted")
        if isinstance(value, tuple):
            return tuple(max(.1, min(float(v or 10), remaining, 15)) for v in value)
        return max(.1, min(float(value or 10), remaining, 15))
    def read(self, read):
        limit = min(self.MAX_RESPONSE, self.MAX_TOTAL - self.bytes)
        if limit <= 0:
            self.abort("Response byte budget exhausted")
        data = read(limit + 1)
        if len(data) > limit:
            self.abort("Response byte budget exceeded")
        self.bytes += len(data)
        if time.monotonic() > self.end:
            self.abort("Time budget exceeded while reading source")
        return data

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise StopRequest(f"Upstream HTTP {code}; redirect not followed")

class BufferedResponse(io.BytesIO):
    def __init__(self, data, response):
        super().__init__(data)
        self.status = response.status
        self.headers = response.headers
        self.url = response.url
    def geturl(self):
        return self.url
    def getcode(self):
        return self.status

def install_guard(budget):
    # Preserve environment network routing. Do not load netrc or source
    # credentials, disable certificate validation, change proxy, or follow redirects.
    try:
        import requests
        import requests.sessions
        from urllib3.util.retry import Retry
    except ImportError:
        requests = None
    if requests:
        requests.sessions.get_netrc_auth = lambda *args, **kwargs: None
        send = requests.adapters.HTTPAdapter.send
        def guarded_send(self, request, stream=False, timeout=None, verify=True, cert=None, proxies=None):
            if verify is False or cert or request.headers.get("Authorization"):
                budget.abort("Source credentials or disabled TLS validation are not permitted")
            if request.method not in ("GET", "POST"):
                budget.abort("Only read-only source GET/POST methods are permitted")
            budget.before(request.url)
            self.max_retries = Retry(total=0, connect=0, read=0, redirect=0, status=0)
            try:
                response = send(self, request, stream=True, timeout=budget.timeout(timeout), verify=verify, cert=cert, proxies=proxies)
                try:
                    budget.status(response.status_code)
                    data = budget.read(lambda n: response.raw.read(n, decode_content=True))
                    response._content = data
                    response._content_consumed = True
                    return response
                finally:
                    response.close()
            except Exception:
                budget.abort("HTTP transport/read failed; stopped without retry")
        requests.adapters.HTTPAdapter.send = guarded_send
    opener = urllib.request.build_opener(NoRedirect())
    def guarded_urlopen(url, data=None, timeout=None, **kwargs):
        if kwargs:
            budget.abort("Custom urllib connection settings are not permitted")
        req = url if isinstance(url, urllib.request.Request) else urllib.request.Request(url, data=data)
        if req.get_method() not in ("GET", "POST") or req.get_header("Authorization"):
            budget.abort("Unsupported method or source credentials")
        budget.before(req.full_url)
        try:
            with opener.open(req, timeout=budget.timeout(timeout)) as response:
                budget.status(response.status)
                return BufferedResponse(budget.read(response.read), response)
        except urllib.error.HTTPError as exc:
            budget.status(exc.code)
            # 404: upstream may explicitly handle unpublished trading dates.
            raise
        except Exception:
            budget.abort("HTTP transport/read failed; stopped without retry")
    urllib.request.urlopen = guarded_urlopen

def get_entry(name):
    inv = catalog.inventory()
    saved = json.loads((catalog.VENDOR / "catalog.json").read_text(encoding="utf-8"))
    if inv != saved:
        raise ValueError("Pinned source/catalog mismatch")
    item = next((i for i in inv["endpoints"] if name in i["variants"]), None)
    if item is None:
        raise ValueError("Unknown capability")
    return item, item["variants"][name]

def encode(result):
    # JSON output is raw source semantics, never translated into production quote fields.
    if hasattr(result, "to_json"):
        return json.loads(result.to_json(orient="records", date_format="iso"))
    if hasattr(result, "item"):
        return result.item()
    if hasattr(result, "isoformat"):
        return result.isoformat()
    raise TypeError("Unsupported source result type")

def execute(name, args, kwargs, variant, code, max_requests=4, seconds=45):
    if variant["operation"] == "recipe-only":
        raise ValueError("Recipe preserved; requires separate source/dependency/credential review before use")
    missing = [d for d in variant["dependencies"] if importlib.util.find_spec(d) is None]
    if missing:
        raise ValueError("Missing optional dependencies (install only in a separate environment): " + ", ".join(missing))
    budget = Budget(code, max_requests if variant["operation"] != "local" else 0, seconds)
    install_guard(budget)
    scope = {"__name__": "pinned_capability"}
    with redirect_stdout(io.StringIO()):
        exec(compile(code, f"pinned:{name}", "exec"), scope)
        if name in ("chip_distribution", "sw_industry_as_of"):
            # Accept explicit user-supplied rows only; no hidden file or network read.
            import pandas as pd
            if args and isinstance(args[0], list):
                args = [pd.DataFrame(args[0]), *args[1:]]
            elif isinstance(kwargs.get("df"), list):
                kwargs = {**kwargs, "df": pd.DataFrame(kwargs["df"])}
        result = scope[name](*args, **kwargs)
    if budget.stopped:
        raise StopRequest(budget.stopped)
    return {"capability": name, "upstream_commit": catalog.UPSTREAM,
            "status": "source-returned-unvalidated", "request_count": budget.requests,
            "response_bytes": budget.bytes, "retrieved_at_utc": __import__("datetime").datetime.now(__import__("datetime").timezone.utc).isoformat(),
            "data": result}

def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("entry")
    p.add_argument("--args", default="[]", help="JSON array of positional parameters; never credentials")
    p.add_argument("--kwargs", default="{}", help="JSON object of named parameters; never credentials")
    p.add_argument("--ack-source-use", action="store_true", help="Explicitly confirm permission for this one private source query")
    p.add_argument("--dry-run", action="store_true", help="Show metadata/dependencies without imports or network")
    p.add_argument("--max-requests", type=int, default=4)
    p.add_argument("--seconds", type=int, default=45)
    a = p.parse_args()
    try:
        item, variant = get_entry(a.entry)
        args, kwargs = json.loads(a.args), json.loads(a.kwargs)
        if not isinstance(args, list) or not isinstance(kwargs, dict):
            raise ValueError("Expected args JSON array and kwargs JSON object")
        code = catalog.recipe(a.entry)[0]
        if not (1 <= a.max_requests <= 80 and 1 <= a.seconds <= 180):
            raise ValueError("Request/time budgets outside bounded range")
        if a.dry_run:
            out = {"id": a.entry, "status": item["status"], **variant, "network_hosts": sorted(Budget(code, 0, 1).hosts),
                   "missing_dependencies": [d for d in variant["dependencies"] if importlib.util.find_spec(d) is None]}
        else:
            if variant["operation"] != "local" and not a.ack_source_use:
                raise ValueError("Explicitly confirm source access/data usage for this private query with --ack-source-use")
            out = execute(a.entry, args, kwargs, variant, code, a.max_requests, a.seconds)
        print(json.dumps(out, ensure_ascii=False, default=encode, allow_nan=False))
    except (StopRequest, Exception) as exc:
        # Do not print source responses, URLs with params, or user argument values from error paths.
        if isinstance(exc, (StopRequest, ValueError)):
            print(json.dumps({"status": "not-completed", "reason": str(exc)}, ensure_ascii=False), file=sys.stderr)
        else:
            print(json.dumps({"status": "not-completed", "reason": type(exc).__name__}, ensure_ascii=False), file=sys.stderr)
        return 2
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
