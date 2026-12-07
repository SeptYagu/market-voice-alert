# 分时与日 K 数据源重写：2026-12-07 交接

- 开工基线：`91f3d87`；`main` 与 `origin/main` 同步。
- 提交：`9b288d6`（服务端修复）、`0073ad9`（浏览器只走服务端 + 缺日标记），以及本文档提交。
- 用户指定：WorkBuddy 审查流程已废弃，不派发；门禁通过、推送并核对线上即为完成。

## 事故与根因

用户反馈某只 A 股缺失一整天的数据。线上诊断（北京时间 15:14–15:29）显示：VPS 访问东财全部失败（数百条 `UND_ERR_SOCKET` / `CONNECT_TIMEOUT` / 502），AKTools 每 60 秒超时一次，腾讯正常。浏览器请求链依次为 `/api/eastmoney-kline` 502 ×2、`/api/cache/intraday` 失败 ×3、`/api/aktools` 失败，与打开**历史某天**分时的行为一致。

| 根因 | 位置（修复前） | 说明 |
| --- | --- | --- |
| 历史日分时只能从东财重建 | `server/intradayService.js` | 历史日跳过腾讯，只尝试 AKTools（底层也是东财）和东财 1 分钟 K；腾讯 `minute/query` 只有当天；没有收盘归档，没人看过的那天在东财故障时永远无法重建 |
| 归档缓存键包含浏览器传入的昨收 | `intraday/{code}/{date}-{prevClose}.json` | 昨收稍有不同就找不到已有归档 |
| 日 K 缺日静默 | `storage.js`、`kline.js`、`chartRowController.js` | 过期数据被浏览器当新鲜数据缓存 1 小时；实时价在任何旧柱后追加今日柱，不检查交易日历；`getPrevCloseForDate` 在 T-1 缺失时静默使用 T-2 收盘 |
| 浏览器重复服务端的数据源链 | `src/js/api.js` | 服务端失败被浏览器回退掩盖，最终打到同样不可用的东财；e2e 中 `/api/cache/kline` 被 mock 为 404，只测到浏览器回退 |

**修复依据（实测）**：腾讯 `https://web.ifzq.gtimg.cn/appstock/app/day/query?code=sh600000` 返回最近 5 个交易日的分钟数据（12-01…12-07，每天 267 行，每天自带 `prec` 昨收，行格式与 `minute/query` 相同），不依赖东财。

## 服务端改动（`9b288d6`）

- **解析**：`parseTencentMinuteRows`（与 `parseTencentMinute` 共用的行循环）和 `parseTencentFiveDayMinute`（`src/js/parser.js`）；抓取 `fetchTencentFiveDayMinutes`（`server/marketData.js`，仅 A 股）。
- **分时数据源表** `INTRADAY_SOURCES`（`server/intradayService.js`）：
  - 当天：`tencent-minute` → `tencent-5day` → `eastmoney-trends2` → `aktools-stock_intraday_em`（需 `ENABLE_AKTOOLS_INTRADAY_TICKS=1`）→ `aktools-stock_zh_a_hist_min_em` → `eastmoney-kline-1m`
  - 历史日：`tencent-5day` → `aktools-stock_zh_a_hist_min_em` → `eastmoney-kline-1m`
- **一次请求修补相邻日**：`tencent-5day` 成功后，把响应中其他已完整收盘、且尚无完整归档的日子写入归档（`archiveIntradayDays`）。
- **缓存键**改为 `intraday/{code}/{YYYYMMDD}.json`；旧键（`-{pc}`、`-historical-`、`-latest-`）仍可读取，不删除。
- **昨收**：数据源自带的昨收优先；仅当数据没有昨收时才使用调用方传入的值，并据此重算涨跌幅。
- 历史日所有来源都返回空时，返回空结果但**不写缓存**。
- **收盘归档任务** `server/intradayArchiveJob.js`：
  - 每个交易日北京时间 15:10 之后运行一次，对最近查看过的 A 股代码各请求一次腾讯 5 日分时，并归档其中完整的日子。
  - 最近查看记录由 `/api/cache/kline` 和 `/api/cache/intraday` 路由写入，存于 `cache/meta/recent-chart-codes.json`，上限 300 个代码、14 天。
  - 受 `DISABLE_BACKGROUND_JOBS` 控制。
- **日 K**（`server/klineService.js`）：
  - 数据源表 `KLINE_SOURCES`。
  - 服务端有交易日历缓存时计算 `requiredDate`（今天是交易日时取上一交易日，否则取最近交易日）；某个源的最后一根柱早于 `requiredDate` 时继续尝试下一个源；所有源都缺时返回最好的结果并标记 `coverage.gap = true`（例如停牌）。
  - 响应带 `data.coverage = { requiredDate, lastBarDate, gap, sources }`。
  - `/api/cache/kline?force=1` 强制刷新（分钟周期 10 秒、日周期 30 秒内的结果仍复用）。
- **其他**：`okEnvelope` 透传 `upstreamError`；诊断把 `*.finance.qq.com` 归为 `tencent`（此前显示为 `application`，掩盖了腾讯日 K 失败）。

## 浏览器改动（`0073ad9`）

