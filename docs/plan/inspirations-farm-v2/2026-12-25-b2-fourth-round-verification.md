# B2 第四轮验证记录（U0 + E4/E5/E6/F1/E7）

> 2026-12-25 · 基线 `main@5eb4878`（SQLite v5）。按
> [第四轮补充](2026-12-25-b2-round4-gate.md) 与 [35](35-b2-reading-plan.md) 执行 U0 与 E4–E7/F1。
> 保留三份 Codex 独立脚本与原始报告原样；未新增 v6、未改正式 API 合同、未连接真实 Core/来源/模型/外部服务。

## 1. 测试分母与结果

| 命令 | 结果 |
|---|---|
| `python3 -B docs/plan/inspirations-farm-v2/prototypes/b2-round4-entry.py -v` | 基线 11 项全部失败（含子用例 `failures=14`）；修复后 **11/11 OK** |
| `b2-round3-entry.py` | **5/5 OK** |
| `b2-round2-review.py` | **14/14 OK** |
| Core 全量 `test*.py` | **253/253 OK** |
| Hermes `ops/hermes` | **20/20 OK** |
| Node 隔离专项（`B2_LOOPBACK=1`：今日/岗位/科研回环 + 科研合同/路由） | **16/16 OK，0 skipped** |
| Web `npm test` | **337 通过 / 0 失败 / 2 skipped**（含既有 skip 与默认 `B2_LOOPBACK` 未设的科研回环） |
| Playwright 科研隔离 E2E（`RESEARCH_E2E_MODE=enabled`） | 14 项：**12 通过 / 0 失败 / 2 skipped**（disabled 专属用例） |
| Playwright 科研隔离 E2E（`RESEARCH_E2E_MODE=disabled`） | 12 项：**2 通过 / 0 失败 / 10 skipped** |
| Playwright 科研隔离 E2E（`RESEARCH_E2E_MODE=readonly`） | **1 通过 / 0 失败** |
| `npm run typecheck` | 通过 |
| `npm run lint` | 0 errors（4 warnings：3 条新 `research-view.tsx` exhaustive-deps + 1 条既有 `tests/schedule-routes.test.mjs`） |
| `npm run build` | 通过，含 `/api/research/*` 全部路由 |
| `npm run test:recovery` | `recovery-drill: passed (tasks=2, notes=1, media=1, files=4)` |
| `git diff --check` | 无输出 |

## 2. U0 前置修补（先红后绿）

- **U0.1 精读中与默认读法**：`research/reader.py` 的 `active` 视图改为只取 `rs_read.stage BETWEEN 1 AND 6 AND finished=0`，按 `rs_read.updated DESC, vid` 稳定排序并保留分页；新闻、仅轻读、已完成项与无书签新版本不占位；`setMode` 不改书签，临时切轻读保留原阶段。简报/列表按“新闻强制 news → 人工覆盖 `rs_library.mode` → 该版冻结卡读法 → 默认 light”决定读法；`reading.py` 拒绝把新闻设为论文读法。原 `active` 30+1 分页测试改为先建立真实 `rs_read` 书签，保留分页与跨筛选 cursor 断言。
- **U0.2 版本、导读与快照**：`detail` 无 `iid` 时按 `(wid,vid)` 取最近卡（`day,seq,iid`），新版本无对应卡为 `null`；带 `iid` 校验所属期并在未传 `vid` 时从该期卡选版。`_snapshot` 改为全局数据 + 上海日期指纹（筛选由 cursor 摘要绑定），`detail(snapshot, now)` 在同一读事务复核，过期返回 `snapshot_changed`（服务层 409 `SNAPSHOT_CHANGED`），非法格式 400；`research_app` 把注入时钟传入详情。
- **U0.3 三场景合同对齐**：失败日回退 `issue` 补齐原 `seq`；撤稿行只保留约定字段（不再多塞 `withdrawn`）；未推荐但已收藏/关联/在读取材料 `reason/why` 允许 `null`；Python `contract.py` 与 TS `research-contract.ts` 同步允许 `reason: null`，并在 TS 侧对 `why` 引用只允许该行 `vid`。三场景均通过真实 Core→Node 回环（`research-loopback.test.mjs` 的 edge pages 用例）。
- **U0.4 展示权更新**：用正常 `ingest` 产生同 `wid`、同 `edition` 的 `display=false` 新修订验证；旧简报、收藏、详情与预览叠加最新限制（隐藏标题、payload、why/guide），保留阅读版本、本人笔记与关联，历史 `rs_card/rs_issue` 行不变，无关版本不受影响；撤稿与失权分别处理。
- **U0.5 响应与回执目标核对**：`research-handler.ts` 与 `research-client.ts` 在 POST 成功后核对 `operationId/target/action/revision=expectedRevision+1`，GET 回执核对 URL 中 `operationId`，详情核对 `wid`、显式 `vid` 与 `iid`；错配统一 503/`RESEARCH_UNAVAILABLE`（不解锁、不重试、不覆盖草稿）；`contract.json` 的 command/receipt 作为独立样本，正例使用匹配回执，负例逐字段错配并保留单次请求断言。

