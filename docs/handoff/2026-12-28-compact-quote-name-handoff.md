# 极窄屏监控行名称换行边界

- 现行正式 `4cd36ee` 与仅修行情调度的 `e83c466` 在同一 GitHub Ubuntu/Chromium 既有布局用例均于320px重复失败。候选 [52402484762](https://github.com/SeptYagu/market-voice-alert/actions/runs/52402484762)、正式基线 [52402935669](https://github.com/SeptYagu/market-voice-alert/actions/runs/52402935669)。安装产品已声明的 Noto CJK 仍失败 [52403331233](https://github.com/SeptYagu/market-voice-alert/actions/runs/52403331233)。
- 真实字形诊断 [52403774524](https://github.com/SeptYagu/market-voice-alert/actions/runs/52403774524)：名称格宽82px，前六字符 x53–124.23 / y630，末字“续”重新从x53 / y651起，整整21px行差。34px强制窄格阳性对照3行。不是字体矩形误判。
- 只在原有23rem极窄屏断点将行情价格网格最小轨宽从5.5rem调至5rem；腾出8px而不改44px操作轨道、字号、任何颜色/主题、较宽屏样式。不开启截断、隐藏或缩小字体。既有全宽度布局测试原样保留，新增320px混排名称与可见价格范围、操作轨宽和字号断言。
- 全部正式门禁须通过才与已合格报价逻辑一起发布。真实用户设备、账户及行情未参与。
