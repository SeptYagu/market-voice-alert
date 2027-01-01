# 同花顺数据接入（私人研究候选；未上线）

- 官方源：[Financial-API](https://github.com/Hithink-Tech-Org/Financial-API/tree/cb8ea21d0a66863ab5824921a38a34d9c58e534f)，固定完整提交 `cb8ea21d0a66863ab5824921a38a34d9c58e534f`；`catalog.json` 逐文档 SHA-256、方法、完整路径、业务域、参数、约束、返回字段与示例**形状**（非真实行情）。129 条文档契约：113 普通公开、3 Market Dumps、13 端内专用。当前公开可调用契约为116。
- 目录通过 `python -B tools/hithink-data/build_catalog.py /path/to/official-checkout --verify tools/hithink-data/catalog.json` 重建核查。文档摘录按官方 MIT 许可证保留同目录 `UPSTREAM-LICENSE`；MIT 软件许可不等同账户行情再分发许可。
- 旧 `tools/a-stock-data` 106 项、原行情接口、公开 JS/CSS、语音、缓存与生产服务器不变；这是独立候选，不是已完成实盘置换。

## 账号/入口（先验真，不要把 Key 发到对话、Git、浏览器）

1. 在官方 [API Key 管理页](https://fuyao.aicubes.cn/admin/) 使用自己的账号完成授权，核对普通公开端点权限、秒/日限额、允许私用保存、网站展示/转发范围。优先复用已有授权而非多签发。用户仅应通过可信宿主 Secret 安全配置 `HITHINK_FINANCE_API_KEY`；本工具不自动读浏览器、用户文件或签发凭据。
2. 按实际账户提供 `HITHINK_FINANCE_DAILY_LIMIT` 与 `HITHINK_FINANCE_MIN_INTERVAL_MS`（最小250ms的本地串行保护，不代表官方账户允许4次/秒），`HITHINK_PRIVATE_DATA_RIGHTS_REF` 保存已核实的自用授权编号/引用。每个进程有界预算，不宣称掌握整个账号当日余量；HTTP429/4001停止或冷却，明日限额禁止同进程重试；401/403停止，2004能力停用，3002缺数据，不换域名绕行。
3. 先普通一次单证券验证 HTTP200、业务 code=0、身份和源时间，再确认真实行情单位和许可。此任务没有 Key、真实行情请求或账户限额证据。
4. 输出须为独立、所有者私有的目录（POSIX 0700、文件 0600，不可在 Git 项目/缓存或公开站目录），不覆盖已有文件。Windows 需操作者另行核验 ACL；本轮未做 Windows 现场验收。签名下载URL只留进程内，固定 HTTPS S3 校验、无原 Key 转发、无 URL 输出或重试。真实S3域、Parquet schema/完整实际数据仍待授权验证（合成文件仅验证 framing、长度及无覆盖）。

```sh
npm run ths:data -- list
npm run ths:data -- list --domain futures --include-client-only
npm run ths:data -- describe /api/a-share/auction/snapshot
npm run ths:data -- plan /api/a-share/prices/snapshot --arg thscodes=600519.SH
# 后续这些需先完成合法账户授权与 private 目录设置：
npm run ths:data -- query /api/a-share/auction/short-term-benchmark --arg date=2027-01-04 --out /private/benchmark.json
npm run ths:data -- query /api/a-share/prices/historical-batch --arg thscodes=600519.SH,000001.SZ --arg interval=1d --arg start=1735660800000 --arg end=1767196800000 --arg adjust=none --out /private/daily.json
npm run ths:data -- dump /api/dump/market-dumps/daily-k/download-url --out /private/daily-k.parquet
npm run ths:data -- report --input /private/benchmark.json --out /private/benchmark.html
```

所有普通公开契约均从已知目录按需单次 GET 调用；不提供任意 URL 代理、不逐股全市场历史抓取、不自动分页。对大批量历史使用官方三种 Market Dumps + 官方 [marketdb](https://github.com/Hithink-Tech-Org/Financial-API/tree/cb8ea21d0a66863ab5824921a38a34d9c58e534f/python/toolkit/marketdb) 的 Parquet/DuckDB 研究流程，保留未复权和复权事件；不把全量/增量自动重叠拼接为重复行。下载器当前不负责 DuckDB 入库，不在用户电脑安装依赖。

## 开盘竞价
`capture-opening` 输入私人配置：`tradeDate`、`verifiedTradingDays`（现有已验证真实交易所日历）、`thscodes`（仅所选≤100完整代码）、`pollMs`、`maxRequests`。日历、日期和口径必须先核实。仅 09:14–09:30 运行一次，09:15 前不请求、09:25切 final、09:30后停止；当用户明确要求并且账号允许时由授权宿主在相应时间运行，不新增永久服务。实际响应实时传给独立 `onObservation` 私有消费者；CLI 每轮终止后将原始响应和阶段/收到时刻保存一份私有观察文件。首次/最终之间的约束、数量和拒绝原因明确。

`data.timestamp` 是组装时刻，不是交易时标。文档未定义 `auction_volume` 单位、`auction_volume_ratio` 分母或昨日日期参数。故原样保留提供方比值，不当用户量比。只在真实同日最终成交、已独立验证股/手单位、正量与单价成交额互证（不猜零）、09:25–09:29收到之后才能资格化。相互矛盾的同日正量/价格/金额一律锁为缺失。

`opening-archive` 输入 `{capture,evidence,authorizationRef}`。证据需真实独立最终成交记录（`type:'independent-final-opening-match'`，`tradeDate`、`thscode`、`volumeUnit:'share'|'lot'`、`executedShares`、`executedPrice`），而不是请求时间或用户猜测。以原捕获重新校验，不信任已存方便字段。为了兼容旧的私人档09:26门槛，应在09:26之后保存一次真实一致复测；原09:25最早收到证据不改写。输出原应用可读 `final-auction-archive-v1`，可复用已授权文件夹自动读取和原文件导入。仅开盘，不新增收盘量比。已有两天同源、同单位、上一真实交易日数据时计算今日/昨日；未取得明确历史数据的首次开盘只可存档，若12/31无匹配档，最早能用同花顺自身首个两日序列是第二个已捕获交易日。未确定权限和真实数据时不自动部署，也不冒称实时已通过。

## 数据适配和策略研究
- `normalize` 接已保存 JSON，按目标端点处理 A 股/基金/指数快照、历史日（A 股原生批量另支持周/月）、目录、历法、期货/期权当日分时/日程、涨跌停/炸板、龙虎榜、竞价观察。输入不完整拒绝或明确 null、missing/empty，不填0，不把响应时间当逐证券交易时标。其他116公开功能均可直接 `query` + `report` 按契约原样调用。
- `compare-daily` 输入 `{normalized,context}`，context 含原源已闭市标准栏、标的/复权、显式成交单位、所需日期、明确价格与股数容差。完整同一序列才得 eligible=true，绝不混接不同复权/单位/当前未闭市柱；该验证只用于迁移资格，不能永久双源重复请求。
- `backtest` 输入 `{history,corporateActions,thscode,verifiedTradingDays,closedThrough,initialCapital,feeBps,rules}`。仅未复权 A 股日线与同标的覆盖窗口的复权事件数据；初版拒绝公司行动日期、缺日或错误口径，不把未来复权假装点时信息。rules=`{type:'sma-cross',short:5,long:20}` 或 `{type:'trailing-return',lookback:10,thresholdPct:3}`。库接口可用本地 callback（只传不可变的已完成历史），CLI 不执行外部传入程序。信号只见当时已闭市数据，下交易日开盘假设成交，零/未知量或一价锁定跳过；明确费用、分数化研究仓位、权益/回撤、成交记录。不是券商实盘、完整限价撮合或真实税费模型，不能据此宣称策略收益；官方 DUMP 大规模及公司行动处理后续按资格接入。

### 原指标与源替换映射
| 现有消费 | 现有源 | THS等价候选/限制 | 结论 |
|---|---|---|---|
| 自选股票现价/昨收/涨额/涨幅/开高低/成交额 | 腾讯/东财 | A股snapshot直接字段，百分数原值，股数，不猜普通量比。中文名须meta；批次timestamp只最新上游，单只返回可作为时标候选，仍缺交易状态/实际逐只时效 | 可适配显示；语音/分时/挂盘不能直接替换，待真机 |
| 普通量比、市场状态、每股时标 | 腾讯/东财 | 快照无等价字段；竞价量比不是普通量比 | 保留旧源；按限定目标替换A股竞价栏需两日同口径 |
| 股票分时、历史分钟、均价/分时累量、港美分时/报价与K线 | 腾讯/东财/Sina/AKTools | 官方公开不含股票分钟/tick/Level2及港美行情 | 全部原样保留，不把日K、虚拟或组装时标拼分钟 |
| A股日周月K、MA、成交量柱、十日扫描日K | 东财/腾讯历史 | 日线单股/批量；批量支持1d/1w/1mo(10股/次，最大10年)，前复权可候选，原源股/手转换和复权需A/B、旧完整交易日日历仍需保留 | 优先迁移整段已闭市日K，通过闭市覆盖和逐项比较才使用；十日maxHigh/startClose纯算法保留 |
| 标的检索、名称、市场身份、全市场spot/动量扫描名单 | AKTools、Sina、腾讯、静态字典/缓存 | meta明确资产/交易所，spot分页total为目录数，可能缺组、批次时标不同 | 目录增强；分页完成/身份全量和同日时效及合法额度核实前不得标全市场覆盖 |
| A股日历、跨夜期货/节前预约 | Sina/AKTools原长日历 | THS仅[今-1年,今日]，无未来日期 | 重合区间对账，不直接替换原日历，不猜非交易日 |
| 涨停池/炸板、连板数、封板时间、成交额、行业/涨停统计、盘中分时 | AKTools | 涨停池现价/涨幅/连板/封单/原因，单一涨停时间无first/last语义；炸板open_times/turnover等价但缺行业/首次末次，跌停/天梯/封板晋级率新增 | 部分候选字段，旧缺项保留；分页未全不得覆盖全池 |
| 龙虎榜“上榜原因/解读” | AKTools | THS榜单净买卖、排名、1或3日、涨跌停原因（非上榜原因），比例×100 | 新榜单与原因并行，既有上榜/解读保留 |
| 今日异动原由、异常监控、热股/飙升榜、短线风向标 | 原只有部分涨停/龙虎 | anomaly当日不作历史归因，热度日榜24小时非交易日涨幅，风向标tags非十日动量；连板天梯近30日每档至多四票、不能代全池，次日晋级属未来 | 新增明确来源/阶段/日期，查询与私人报告可用；不得历史回填未来数据 |
| 板块/指数/成分、基金ETF/LOF行情、场外净值/持仓/财务 | 原仅部分指数/基金普通报价 | 公开指数日K近5年，无复权语义，ETF/LOF快照、ETF日K5年且前复权、净值非成交价，字段单位按域 | 增强；未确定单位和标的身份不与旧报价自动混用 |
| 期货期权合约/品种/主次/仓单/持仓/基差/交易时段/日K | 旧静态目录、Sina、AKTools | 公共日K/当日分时，日期夜盘归属由源明确；主连续CU.L8非旧CU0，目录核实；现价语音需昨结、持仓、买卖档、乘数等缺字段；机构持仓不是市场总持仓；历史分时、分钟/小时端内专用 | 当日分时/日K及资料候选；原报价/昨日结算/持仓、历史分钟、会话及乘数保留，日期跨度真实核 |
| 端内专用资金流、高频、成交额预测、ETF资金、筹码、概念、期货F10、事件检索 | 旧合法已有接口 | 13条文档无API Key外部权限 | 不调用、不以其它参数或域名绕过；旧源保留 |

所有“候选”均需账号权限、来源许可、实际历史/延迟/频次、真实源字段和用户入口确认。当前本地报告和既有竞价文件导入是可测试的私人入口，不是新公开网页/不声称取代全部原指标。真实集成后仍保留旧故障备用和不可替源。
