# 2026-12-28 监控、涨停看板与运行日志布局交接

## 候选范围

远端 HEAD 实测指向 `main`，源提交 `116f6baf4919598142b608751288478b6f41646c`。使用独立 worktree 与 `codex/astra-layout-20261228`，原维护分支保持原状。此处仅记录待审候选，未合并或部署。具体页面、设计依据、宽度和样式变量见[根目录布局约定](../../DESIGN.md)。

- [监控页](../../src/js/app.js)优先显示搜索、刷新、报价及时效。宽屏显示右栏，窄屏从“播报与提醒”打开[同一套设置](../../src/js/views/settingsView.js)，原生模态不可用时就地展开。
- [自选表](../../src/js/views/monitorTableView.js)与[强势股](../../src/js/views/momentumView.js)按可用宽度重排。控件标签独立，可用键盘开图。联想搜索保留原词典、IME 和批量入口，支持错误态 Tab 重试。只调整图表周期的可访问状态和图表周围布局。
- [涨停看板](../../src/js/limitUpView.js)继续按组增量刷新。表内排序、固定名称、收起后的焦点和选中日期均可核对。日志文档移至 [logs.html](../../logs.html)，由 Vite 第二入口复用同一带哈希的样式，原 `/logs.html`、`/logs.js` 路径和诊断接口保持不变。
- 未改后端、缓存、行情解析、交易时段、播报和提醒判定、鉴权或部署配置。无框架迁移，package.json 和锁文件没有改动。回退可在单独维护分支上撤销此候选提交并重建，无持久化格式迁移。

## 组件核验

2026-12-28 按 npm 稳定标签与 GitHub 仓库核对。下表记录了当次包版本、包声明许可、版本发布日期和可核实的近期提交，时间按 UTC。十个仓库均公开且未归档。提交时间只表示活动记录，不能推断未来维护承诺。当前为 Vanilla JS ESM，沿用原生控件、既有视图和 Lightweight Charts 4.2.3。未安装表中组件。

