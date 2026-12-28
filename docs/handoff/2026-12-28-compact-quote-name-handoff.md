# 极窄及侧栏临界监控名称换行

- 正式 `4cd36ee` 与仅修行情调度的 `e83c466` 在同一原 GitHub Ubuntu/Chromium 门禁于320px重复失败 [候选52402484762](https://github.com/SeptYagu/market-voice-alert/actions/runs/52402484762)、[正式基线52402935669](https://github.com/SeptYagu/market-voice-alert/actions/runs/52402935669)。安装 Noto CJK 后仍失败 [52403331233](https://github.com/SeptYagu/market-voice-alert/actions/runs/52403331233)；[52403774524](https://github.com/SeptYagu/market-voice-alert/actions/runs/52403774524) 实际字形证明末字换行相隔21px。曾缩窄价格轨道的 `aac833a` [52404288101](https://github.com/SeptYagu/market-voice-alert/actions/runs/52404288101) 暴露大额现价拆位，同时旧布局另有1216px名称换行；该候选未发布且不复用。
- [52405721141](https://github.com/SeptYagu/market-voice-alert/actions/runs/52405721141) 对旧样式与实际CSS提案进行真实 Chromium 前后测量：21宽度×普通/123456.78大额价两场景。320px 混排名称列82→90px、价格仍88px；1216px 名称列99.047px不变、左右padding 8→4px。标准名称一行全部可读；所有价格完整一行，三操作宽44px，页无横向溢出、面板对齐。长名称允许原有换行，不隐藏或截断。
- 仅在≤328px把现有页外边距8→4px，及1216–1248px调整名称列内边距。保留全部原测试断言，新增紧邻两宽度边界的名称、价格、触控及字号断言。色值、主题、字体、价格轨道、正常断点不变；390、896、1280、1440px实际PNG截图前后SHA相等。无真实用户数据、声卡、通知、订单或交易。
- 正式发布仍须经完整原CI（包含原大额价、长名、跨宽度、布局交互及新增专项），不以诊断代替门禁。