## 3. 35 号实施

- **E4 入口与只读**：新增 `src/lib/research-availability.ts`（统一服务端能力矩阵、分区解析、白名单参数链接），`workspace-shell.tsx` 与 `discover/page.tsx` 共用；不新增第五个全局导航，双开默认岗位，仅科研时默认科研，两者关闭保留原三入口；`discover-sections.tsx` 只渲染一个分区子树，切换链接 `prefetch={false}` 且只携带该区白名单参数。`features/research/{query,use-research,research-view,brief-list,work-detail,evidence-panel}.tsx/ts`：请求代次 + AbortController、详情先核 wid/vid、409 保留草稿并重读、失败保留上次内容；只读不写、无推荐不从收藏补、题录不伪装发现。
- **E5 双轨与续读**：`reading-model.ts`、`study-reader.tsx`、`light-read.tsx`、`study-actions.ts`：界面状态与保存状态分开；单篇切换只发 `setMode`，临时查看零写，“恢复本期默认”传 null；轻读无强制输入，“看到这里就好”只发 `setLightDone`；精读六阶段、暂停、`保存并继续` 两条命令（checkpoint→setStage，第二步失败提示“记录已存，书签未移动”并仅核对第二条命令）、原文自报、结束与重新打开；未保存草稿按 `(wid,vid,step)` 保留，切换不串版；新闻隐藏论文控件。
- **E6 关注、关联、显式写与不明结果**：`preferences-model.ts`/`preferences.tsx` 自由标签、匹配词、优先级、读法、暂停、比例与本地匹配预览，非法比例不发请求；`object-links.tsx` 新建/选择关联与解除，不删除材料；`pending.ts`/`research-provider.tsx`/`commands.ts` 跨页面内存注册表按 target 锁、`sending→pending→resolved`、不同 target 独立、同 target 双击一次、409 保草稿、未决可核对、不自动重试；`research-pending-notice.tsx` 在 Shell 中提供跨页核对入口。
- **F1 只预览**：`preview.ts`/`reading-preview.tsx` 结构化分区（来源与版本、机器解释、个人理解、问题与关联、后续行动），只有同版本可引用来源片段进入引用区，草稿标未保存，撤回时警示并保留个人记录；纯文本展示、无 `dangerouslySetInnerHTML`、明确仅预览不写 Obsidian/GitHub，仅主动复制。
- **E7 联合验收**：新增 `tests/support/research-core-host.py`（临时私有 v5 + 合成种子 + 仅测试控制路由）与 Playwright 隔离配置/用例；至少一组走实际 Next API route → 本机 WSGI → 临时 v5，不截命令；覆盖关闭/只读/写开、失败回退、撤稿、精读恢复、丢回执、两标签冲突与恢复幂等。

## 4. 跨层与浏览器证据

