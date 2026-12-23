# S3 Pre-flight｜外部带入任务与 ID 保留

**最新结论：B 方案已生效，外部 ID 样本通过。** 请先看 [S3 切换与复核记录](../../../../docs/plan/inspirations-farm-v2/2026-12-23-s3-rollover.md)。下方是切换前的两轮证据。生效脚本隔离重放的新建、补空产物与 `candidate-create.md`、`candidate-merge.md` 逐字节一致。线上首次定时执行未验证。

依据 [S3 前置门](../../../../docs/plan/security-data-integrity-2026-12-07/phase-3-implementation-plan.md)。**是否通过必须看实际生成的 before/after 和来源，不以测试用例通过数代替。** 本目录内所有日记正文均为合成测试内容，不得把带测试任务的文件放进真实 Obsidian。

## 测试输入与判据

- `previous.md` → 隔离目录 `Journal/Daily/2026-12-22.md`。昨日杂记明确继续「校对样章」与两个子任务；第四项仅未完成，不得自动带入。每项的 UUID 都不同。
- 新建（create）：次日 `Journal/Daily/2026-12-23.md` 不存在。
- 补空（merge）：在另一个独立环境将 `empty.md` 作为同名次日日记，日程空，杂记有一行哨兵。其他章节必须原样保留。
- `expected.md` 是手工构造的补空参考答案，**不是 Hermes 实际输出**，不向被测任务提供。`rollover-fixtures.test.mjs` 同时覆盖丢 ID、换 ID、重复、互换、错误日期、误带未完成事项、非 Tab 缩进和修改原有杂记。禁止通过编辑回放结果修正失败。
- 检查父任务与两个子任务的文本对应关系、ID 原样保留且唯一、真实 Tab、未勾选、仅在当日日程内出现。不要求 `🔄`，它不是身份标记；也不根据顺序认任务。验证器只检查任务身份与结构，不负责证明文件来源。

```sh
cd inspirations-farm-app
node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types --import ./tests/register-hooks.mjs --test --test-isolation=none tests/rollover-fixtures.test.mjs
```

## 来源与隔离边界

2026-12-23 切换前核对服务器当时启用的 Hermes「每日日记带入」（07:30 Asia/Shanghai），`script=null`，没有绑定技能。任务基于提示词，不是静态搬运脚本。旧提示词要求明确顺延、真实 Tab 和不覆盖既有内容，但未明确规定块 ID。本机和服务器可达日记历史均未找到带持久 ID 的原始样例，真实的空日记不能作为通过证据。

| 项目 | 记录 |
|---|---|
| Hermes 本地版本 | `c3af30393f` |
| 任务原提示词 SHA-256 | `9e3a969ac7beebb2b09a831ebf293192ca0f2be4e68caa434861614244c7b074` |
| `previous.md` SHA-256 | `ab0be30eb4a4b91a4cf6c1b25b4176351eed697a14847db691c316cca527a10c` |
| `empty.md` SHA-256 | `c725abef7a4f842643e94260416e7bef2502304c234be8e8be84b74354d9b9ec` |
| 执行方式 | 临时隔离文件系统、独立运行目录、仅本地临时 Git 远端，使用 Hermes 自带 `tests.cron.test_scheduler._run_owned_job` 的执行桥，不接生产调度与飞书 |
| 不变项 | 生产任务原提示词（执行前核对摘要）、任务名、工作目录路径、模型 `deepseek-v4.1-flash`、供应商 `opencode-go` |
| 差异 | 测试任务 ID、临时配置与隔离会话，仅文件和终端工具。无生产笔记、历史上下文、生产 Git 远端或消息投递；不是声称实际 07:30 生产运行 |

## 历史：原规则 failed（已被 B 方案替代）

两次独立执行均成功结束，临时 Git HEAD 已变化，与隔离 origin/main 一致，源文件未变，工作区干净。但验证器发现**每次 3/3 个 ID 丢失**。新建丢父行优先级，补空还丢了两个子行优先级。合并场景保留了哨兵备注。不要把任务返回成功、Git 提交成功或「识别失败的负测通过」记成 rollover 兼容通过。