| 类别 | 核对的包 | 许可 | 发布 | 提交记录 | 项目决定 |
| --- | --- | --- | --- | --- | --- |
| [Sonner](https://github.com/emilkowalski/sonner) | [sonner 2.0.8](https://www.npmjs.com/package/sonner/v/2.0.8) | MIT | 2026-08-09 | [2026-12-21](https://github.com/emilkowalski/sonner/commit/0d32cb4cdab9bba16d373bd2b73450c1ae4a321b) | 依赖 React。沿用现有状态栏、可朗读提示和确认框。 |
| [cmdk](https://github.com/dip/cmdk) | [cmdk 1.1.1](https://www.npmjs.com/package/cmdk/v/1.1.1) | MIT | 2025-03-14 | [2025-10-29](https://github.com/dip/cmdk/commit/dd2250ed608443e8f32bafc5fa2d1d07a3746aa3) | 依赖 React。保留拼音、曾用名、输入法合成与批量代码规则，直接修复现有候选列表。 |
| [Input OTP](https://github.com/guilhermerodz/input-otp) | [input-otp 1.5.0](https://www.npmjs.com/package/input-otp/v/1.5.0) | MIT | 2026-08-18 | [2026-09-10](https://github.com/guilhermerodz/input-otp/commit/cf81845e59ff43c5885c66b4755085a36f071cc1) | 依赖 React。没有验证码流程。 |
| [NumberFlow](https://github.com/barvian/number-flow) | [number-flow 0.6.2](https://www.npmjs.com/package/number-flow/v/0.6.2) | MIT | 2026-07-18 | [2026-12-26](https://github.com/barvian/number-flow/commit/41c1be83b2180b28a4e56c42a8fea37f4cdaad63) | 可用原生模块。连续报价和过期状态需要立即可读，保留无动画的等宽数值。 |
| [Embla Carousel](https://github.com/davidjerleke/embla-carousel) | [embla-carousel 8.6.0](https://www.npmjs.com/package/embla-carousel/v/8.6.0) | MIT | 2025-04-04 | [2026-12-25](https://github.com/davidjerleke/embla-carousel/commit/c543bb7d557d5b5ddc4d781e8d3f3d4785e602bd) | 有独立核心。图表需同时比对，按宽度并排或上下排列。 |
| [dnd kit](https://github.com/clauderic/dnd-kit) | [@dnd-kit/dom 0.5.4](https://www.npmjs.com/package/@dnd-kit/dom/v/0.5.4) | MIT | 2026-12-12 | [2026-12-18](https://github.com/clauderic/dnd-kit/commit/5fb553acf8c1b76812db82f595290903ebd56508) | 有 DOM 版本。仅三个播报字段，原有上下移按钮已支持键盘和触控。 |
| [DayPicker](https://github.com/gpbl/react-day-picker) | [react-day-picker 10.0.3](https://www.npmjs.com/package/react-day-picker/v/10.0.3) | MIT | 2026-12-13 | [2026-12-28](https://github.com/gpbl/react-day-picker/commit/02f601e4aa13f76000761d24f6c677ed0577470f) | 依赖 React。保留原生日期、前后交易日以及同一输入框的编辑状态。 |
| [React Dropzone](https://github.com/react-dropzone/react-dropzone) | [react-dropzone 20.2.3](https://www.npmjs.com/package/react-dropzone/v/20.2.3) | MIT | 2026-12-14 | [2026-12-28](https://github.com/react-dropzone/react-dropzone/commit/d1d4a6e9df6705475fd60af5dee8a8d0db7addf3) | 依赖 React。没有文件上传，CSV、TXT、JSON 使用现有下载。 |
| [TanStack Table](https://github.com/TanStack/table) | [@tanstack/table-core 9.3.8](https://www.npmjs.com/package/@tanstack/table-core/v/9.3.8) | MIT | 2026-12-25 | [2026-12-28](https://github.com/TanStack/table/commit/fd32d8eaf8140fc2c1eba45fa923d50c171a0cf4) | 有无框架核心。现有分组排序、固定、自选增量刷新和图表节点复用已覆盖操作。 |
| [Floating UI](https://github.com/floating-ui/floating-ui) | [@floating-ui/dom 1.8.1](https://www.npmjs.com/package/@floating-ui/dom/v/1.8.1) | MIT | 2026-12-18 | [2026-12-27](https://github.com/floating-ui/floating-ui/commit/267c995f139f2beabf9d38a2e3c5fa2f02ddaddd) | 有 DOM 版本。搜索结果锚定输入框，原生 dialog 管理设置焦点，现有浮层无需定位库。 |

cmdk 可见发布与提交均较早，维护节奏也不适合为本次联想搜索改换框架。DayPicker 另核对 [@daypicker/react 10.0.3](https://www.npmjs.com/package/@daypicker/react/v/10.0.3)，同为 MIT，要求 React ≥ 16.8。

## 回归

环境为 Linux，Node 24.22.3、npm 11.19.1、Vite 5.4.21、Playwright 1.60。基线与候选均用独立缓存、关闭后台作业的本地 Vite 和项目测试夹具。专用浏览器脚本仅允许回环地址及命中的模拟接口。浏览器存储为新上下文，语音和通知均为替身。仓库原有诊断测试使用本地测试服务，内容为脱敏断言所需的构造字符串。

| 项目 | 结果 |
| --- | --- |
| 基线 `npm run ci` | lint 通过，984 项单测、85 项 Chromium 端到端测试和 Vite 构建通过 |
| 候选 `npm run ci` | ESLint 0 错误、0 警告，984 项单测、95 项 Chromium 端到端测试和双入口构建通过 |
| 构建体积 | 原 JS / CSS gzip 为 120.05 / 5.65 kB，候选为 122.59 / 7.40 kB。日志页复用同一 CSS |
| [新增专项](../../e2e/layout.spec.js) | 本地静态构建下 Chromium、Firefox 各 10 项通过。包括断流旧价与警示、键盘搜索重试、设置焦点与回退、TXT / CSV、看板排序固定、图表和日志导航 |
| 排版与图表 | 49 个宽度、241 组状态没有检测到页面横向溢出、可见列错位或画布被裁切。17 个宽度的双图各移动十字线 9 次，34 组中画布顶部位移均为 0 px |
| 可访问性 | 独立工具目录的 axe-core 4.10.3 检查主要页面 60 组、空态等 17 组、权限替身 12 组，所选规则没有报告违规。另测词典请求失败后键盘重试。未将自动扫描当作完整合规结论 |
| 自动工具待判项 | 弹层关闭时的 `aria-controls`、表格被滚动边缘部分遮挡的文字和短文本。另在 34 组状态逐一解析标识引用，计算表格普通不透明文字与背景的对比度，未发现重复或缺失引用，样本最低约 5.71∶1 |

复现时在隔离工作树按锁文件准备依赖和 Playwright 浏览器。指定独立 `MARKET_VOICE_CACHE_ROOT` 并设 `DISABLE_BACKGROUND_JOBS=1`，运行 `npm run ci`。项目原有 jsdom 环境会输出 canvas 未实现的诊断，画布实际尺寸与交互由浏览器验证。最终证据包的 `replay/` 目录含宽度、可访问性、图表与权限测试入口，`index.html` 可离线查看截图与测量。外部审查工具没有加入仓库依赖。

验证中曾发现“触及”和“回踩”的分隔符被丢失，原有两项浏览器用例报错。已恢复原文并通过原测试。日志在 1025–1041 px 缺少横向提示的情况也已纳入专项回归。

## 验证边界

- 仅使用隔离测试数据。未访问用户真实自选、线上 Oracle 或真实行情，未发起系统授权、真实播报或通知，未运行联网集成、线上抽查或发布脚本。
- Chromium 窄屏使用模拟触摸，Firefox 为桌面引擎。WebKit 运行时缺少 GTK 4、Graphene、Harfbuzz ICU、Manette、Hyphen、WOFF2 和 GLES 库。没有更改系统软件源或关闭浏览器沙盒。
- 真机建议用一次性浏览器配置与模拟行情，检查中文键盘、日期选择、横竖屏、系统放大、底部安全区域、表格读屏顺序、弹窗返回焦点。语音与系统通知的后台策略需另在获准的测试环境核验。
- 依照 [2026-12-07 状态记录](../../STATUS.md)和[交接索引](INDEX.md)中已废弃 WorkBuddy 的说明，本次没有调用旧 Windows 审查流程。候选仍待维护方评审。