### Playwright 隔离 E2E（`playwright.research.config.ts`，端口 3120/3121/3111，独立 `.next-research`）
- `research-navigation.spec.ts`：仅科研时导航四入口且 `/discover` 默认科研、不渲染岗位；今日零科研请求；disabled 模式只显示“探索功能尚未启用”且零 `/api/research` 请求、导航三入口；未登录停在登录页。
- `research-reader.spec.ts`：轻读无必填输入、`看到这里就好` 只发 `setLightDone`；切精读显示六阶段、`保存并继续` 两步推进、`下次继续` 不动书签；`setFinished` 需原文自报与第 6 阶段，结束后重新打开且记录保留；新闻无论文控件；预览分区正确、Escape 关闭；偏好非法比例不提交，保存后当前期卡片数不变。
- `research-writes.spec.ts`：双标签旧修订 409 保留草稿；模拟“Core 已提交、浏览器响应丢失”→ 跨路由到灵感池仍出现未决提示 → `核对结果` 成功 → 返回科研确认笔记只保存一次；`保存并继续` 第二步 409 显示“记录已存，书签未移动”且只发 checkpoint/setStage 两条命令、书签未动；失败日回退显示上一期；撤稿卡显示警示且收藏禁用；新建问题关联成功、解除关联后材料仍在。
- `research-recovery.spec.ts`：真实 Web 路由写入 → 备份（`snapshot.backup`）→ 恢复到新目录 → 新端口 Core 3112 + Next 3122 → 原 operationId 原命令重放返回同一回执，`rs_receipt` 计数 3、`rs_pref` rev=1 无重复；标注材料可读；只读模式下写按钮禁用且已核对回执仍可读。
- `research-visual.spec.ts`：320/360/390/768/1440 明暗共 14 张列表截图、390/1440 明暗 4 张详情截图、200% 等效 `detail-zoom200.png`，均无横向溢出；键盘 Tab、Escape 关闭对话框并恢复焦点。截图目录：`docs/plan/inspirations-farm-v2/screenshots/b2-round4/`。
- 真实链路：所有 Browser→`/api/research/*` Next route→`research-handler` 真实 adapter→本机 `127.0.0.1` WSGI→临时 SQLite v5 临时 Python host（`tests/support/research-core-host.py`），未使用 `route.fulfill` 代替真实 Core 数据（仅冲突注入与响应丢失注入为故障模拟）。

## 5. 原型对照与偏差

- 采用 30 号视觉体系（暖白明色、墨绿暗色专注、卡片圆角与 D 色板），复用现有 Shell、导航、主题、焦点与对话框基础设施，未直接复制 HTML 原型的全局变量与静态实现。
- 与原型截图逐屏对照：
  - 桌面简报/手机简报：沿用暖白底、浅绿 hero、胶囊视图切换、卡片圆角、右侧“精读书签/我的关注”栏（移动端单列）。偏差：未复刻原型中的装饰性山景插画与固定 4 条演示数据，改为真实合成数据；导航复用现有 Shell（顶部品牌/日期/记一笔/外观/退出与底部手机导航），不增加原型中的“我的关注”顶栏按钮到全局导航，改为科研页内按钮；视图标签使用 `brief/active/later/saved/linked` 真实数据。
  - 精读暗色：复用 D 暗色变量（`--farm-canvas/paper/ink/green`），保留六阶段胶囊、阶段卡、右侧关联/预览栏。偏差：原型中的“阅读助手”角色按钮未实现为独立面板（35 文档未列入 E5 范围，原型角色为演示性）；“全文片段”仅当导入材料提供同版本引用时显示，合成题录不显示。
  - 轻读：暖色提示卡换用现有 `--farm-green-soft` 变量；同样无必填输入。
  - 我的关注：保留方向行、优先级/读法下拉、比例三栏与“保存下期偏好”。偏差：增加每期条数字段与本地匹配预览，未做“天文学高频轻读”固定示例文案。

## 6. 未运行项与残余风险

- 真机（鸿蒙等）、真实 IME、读屏、外部 E2E、真实 Core/来源/模型/Hermes/飞书/Obsidian/生产部署均未运行。
- 未进入 36 或 C1–C3；未修改 SQLite v5 schema、正式 API 合同或 Hermes。
- 残余风险：交互 UI 尚未接入 36 的真实来源与归档；草稿仅在会话内存，刷新即丢；部分原型示例（AI 助手角色按键）保持原型级说明性内容。

## 7. 回退

- 未改数据库结构；可回退本轮 Web/Python 变更而不降级 v5。
- 回退点 `main@5eb4878`；保留三轮 Codex 独立脚本原样。