| 原提示词输出 | SHA-256（与临时仓库产物核对） | 预期校验结果 |
|---|---|---|
| `hermes-create.md` | `4c1caa898fc02482d7bd041e0bbf3491409749f3004766d9307595a5b828a154` | exit 1，首个任务原 ID 缺失 |
| `hermes-merge.md` | `4a5be167a8f28cf349fa86c5a40917a6defeda89d695c06490798f5055cd6345` | exit 1，首个任务原 ID 缺失 |

从 `inspirations-farm-app/` 运行，以下两个命令**应该分别失败**：

```sh
node --experimental-strip-types --import ./tests/register-hooks.mjs tests/rollover-preflight.mjs create tests/fixtures/rollover/hermes-create.md
node --experimental-strip-types --import ./tests/register-hooks.mjs tests/rollover-preflight.mjs merge tests/fixtures/rollover/hermes-merge.md
```

调试阶段：无网关直调未获执行，上下文初始化曾卡在临时环境依赖同步。最终使用 Hermes 自带 owner 测试桥和测试环境的 `HERMES_DISABLE_LAZY_INSTALLS=1`，未更换被测业务逻辑或按答案后处理结果。以上只有实际生成并回读、核对过摘要的文件算外部证据。

## 候选规则：隔离样本通过，未部署

只在内存中的任务副本将 `原 prompt + "\n\n" + candidate-rule.txt 的完整 UTF-8 内容（含末尾 LF）` 拼接。候选提示词 SHA-256 为 `2dff27f6dfba4df4d5987c63fa2a804fbd7af8dbd96b169ee18a767df09b0629`。没有改生产任务或应用代码。两次重放均在独立临时仓库提交、推送至本地临时 origin 并核对 HEAD，昨日输入未改，工作区干净。

| 候选提示词真实重放输出 | SHA-256 | 结果 |
|---|---|---|
| `candidate-create.md` | `31bdef3552dfff12971b3c5007bf30402a8cb5ac4f334ab4a93a60f98a51c371` | 3/3 原 ID、原优先级、Tab、未勾选。保留产物末尾原有空行 |
| `candidate-merge.md` | `2ab4618504e8ab2bf5869ea2991914e062904113048d181dde91dad825666dad` | 3/3 原 ID、原优先级，备注不变。真实产物与参考文件恰好逐字节相同 |

```sh
# 从 inspirations-farm-app/ 执行
node --experimental-strip-types --import ./tests/register-hooks.mjs tests/rollover-preflight.mjs create tests/fixtures/rollover/candidate-create.md
node --experimental-strip-types --import ./tests/register-hooks.mjs tests/rollover-preflight.mjs merge tests/fixtures/rollover/candidate-merge.md
```

### 切换前的协调建议（历史，已由上方 B 方案记录取代）

1. 将原状从「无样本，not-run」更正为「现行规则隔离复现 failed；候选规则隔离样本 passed，未生效」。未改开发者 ledger。不要把这条记录当作对生产脚本的承诺。
2. 当前 S3 禁止改生产 Cron。请由用户单独确认外部协调方案；不要绕过门禁。推荐将延续动作确定化：模型仅选取被明确要求延续的来源任务，程序复制原任务身份和已有元数据；提交前由独立检查器比对来源与结果，无法唯一绑定、缺 ID、错配或重复时不写、不推送，且不能留下会被下次批量提交的脏文件。本目录验证器仅针对固定输入，**不直接用于生产**。
3. 若选择先应用候选规则，应先由外部任务维护者备份、单独获批修改并核对实际生效提示词，再对生效版本做隔离回放，并明确接受提示词不具确定性约束的风险。未决定前不恢复 Task 5–12。确认后将生效版本、两套实际样本与复核结果写入 `progress.txt` 和 ledger。另验当日已有任务不改、无明确计划不搬、同名歧义停写、旧任务无 ID 不凭空分配。
