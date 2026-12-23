# 07｜S0 启动核对单与执行交接

**状态：未授权实施。** 本页是对 [原 S0 五项详细计划](../security-data-integrity-2026-12-07/03-implementation-plan.md) 的只读核对与补充提案，不是第二份独立的执行顺序。原 [V00 验收](04-acceptance.md) 未通过，不能提前写 S1–S4 代码级子计划。

## 1. 2026-12-23 已核对的本地事实

| 项目 | 结果 | 对开发者的影响 |
|---|---|---|
| 应用与代码 | `main@0cbfec4`，应用在 `inspirations-farm-app/` | 旧设计基线吻合；文档尚在工作区，移交前确保两个目录同在 |
| 本地运行时 | Node `v26.15.1`，npm `12.2.3`，加载 `tests/register-hooks.mjs` 成功 | 旧文档的 Node 快照不是本机现值；本机通过不代表 CI 或部署已验证 |
| 锁文件快照 | Next `16.2.9`、React `19.2.4`、Mermaid `11.16.0`、DOMPurify `3.4.12`、KaTeX `0.17.0`、sharp `0.34.5` | 这些是输入版本，不是推荐目标。旧计划版本和审计结果不能代替实施日复核 |
| 测试工具 | 当前脚本有 `test/typecheck/lint/build`，尚无 `test:github` 和 `test:e2e` | 按 Task 1 和 4 创建后才运行，不能把缺少脚本记作测试通过 |
| Next 本地指南 | 原计划指定的 `18-upgrading.md` 与 `version-16.md` 均存在 | 变更前仍需按应用 AGENTS 阅读当时安装版本的指南 |
| 未核实 | 目标测试仓库与授权、部署运行时、网络通道、鸿蒙真机 | 未创建、未连接测试资源，未运行集成测试或产品测试 |

## 2. 必须先处理的差异

**版本判断不足。** 旧 S0 的 `>=22.12.0` 是其依赖下限，不能证明现有测试入口可用。`tests/register-hooks.mjs` 使用 `node:module.registerHooks`，Node 22 系列从 22.15.0 提供该 API（Node.js 官方《Modules: node:module》，`module.registerHooks(options)` 版本记录）。保留原依赖下限，另加真实加载检查；不要只把数字改高就宣称兼容。执行者在仓库根对本地与 CI 各跑一次：

```sh
node --version
npm --version
node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types --import ./inspirations-farm-app/tests/register-hooks.mjs --input-type=module -e 'import { registerHooks } from "node:module"; if (typeof registerHooks !== "function") throw new Error("missing registerHooks"); console.log(process.version, "test loader ready")'
```

预期：输出运行时和 `test loader ready`，退出 0。若失败，停止并先评审工具链，不能去掉测试钩子。部署运行时另核对构建与运行所需能力，不假定构建环境等同于测试环境。

**文档基线已变化。** 后续如果单独提交规划文档，HEAD 不再等于 `0cbfec4`。记录新 HEAD 和与原基线的差异；确认为纯文档变化后申请从新基线执行，不得切回旧提交覆盖用户工作。存在代码差异则重新复核影响范围。

**隔离需覆盖整个测试进程。** 不能只约束 GitHub 测试脚本，浏览器服务也须使用指定的隔离配置、独立实例和合成数据。测试进程不能加载生产配置或回退到真实库；无法证明隔离则停止。开发服务的渲染测试不能替代 S1 生产模式 SW 测试。历史提交示例的署名不是执行指令，实际提交与署名必须获本人确认。

## 3. 授权与执行清单

- [ ] 本人明确同意启动 S0 并创建 `fix/security-data-integrity`，确认起点。不要自行创建 worktree 或改动已有分支。
- [ ] 确认已初始化的独立私有仓库 `inspirations-farm-test-vault` 与专用最小权限配置；本人通过环境准备，聊天与报告不含凭证。明确允许测试写入该仓库。未就绪时停在旧 Task 1，不扩大权限。
- [ ] 依赖下载、目标版本变更、浏览器安装和必要网络操作分别确认。资源创建、付费、正式部署、推送均不随 S0 自动授权。

| 顺序 | 读原计划的哪一段 | 进入下一步前必须留下的证据 |
|---|---|---|
| 1 | Task 1 · 隔离 GraphQL | 无授权和错误目标零请求，缺 HEAD 零写入，正确隔离库单次提交和四路径回读成功 |
| 2 | Task 2 · 样例与记录 | 新样例先失败后通过，旧用例无回退，创建阶段进度与经验记录 |
| 3 | Task 3 · 框架升级 | 检查加载器、升级前后四项质量命令、版本差异、动态路由结果 |
| 4 | Task 4 · 渲染升级 | 隔离浏览器服务、渲染依赖升级前后图表和公式正常、原始 HTML 不执行 |
| 5 | Task 5 · 依赖与验收 | 审计与适用性结论、全量回归和隔离测试、V00 证据、剩余风险 |

每个命令块从仓库根单独开始，避免前一段 `cd` 改变下一段 `npm --prefix` 的目录。失败保留实际结果和未执行项，回退仅处理本包改动。只有五项及原 Completion Gate 均通过才申请编写 S1 详细计划，仍不等于允许实施 S1。

## 4. 交给下一位开发者的短指令

> 先读 `docs/plan/inspirations-farm-v2/07-s0-handoff.md`、`README.md` 和原 S0 计划。仅在获得显式授权后，执行首个未通过且前置齐全的 S0 步骤。不要并做新功能，不要触碰真实知识库、生产任务或云配置。报告实际版本、步骤、命令和脱敏结果、文件清单、未运行项、停止原因与下一步。未经单独批准不提交或推送。
