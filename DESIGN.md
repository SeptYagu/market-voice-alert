# 股票期货监控助手 · 页面布局约定

## 使用场景与依据

盯盘时先核对标的、现价、涨幅和时效，再展开图表、订阅播报或调整提醒。保留三种主题的红涨绿跌与带符号的涨跌幅，也保留能同时展开多行的分时和 K 线。原页面把播报和提醒完整排在报价上方。固定五个模拟标的时，390 × 844 的首行从 y = 1109 px 开始，第一屏看不到价格。

本项目只使用 [Carbon Spacing](https://www.carbondesignsystem.com/building-blocks/foundations/spacing/overview) 的间距体系。2026-12-28 核对了 Spacing scale、Stacking 和 Designing with space。小间距能分出紧凑的行内关系，较大间距能隔开列表和设置，两者可共用现有 CSS 变量而无需引入组件运行时。断点、列宽、字色、圆角、触控目标及哪些操作展开均为项目决定。

也核对了 [Apple HIG Layout](https://developer.apple.com/design/human-interface-guidelines/layout)、[Material 3 Canonical layouts](https://m3.material.io/foundations/layout/canonical-examples/overview) 与其[自适应布局说明](https://developer.android.com/develop/ui/compose/layouts/adaptive/canonical-layouts)、[Fluent 2 Layout](https://fluent2.microsoft.design/layout)、[Atlassian Spacing](https://atlassian.design/foundations/spacing) 和 [Ant Design Layout](https://ant.design/docs/spec/layout/)。多行图表必须并存，排序后仍要保住原行和焦点。页面采用流式主列、固定设置列和表内重排，没有叠加其他栅格或间距单位。

## 阅读与操作顺序

| 入口 | 第一眼与主操作 | 收窄或内容过长时 |
| --- | --- | --- |
| `/#/` 监控 | 添加、刷新、最近更新与失败提示紧挨行情表。现价和涨幅靠右。下一组是 10 日强势股，明确区分当前涨幅、峰值和回踩。 | 名称可换行，代码和现价保留。用“明细”读开盘、量比或成交量、成交额或持仓。空列表可回到搜索框。 |
| 自选操作 | “选择”用于批量处理，“订阅”供播报和提醒共用。代码按钮或行内空白打开图表。 | “批量与导出”保留选择、删除、CSV 和 TXT。勾选、固定、删除不触发行展开。确认框默认聚焦取消，关闭后返回入口。 |
| 播报与提醒 | 宽屏右栏与自选面板顶对齐，语音和提醒分开成组。 | 页首同名入口把同一套控件移入原生 `dialog`。Esc、关闭按钮或切换页面可退出。缺少 `showModal` 时在文档内展开。 |
| `/#/limit-up` 涨停看板 | 日期、刷新和选择就近分组。顶部汇总所选交易日、更新时间和异常。每组独立排序，空的置顶组仍显示数量。 | 13 列保留，表内滚动。名称固定，价格、涨幅和连板数靠前。滑向后面的成交额、封板时间、龙虎榜时图表保持在可视范围。 |
| 行内图表 | 分时在前，K 线在后，保留周期、刷新、收起和十字线读数。 | 双图上下排，画布高各 360 px，只有 K 线的强势股高 320 px。预留读数换行空间，鼠标移动时画布不跳。 |
| `/logs.html` 运行日志 | 同主题的独立文档。先看来源、级别、筛选与刷新，保留导出和隐私说明。 | 说明按需展开，表内可按方向键滚动。长路径在单元格内换行。返回监控沿用浏览器原自选和主题。 |

自选表、强势股表及标题面板左右边缘对齐。每张表的可见列头与对应单元格共用列宽。全页最大宽度 `--page-max` 为 100rem，日志主体为 80rem，均居中。行情表与设置之间的空隙等于页边距。主操作实色，次操作描边，展开入口显示方向和展开状态。异常行情在行内显示“未更新”，同时在状态栏汇总，原有可用报价和精度保留。

### 断点

以下以浏览器默认 16 px 和 CSS 视口宽度说明，边界列出相邻整数像素。正式值见 [src/style.css](src/style.css)。

| 宽度 | 约束和处理 |
| --- | --- |
| ≥ 1408 px（88rem） | 设置列宽 20rem，外边距与列距各 32 px，主要面板内边距 24 px。 |
| 1216–1407 px | 设置列 19rem，外边距和列距各 24 px。在 1216 px 时自选面板尚有 840 px，能容纳选择、代码、名称、订阅、价格、涨幅、开盘、量、额和操作。1216–1248 px 仅名称列左右内边距从 8 px 改为 4 px，避免混排标准名称换行。≤ 1215 px 收为一列。 |
| 896–1215 px | 仍有完整表头和并排双图。896 px 时可用面板宽 864 px。≤ 1024 px 外边距从 24 降到 16 px。 |
| 673–895 px | 导航另占一行，双图改成上下。名称与代码、现价与涨幅分别并为两行。673 px 时表内宽 639 px，三处 44 px 操作区及其余四个数值列用 528 px，名称仍有 111 px。 |
| ≤ 672 px（42rem） | 留出搜索与刷新的整行空间。选择、订阅、删除独立可点，次要数据用“明细”展开。强势股额外保留固定按钮及峰值、回踩、行业和原因。 |
| ≤ 432 px 与 ≤ 368 px | 先将主题按钮收为有名称的图标，再减小页边距并隐藏冗余图标。≤ 328 px 外边距再从 8 px 改为 4 px。320 px 下自选行内宽 310 px，减去三个 44 px 热区和不变的 88 px 现价列，名称尚有 90 px。 |
| 独立滚动区 | 看板表最小宽 74rem，日志表最小宽 60rem，计入边距、边框和滚动条，分别在 ≤ 1248 和 ≤ 1056 px 提示横向查看。表格外的页面不横向滚动。 |

## 可追踪的样式变量

唯一的页面样式入口为 [src/style.css](src/style.css)。`--space-01` 到 `--space-10` 对应 Carbon 同编号 spacing，依次为 0.125、0.25、0.5、0.75、1、1.5、2、2.5、3、4 rem。项目中的语义映射、颜色和字型如下。

| 用途 | 可引用变量与解析值 | 使用位置 |
| --- | --- | --- |
| 同组与跨组 | `--control-gap` → `--space-03` = 8 px。 `--section-gap` → 05 / 04 = 16 / 12 px | 工具栏按钮、设置控件，`.market-content`、`.settings-content`、`.lu-groups` |
| 页边距与内边距 | `--gutter` → 07 / 06 / 05 / 04 / 03 = 32 / 24 / 16 / 12 / 8 px。 `--panel-pad` → 06 / 05 / 04 / 03 = 24 / 16 / 12 / 8 px | `body`、`.monitor-layout`，工具栏、设置、图表和日志面板 |
| 控件与行 | `--control-height` 为 2.25rem，粗指针或 < 896 px 改用 `--touch` = 2.75rem。表体行最小高度 09 = 48 px | 输入框、按钮、选择和订阅标签。紧凑表内代码按钮至少 24 px 高，名称及非控件行区也可点开同一图表 |
| 字型 | `--title` 650 18px/1.5，`--body` 400 14px/1.5，`--meta` 400 13px/1.5。窄屏辅助信息 12 px | `--body-font` 优先系统中文字体。`--number-font` 优先等宽字体，现价加粗至 650 并右对齐 |
| 表面与文字 | 暖米、浅色、深色依次为 `--card-bg` #fff / #fff / #2a2a3e，`--text-color` #242423 / #172332 / #f2f3fb | `.panel` 与正文，浅色沿用暖米的白色面板 |
| 主操作与状态 | `--btn-bg` #ab460e / #165ec4 / #9ac3ff，`--accent-color` #a5440c / #1657ae / #a2caff | 添加按钮与标识，当前导航、焦点环和展开状态 |
| 报价 | 暖米和浅色 `--up-color` / `--down-color` 为 #bf2836 / #04734e，深色为 #ff9299 / #61dcab | 行情、强势股和涨停表。符号和文字保留含义，失效行另有 `--warning-bg` 和 `--warning-color` |

## 组件取舍

沿用原生 ESM、原生输入和按钮、项目自有搜索与批量导出、确认框、提示、表格增量更新及锁定的 Lightweight Charts 4.2.3。原有视图共同使用 [ui.js](src/js/views/ui.js) 的文本节点、焦点恢复、选择热区和图表按钮。搜索框仍走原有词典、拼音和 IME 流程，反馈状态与单层候选列表分开，词典失败时可 Tab 到重试。未新增产品、测试或构建依赖。十项候选对应的版本、许可、维护和取舍见[交接记录](docs/handoff/2026-12-28-market-layout-handoff.md#组件核验)。

## 渲染验收

日期为 2026-12-28。基线为 `116f6baf4919598142b608751288478b6f41646c`。截图路径相对本次随交付的浏览器证据包，版本、完整测量、运行脚本与校验清单一起保存。固定在上海时间 2026-06-05 14:35:20，使用同一份三只股票、两份期货、两条强势股、合成分时与项目 K 线夹具。每次新建浏览器上下文，行情、日志和设备接口由本地夹具响应。基线通过 Vite 本地服务获取，候选用本地构建的 `dist`，均为回环地址。

| 任务和视口 | 证据位置 | 观察 |
| --- | --- | --- |
| 监控 1440 × 960，暖米 | `baseline/desktop-monitor.png`、`candidate/desktop-monitor.png` | 首行上边缘 561 → 298 px。主面板宽 1024 px，设置 320 px，顶边同在 88 px。 |
| 监控 390 × 844，暖米 | `baseline/mobile-monitor.png`、`candidate/mobile-monitor.png`、`candidate/mobile-full.png` | 首行 1109 → 365 px。首屏完整五行，原为零。明细、批量与设置均可操作。 |
| 监控 320 × 812，浅色 | `candidate/compact-monitor.png`、`states/320-light-long.png` | 首行 1148 → 357 px。长名称另测，123456.78 保持一行。 |
| 看板、日志与图表 | `candidate/mobile-board.png`、`candidate/dark-board.png`、`candidate/mobile-logs.png`、`candidate/desktop-charts.png` | 390 px 看板首行 549 → 517 px，1440 px 为 344 → 354 px。允许表内滚动，键盘可达。 |
| 边界两侧 | `widths/watch-672.png`、`widths/watch-673.png`、`widths/watch-895.png`、`widths/watch-896.png`、`widths/watch-1215.png`、`widths/watch-1216.png` | 先恢复次要列，再恢复完整表头，最后恢复设置列。1215 和 1216 px 的自选面板分别为 1167 和 840 px。 |
| 滚动与错误 | `states/390-warm-board-scroll.png`、`states/390-warm-stale.png`、`accessibility/390-warm-drawer.png` | 滚动后名称与画布可见，行情失效保留旧值和文字警告。关闭设置回到触发按钮。 |

Chromium 148.0.7778.96，默认缩放 100%，DPR 1。Firefox 150.0.2 复验交互，窄屏按响应式窗口验证。49 个宽度、241 组状态检查覆盖 320–1920 px。曾发现平板次要列重叠、窄屏数值拆位、图表十字线使画布跳动、日志提示提前消失，均已调整并复测。[浏览器测试](e2e/layout.spec.js)固化了十项交互和几何回归。

移动视口和模拟触摸无法替代真机。待核对 iOS Safari / Android Chrome 的软键盘、系统字号、安全区域、原生日期控件，以及 VoiceOver / TalkBack 对重排表格和弹窗的朗读。WebKit 在本环境缺少运行库。真实语音、通知授权、后台行为及线上服务均未连接。见[交接中的验证边界](docs/handoff/2026-12-28-market-layout-handoff.md#验证边界)。
