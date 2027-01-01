"""Produce a fixed, auditable contract index from the official MIT source."""
import argparse
import hashlib
import json
import pathlib
import re
import subprocess
from urllib.parse import urlsplit, parse_qsl

PIN = "cb8ea21d0a66863ab5824921a38a34d9c58e534f"
ORIGIN = "https://github.com/Hithink-Tech-Org/Financial-API/blob/" + PIN + "/"
EXCLUDED_DOCS = {
    "news/events-search.md", "a-share/capital-flow.md", "index/capital-flow-intraday.md",
    "a-share/high-frequency.md", "a-share/special-data-turnover-prediction-snapshot.md",
    "fund/etf-flow-net-inflow-historical.md", "a-share/chip-shape.md",
    "index/baseinfo-new-concepts.md", "futures/fundamentals-indicators-historical.md",
}
def cells(line):
    return [v.strip().replace(r"\|", "|") for v in re.split(r"(?<!\\)\|", line.strip("|"))]

def tables(text, start_name):
    header = None
    for line in text.splitlines():
        if not line.startswith("|"):
            header = None
            continue
        values = cells(line)
        if values[0] == start_name:
            header = values
            continue
        if header and len(values) == len(header) and not re.fullmatch(r"[-:]+", values[0]):
            yield dict(zip(header, values))

def field_names(text):
    out = []
    for row in tables(text, "字段"):
        f = row.get("字段", "")
        t = row.get("类型", "")
        if f and t:
            out.append([f.replace("`", ""), t.replace("`", ""), row.get("说明", "")])
    return out

def params(text):
    arr = []
    for row in tables(text, "参数"):
        name = row["参数"].replace("`", "")
        if not re.fullmatch(r"[a-zA-Z_][a-zA-Z0-9_]*", name):
            if name not in ("-", "—"):
                raise ValueError(name)
            continue
        typ = row["类型"].replace("`", "")
        p = {"name": name, "type": typ, "required": row["必需"] == "是"}
        default = row.get("默认值", "").replace("`", "")
        if default not in ("", "-", "—"):
            p["default"] = default
        p["constraint"] = row["说明"]
        if typ == "enum":
            p["enum"] = list(dict.fromkeys(re.findall(r"`([A-Za-z0-9_]+)`", row["说明"])))
        arr.append(p)
    return arr

def shape(x):
    # Shape only, not copied market values or a live result.
    if isinstance(x, dict):
        return {k: shape(v) for k,v in x.items()}
    if isinstance(x, list):
        if not x:
            return []
        return [shape(x[0])]
    if x is None:
        return "null"
    if isinstance(x, bool):
        return "boolean"
    if isinstance(x, (int, float)):
        return "number"
    return "string"

def extract(root):
    base = root / "docs/api"
    source = json.loads((base / "page-map.json").read_text())["entries"]
    endpoints = []
    for e in source:
        text = (root / e["output"]).read_text()
        sec = text
        a = e["section_anchor"]
        if a:
            i = text.index(f'<a id="{a}"></a>')
            k = text.index("\n## ", i)
            j = text.find("\n## ", k+1)
            sec = text[i:j if j>=0 else None]
        path = e["id"].split(" ",1)[1]
        assert e["id"].startswith("GET ") and e["id"] in sec, e
        access = "client-only" if e["output"].removeprefix("docs/api/") in EXCLUDED_DOCS else "public"
        ps = params(sec)
        if path.endswith("/prices/daily") and e["domain"] in ("futures", "options"):
            next(p for p in ps if p["name"] == "time_period")["enum"]=["day_1"]
        if path.endswith("/prices/intraday") and e["domain"] in ("futures", "options"):
            next(p for p in ps if p["name"] == "trade_date")["enum"]=["0"]
        example_queries=[]
        for url in re.findall(r"https://fuyao\.aicubes\.cn(/api/[^'\s`\"]+)",sec):
            u=urlsplit(url)
            if u.path==path:
                q=dict(parse_qsl(u.query,keep_blank_values=True))
                if q not in example_queries:example_queries.append(q)
        examples = [json.loads(s) for s in re.findall(r"```json\s*\n(.*?)\n```", sec,re.S)]
        rec = {"path":path,"method":"GET","domain":e["domain"],"title":e["title"],
               "access":access,"doc":e["output"]+("#"+a if a else ""),
               "docSha256":hashlib.sha256((root / e["output"]).read_bytes()).hexdigest(),
               "params":ps,"responseFields":field_names(sec),
               "documentedQueries":example_queries,"responseExampleShape":[shape(x) for x in examples]}
        endpoints.append(rec)
    dump_file=base / "market-dumps.md"
    for name,title in [("daily-k","全市场未复权日K"),("daily-k-10d","全市场10交易日日K"),("adjustment-factors","全市场复权事件")]:
        endpoints.append({"path":f"/api/dump/market-dumps/{name}/download-url","method":"GET","domain":"dump","title":title,
           "access":"public-dump","doc":"docs/api/market-dumps.md","docSha256":hashlib.sha256(dump_file.read_bytes()).hexdigest(),
           "params":[],"responseFields":[["data.presigned_url","string"],["data.presigned_url_expires_at","string"]],
           "documentedQueries":[{}],"responseExampleShape":[{"code":"number","data":{"presigned_url":"string","presigned_url_expires_at":"string"}}]})
    assert len(endpoints)==129 and len({e["path"] for e in endpoints})==129
    assert sum(e["access"]=="client-only" for e in endpoints)==13
    assert sum(e["access"]=="public" for e in endpoints)==113
    assert sum(e["access"]=="public-dump" for e in endpoints)==3
    return {"provider":"同花顺金融数据","sourceCommit":PIN,"sourceUrl":ORIGIN,
       "method":"GET","origin":"https://fuyao.aicubes.cn","timezone":"Asia/Shanghai","endpoints":sorted(endpoints,key=lambda e:e["path"])}

def main():
    p=argparse.ArgumentParser();p.add_argument("official_checkout",type=pathlib.Path);p.add_argument("--output",type=pathlib.Path);p.add_argument("--verify",type=pathlib.Path);a=p.parse_args()
    assert subprocess.check_output(["git","-C",str(a.official_checkout),"rev-parse","HEAD"],text=True).strip()==PIN
    assert not subprocess.check_output(["git","-C",str(a.official_checkout),"status","--porcelain"],text=True).strip()
    out=json.dumps(extract(a.official_checkout),ensure_ascii=False,separators=(",",":"))+"\n"
    if a.verify:
        assert a.verify.read_bytes()==out.encode(),"contract catalog changed"
    elif a.output:
        a.output.write_text(out,encoding="utf-8")
    else: print(out,end="")
if __name__=="__main__": main()