- `fetchIntraday` 和 `fetchKline` 只调用 `/api/cache/*`；强制刷新带 `force=1`。删除浏览器端的 AKTools、东财 trends2 和 K 线回退，以及 `aktoolsApi.js` 中的浏览器分时抓取函数和 URL 构造函数。解析函数保留，服务端和 e2e 仍在使用。
- `klineCacheSet` 不保存 `stale` 数据；缓存新鲜度从服务端 `generatedAt` 起算。SWR 后台刷新只采用非空、非过期的数据。
- **缺日检测**：
  - `findMissingTradingDates`（`tradeCalendar.js`）要求有覆盖该区间的日历，否则返回 `[]`，不按工作日猜测。
  - `detectKlineGap`（`chartRowController.js`）只在服务端无法检查覆盖时生效（`coverage.requiredDate` 为空）。服务端检查过时以服务端结论为准；`coverage.gap` 表示所有源一致缺失（如停牌），不视为空洞。
  - 发现缺日时，状态栏显示 `缺 YYYY-MM-DD`，并对每个代码每 60 秒最多触发一次 `force` 重载。
  - 与计划的差异：计划是让 `applyLiveQuoteToKline` 返回带 `gap` 标记的结果。实际保持其数组返回值不变（有大量测试固定该行为），改由控制器在合并后单独检测。
- `getPrevCloseForDate` 在日历显示前一交易日的柱缺失时返回 `null`，由服务端使用数据源自带的昨收。
- K 线状态显示数据时间或过期提示；监控页新建行与图表管理器使用同一套状态格式化函数（此前两处文字不同，且监控页不显示过期状态）。
- `_onKlineUpdated`（`app.js`）在 SWR 替换后重新应用实时报价，避免今日柱消失。

## 验证

- 回归测试 `tests/intradaySourcing.test.js` 覆盖以下场景：
  - 事故复现：历史日，东财与 AKTools 全部不可用、腾讯 5 日可用，返回 `tencent-5day`。
  - 相邻日回填。
  - 当天不归档。
  - 旧键读取与昨收补算。
  - 历史日空结果不缓存。
  - 归档任务。
  - 日 K 覆盖穿透与 gap 标记。
  - `force`。
  - `upstreamError` 透传。
- 夹具 `tests/fixtures/tencent/day-query-sh600000.json` 为 12-07 真实抓取的裁剪版，日期平移到测试时钟（2026-09-02…08）。
- 浏览器侧的服务端信封、强刷、过期数据不落盘、缺日检测、强制重载节流、状态文字等均有单测；约 11 个测试浏览器回退链的用例已改写或删除，7 个夹具改为 `{ok:true,data}` 信封。
- 完整 `npm run ci` 退出 0：lint 0 错误 0 警告、QUnit **951/951**、Playwright **80/80**、Vite 构建通过。
- 本机真实网络验证（独立缓存目录）：
  - `sh600000` 的 2026-12-04 分时从 `tencent-5day` 取得 242 点，昨收 10.35。
  - 同一请求为 12-01、12-02、12-03 写入了归档；随后请求 12-03 直接命中归档，没有发起网络请求。

## 线上验收（`49a87da`）

- 诊断接口版本为 `49a87da`。部署后东财仍连接超时、AKTools 仍超时（上游故障持续）。
- `/api/cache/intraday?code=sh600000&date=20261204`：`tencent-5day`，242 点，昨收 10.35，未标记过期。随后请求 `20261203` 直接命中归档（`source=cache`）。
- `/api/cache/kline?code=sh600000&period=1d`：`tencent-modern`，`coverage = { requiredDate: 2026-12-04, lastBarDate: 2026-12-04, gap: false }`，第二次请求命中缓存，耗时 121 ms。
- 重启后的第一次日 K 请求超过 30 秒：东财熔断器尚未打开，服务端会依次等待各个东财主机连接超时，之后才轮到腾讯。这是修复前就存在的行为，熔断器打开后的请求约 2 秒。已在下节修复。

## 补充修复：东财不可达时日 K 首个请求过慢

- 原因：东财日 K 源最多尝试 3 个主机 × 2 次，每次使用 12 秒默认超时，单个请求最长约 72 秒。熔断器需连续 3 个这样的请求才会打开；60 秒冷却后又完全复位，所以东财持续故障期间每分钟左右会重复一轮慢请求。
- 修复（`server/klineService.js`）：
  - 每次尝试超时 4 秒，整个东财源的总预算 6 秒。
  - 一轮内没有任何主机响应（连接失败或超时）时立即打开熔断器；有 HTTP 响应的失败仍按每轮记一次，满 3 次才打开，保留 2026-09-10 主机轮换的设计。
  - 冷却结束后只放一个请求试探东财，其余请求直接跳过；试探失败时冷却时间翻倍（1、2、4……最长 10 分钟），成功则全部复位。
- 回归测试（`tests/intradaySourcing.test.js`）：东财不可达时一次请求即打开熔断器；东财挂起时耗时受预算约束；HTTP 502 仍需 3 轮；冷却后只有一个请求试探，试探失败冷却翻倍，成功后复位。完整 `npm run ci`：lint、955/955 单测、80/80 浏览器测试、build 全通过。
- 线上验收（`811a9c2`，东财仍不可达）：重启后第一次日 K 请求（`sh603019`）耗时 7.5 秒，即东财 6 秒预算加腾讯；随后 `sz002230` 398 ms、`sh601127` 316 ms，均来自 `tencent-modern`，`coverage.gap=false`。修复前首个请求超过 30 秒。

## 遗留与注意

- 东财、AKTools 在 VPS 上的连通性问题本身不在本次范围内。现在只是不再依赖它们来显示最近 5 个交易日的分时。超过 5 个交易日且从未归档的日子，仍需依赖东财或 AKTools。
- 最近查看记录也会收录浏览器端动量扫描请求过的日 K 代码（按最近查看保留 300 个），收盘任务因此可能多请求一些代码，但请求量有上限。
- 浏览器的交易日历在服务端日历接口失败时会回退为工作日；这种情况下，如果服务端也没有日历，节假日后可能误报缺日，最多触发一次强制重载并显示提示。
- 本次未改：实时报价链路、涨停看板闪烁、浏览器交易日历的 AKTools 回退、未再使用的 `/api/eastmoney-kline` 和 `/api/qq-kline` 代理路由。
