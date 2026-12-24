# 09｜Obsidian 目录契约与增量整理

2026-12-23 · 独立于 S2 的知识库整理记录。**不修改前端代码，不授权应用写入新目录**。以下均为 Note 仓库内相对路径。首次整理仅新增八个文件，不移动既有笔记。应用开发与集成测试继续只用模拟数据或授权的独立测试库。

## 保持不变

| 路径 | 依赖及约束 |
|---|---|
| `Journal/Daily/YYYY-MM-DD.md` | 应用、Periodic Notes 和 Hermes 共用，读取不递归；年度归档不是当日日记。保持原章节和块 ID 约定 |
| `Inspirations/<时间戳>.md` | 原有灵感、任务联动、wiki 链接解析。不要放目录索引、模板、子目录或任意文件名 |
| `Templates/Diary_Template.md`、`Templates/Inspiration_Template.md` | 保留原模板，使用明确文件名，不按目录顺序选择 |
| `Areas/PaperReading/`、`Templates/PaperReading_Template.md` | 已有阅读笔记及精读模板。B2 仍只预览，写入须另批路径与业务操作 |
| `Assets/Sources/` | Obsidian 附件与现有图片服务。音视频按 M1 独立处理 |
| `HomePage.md`、`.obsidian/`、`Archive/`、现有项目及全部历史内容 | 不替换首页、变更插件配置、批量改 YAML 或迁移归档 |

## 第一步：独立新增（已在本地创建）

| 位置 | 角色 |
|---|---|
| `Growth/成长导航.md` | 新入口。链接至原首页、主题、问题、回顾和申请看板；Dataview 只读展示最近笔记 |
| `Growth/Themes/灵感农场.md` | 首个主题，记产品使用反馈和判断变化；不复制开发进度 |
| `Growth/Questions/开放问题.md`、`Growth/Reflections/阶段回顾.md` | 只放人工提出的问题与实践反馈，不生成每日待办 |
| `Projects/科研助理申请/申请看板.md` | 自动查询人工跟进记录、按进度统计；不是爬取的岗位总表 |
| `Projects/科研助理申请/岗位/岗位记录说明.md` | 人工建档规则。不是一条岗位记录；统计必须按文档类型过滤 |
| `Templates/GrowthTheme_Template.md`、`Templates/ResearchApplication_Template.md` | 在目标位置建笔记后使用 Obsidian 核心「插入模板」。模板本身不得进入业务统计或作为个人证据 |

## 第二步：交接与验证

- 本机按内容摘要比对原有 1160 个非隐藏常规文件，均未改变；八个新增文件共 19 个 wiki 引用指向已存在文件，五处查询源目录均存在。Markdown 结构检查不代表实际渲染、同步或服务联调已通过。
- 在 Obsidian 打开「成长导航」与「申请看板」，确认主题、论文列表，以及没有真实申请笔记时的空看板。若 Dataview 被禁用，静态链接和普通 Markdown 仍可使用。
- 用户核对后按既有流程同步。只选择上述八个路径，勿顺带提交未完成的日记、附件和删除记录。其他设备同步前后核对分支及工作区；未确认生产同步结果前不依赖这些页面存在。
- 回退前检查新增文件是否已有后续编辑、入链、外部引用。只撤销经确认的本次新增；已写入个人内容时先保留数据，不能递归删除目录或重置工作区。

## 第三步：未来功能接入，非本次写权限

- B1a 继续只读导入。跟进笔记按 `Projects/科研助理申请/岗位/*.md` 且 `type: research-application` 识别。`application_status` 记录人工进度；`position_id`、`source_url`、`city`、`deadline`、`next_step` 可空。无 `position_id` 是未关联，不能凭标题推断同一岗位或替用户投递。再次导入不得重置手写字段。平台生成的统计另存，不覆盖看板。
- C1 仅在授权后索引真实内容。主题类型 `growth-theme` 的 `stage` 表示探索进展，不是 Agent 授权。排除 `Templates/`、看板、导航、说明和查询代码。不要把模板问题、草稿或 AI 建议当作本人事实。
- 后续若确实要移动文件：先在隔离副本列出旧→新路径清单，检查同名、大小写、wiki/Markdown 链接、附件、Dataview、插件与定时任务，再检查 ID、引用、排除记录和恢复。只有获得明确路径决定、备份、外部作者切换窗口及恢复演练后，才可分批迁移；本轮没有搬迁依赖。
