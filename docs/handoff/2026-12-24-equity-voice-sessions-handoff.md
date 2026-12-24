# 港美现货股票智能播报：正式节假日与提前收盘

**状态：完整门禁已通过，待正式发布与公网版本核对。** 基准 main `ff7af84b3343a9335dc758b7ae0b70e9adfd097a`；开工前 FF-only 已同步。只处理原本定义为常规连续交易时段的智能语音判定。未修改行情抓取、期货时段、缓存和部署。

## 复现与处理

- 2026-12-24 07:17:33Z 公网诊断 `version=ff7af84`、`persistenceError=false`；公网首页页脚同版，日志页正常返回。07:19:26Z（香港 15:19）同版代码对港股返回交易中、允许语音。港交所 [CT/191/26](https://www.hkex.com.hk/-/media/HKEX-Market/Services/Circulars-and-Notices/Participant-and-Members-Circulars/SEHK/2026/ce_SEHK_CT_191_2026.pdf) 明确当日下午没有交易。纽约 12/24 13:01 ET 在同版代码也会被判为交易中（定时夹具，并非已观察到实际用户播报）。
- 以交易所当地日期纳入 [港交所 2026](https://www.hkex.com.hk/-/media/HKEX-Market/Services/Circulars-and-Notices/Participant-and-Members-Circulars/SEHK/2025/ce_SEHK_CT_075_2025.pdf)、[2027](https://www.hkex.com.hk/-/media/HKEX-Market/Services/Circulars-and-Notices/Participant-and-Members-Circulars/SEHK/2026/cc_SEHK_CT_077_2026.pdf)、[NYSE 现货](https://www.nyse.com/trade/hours-calendars)、[Nasdaq](https://www.nasdaq.com/market-activity/stock-market-holiday-schedule) 的已公告例外。港股半日常规连续时段至 12:00，美股半日至 13:00 ET；美东日期不会被北京跨午夜覆盖。港股半日中午仅持港股时提示「已收盘」，并按既有策略一次性结尾播报、保留启用偏好。非半日午休、多市场并行与手动关闭智能调度均保留。无新依赖、调度器、网络请求、权限或数据迁移。
- 日期表只覆盖已核验的 2026/27 两年；表外仍沿用旧工作日资料，不能宣称是永久节历、不涵盖突发停市。这里不声称涵盖收市竞价实际逐笔、延长交易、期货或提前收盘日的历史图/归档完整性；正式档案应另用真实行情复验。本次只读允许的公开诊断，不由上游失败日志推断最终某用户行情出错。

## 验证与部署边界

- 修复前针对性调度回归红，修复后绿；半日 12:00 原误报「中午休市」的独立回归也先红后绿。lint 0、完整 QUnit 968/968，生产 build 通过。
- 云端原生 Firefox ESR 153.9.0 各跑 4 个基线/候选场景：使用项目真正的语音按钮、控制器和调度模块，真实指针点击；注入合成报价及测试时钟，仅记录文本调用，不产生声音。香港 12/24 下午、美东 12/24 14:00：原版均发出测试报价，候选均保持启用但静默。港股中午提示「中午休市」→「已收盘」且保留最后一次快照，普通 12/23 午后两版均正常；这不是实盘用户会话或扬声器验收。
- 云电脑首次正式 Chromium E2E 因锁定 headless-shell revision 1223 缺失、标准 CDN 403 未完成；独立 Firefox 不能替代该门禁。按云电脑优先、GitHub 后备原则，已在一次性隔离测试分支成功补跑全部现有 `npm run ci` 门禁。冻结产品提交 `f1d9d3ce4facfa3b5adc31f9fc1ada0a358b5c69`，测试子提交 `1fd202b44043612f00ba0d0ccfeb3d9d41fde078` 只额外含隔离工作流。标准 Ubuntu 24.04 runner、Node 24.24.0、锁定 Chromium Headless Shell 148.0.7778.96（rev 1223）；安装完成后仅回环网络、独立缓存、无用户数据、非 root 测试。官方 [Actions 51537153129](https://github.com/SeptYagu/market-voice-alert/actions/runs/51537153129)，job 159277058444，所有步骤成功：lint、968/968 QUnit（skip0/fail0）、82/82 Playwright Chromium（47.8s）、Vite 生产构建（54 模块，3.10s）通过。
- 本次正式提交仅在上述冻结产品基础上补记验收结果；产品源代码、测试、配置与通过门禁者完全一致，一次性工作流不进入正式版本。记录时仍未推送主分支或核实新版本上线；上线后另核对公网诊断及首页页脚版本，不把隔离测试当作实盘会话验证。
- 安装锁定依赖时 npm audit 报告 13 项依赖漏洞（2 中、9 高、2 严重）；本次未更改依赖或锁文件，不代表漏洞已修复或被本次改动引入，另行核查受影响面和兼容性。按 2026-12-07 交接记录的用户指令，不派发已废弃 WorkBuddy 审查。
