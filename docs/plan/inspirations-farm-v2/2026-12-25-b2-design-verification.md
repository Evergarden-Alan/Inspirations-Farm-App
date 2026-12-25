# 2026-12-25｜B2 设计与原型检查（非产品验收）

`main@d8af9e6`，本次设计在 `docs/plan/inspirations-farm-v2/`，未提交。本人要求的双轨读法写入 [28](28-b2-research-brief.md) 和 [30](30-b2-experience.md)。检查对象是设计片段与本地 HTML；**不是 Claude 的产品实现，也不是对 B1c 或 B2 的联合复核**。

## 可复现命令

从仓库根执行。脚本使用本机已有依赖；建议先检查脚本与 33 的代码块，第二个脚本在本地执行 33 内的纯 Python 片段。`--screens` 会覆盖五张本次原型图，单纯复测可省略。

```sh
node docs/plan/inspirations-farm-v2/prototypes/b2-review.cjs --screens
python3 -B docs/plan/inspirations-farm-v2/prototypes/b2-contract-check.py
git diff --check
```

| 对象 | 实际结果 | 范围 |
|---|---|---|
| [离线 HTML](prototypes/b2-research.html) | `count: 126, flows: 14, errors: []` | Node Playwright 离线 Chromium；320/360/390/430/768/1024/1440 × 日夜 × 9 个横向溢出检查（5 种列表、精读、轻读、仅题录、设置）。14 次同一交互流程，不是 126 个产品功能用例 |
| 交互 | 14 组走完，无页面异常或非文件请求 | 版本对照、精读批注、切读法、回书签、助手与预览、关联、结束与重新打开；轻读无必填、摘要与本人自报分开、题录记疑问、资讯不出现精读、新增方向和比例校验 |
| [31](31-b2-design.md) SQL + [33](33-b2-ingest-plan.md) 纯片段 + [36](36-b2-pilot-plan.md) 投递 SQL | `5 mode, 3 blend, 15 tables, 5 rejects, 4 outbox assertions, memory copy OK` | 按仓库 SCHEMAS[4] 建内存库；进程内临时注册候选结构，比较原 v4 inventory、新表主键顺序、5 个错误拒绝、抢占/过期回执、SQLite 内存副本逐表内容、FK 和 integrity。非实际迁移模块、非真实停写恢复 |
| 文献来源 | 阅读 [29](29-b2-sources.md) 所列官方政策与文档 | 未连接真实订阅与数据 API，不代表当前网络可用、抽检准确率或许可已批准 |

浏览器初次在沙箱内启动被阻，获批后运行本地离线脚本。初版截图有上一屏提示遮住按钮，已随切页清除并重拍。预览：[桌面](prototypes/b2-desktop.png)、[手机](prototypes/b2-mobile.png)、[深读](prototypes/b2-study.png)、[轻读](prototypes/b2-light.png)、[配置](prototypes/b2-preferences.png)。

**未运行**：真实 Web、Core 新版、前后端联调、生产连接、真实模型、外部论文采集、Hermes/飞书、Obsidian、真实跨端持久化、鸿蒙真机、真实输入法、读屏、200% 放大、正式 V14。B1c 遗留以仓库最新验证记录为准。本轮未改产品代码，未运行产品全套回归。按 [32](32-b2-roadmap.md) 先放行独立小包，不能一次批准整个生产链路。
