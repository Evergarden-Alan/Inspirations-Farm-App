# 35｜B2e/f · 阅读界面与归档预览 Implementation Plan

> **For agentic workers:** 按 executing-plans 逐项执行。先 R 再 W，不拷贝原型的全局变量和 HTML 渲染。

**Goal:** 手机可轻松读完，电脑能接续深读，误切换不丢判断。

**Architecture:** 在原 `/discover` 之内由服务器决定可用分区；研究 UI 独立订阅已校验的数据，不启动另一分区的请求。归档先纯预览。

**Tech Stack:** Web 现有 Next/React、Node Test、Playwright，无新依赖。

**Spec:** [30 双轨原型](30-b2-experience.md) · [31 API](31-b2-design.md) · [34 读写服务](34-b2-service-plan.md)。

## Global Constraints

[32 §2](32-b2-roadmap.md) 适用，下文均为 Web 相对路径。`R/` = `src/features/research/`。预览不访问 vault、模型或 GitHub，正文不用持久浏览器缓存。先批准 30 与导航。每步先运行对应测试红灯，最后重跑全量。

## E4 · 入口与只读（R09/R10）

- [ ] 新建 `tests/research-navigation.test.mjs`、`src/lib/research-availability.ts`，`webtest tests/workspace-navigation.test.mjs tests/research-navigation.test.mjs`。从 `src/components/app-shell/workspace-shell.tsx` 与 `src/app/(workspace)/discover/page.tsx` 统一读取服务端能力，保留 `workspaceNav(boolean)` 和岗位原配置降级行为；`showDiscover = previousDiscoverEnabled || researchReadable`，写能力需独立开关。只传布尔给客户端。两者关闭保持现状；仅科研可用默认科研，双开默认岗位，历史岗位 URL 保留。科研关闭的深链明确不可用，不误发写请求。
- [ ] 新建 `src/features/discover/discover-sections.tsx`，切换链接只携带该区白名单参数，`prefetch={false}`，不要在岗位 hooks 之后条件返回；仅渲染一个子树。已有 `discover-view.tsx` 的 URL 更新逻辑留在岗位子树，若需要调整只改筛选边界并回归。`searchParams` 服务端按本机 Next 约定 await。确认岗位有未决写入时切区不让核对入口消失；B1c 尚不具备此条件就先拦切换并给出处理入口。
- [ ] `R/{research-view,brief-list,work-detail}.tsx`、`R/{use-research,query}.ts`、`tests/research-query.test.mjs`。`webtest tests/research-query.test.mjs`；`view/wid/vid/oid` 使用 ID，匹配 `?section=research`，保留滚动锚点与焦点。请求代次 + AbortController，详情切换先核 wid/vid；409 丢旧页重新加载，失败保留上次日期。只读有用但不伪装已保存；首次加载零写。无推荐不从收藏补，题录不展示伪发现。

## E5 · 双轨与续读（R02/R06/R07）

- [ ] `tests/research-reader.test.mjs`、`R/reading-model.ts`。`webtest tests/research-reader.test.mjs`。把界面状态与保存状态分开；初始来自服务端 `mode`、对应 vid 的 `reading`，不在前端重算学科。示例本地切换只改显示，不产生命令：

```ts
export type Track = 'deep' | 'light';
export type Draft = {vid:string; mode:Track; step:number; text:string; dirty:boolean};
export function switchTrack(draft:Draft, mode:Track):Draft {
  return {...draft,mode};
}
export function mayFinish(stage:number,original:boolean,finished:boolean) {
  return stage === 6 && original && !finished;
}
```

- [ ] 新建 `R/{light-read,study-reader,evidence-panel,study-actions}.tsx`。轻读无强制输入、「看到这里就好」只发 `setLightDone`，未保存的精读草稿先询问；「仅此篇记住读法」发 `setMode`，临时查看零写。「恢复本期默认」传 null。新闻隐藏论文控件。精读依次呈现 30 的六阶段；复述先收起示范。标签展示 source、review、version、level；缺全文提示具体缺口。用 `rel="noopener noreferrer"` 打开已校验的原站地址，外链点击不更新个人阅读状态。
- [ ] 「保存并继续」先 checkpoint 本阶段，拿回新 rev 后 setStage 下一步；第二步失败提示“记录已存，书签未移动”，仅核对第二个命令。「下次继续」只存当前步骤。`setOriginal`、`setFinished` 独立可逆；有更正时旧版警示与新版入口同时可见。未保存草稿按 `(wid,vid,step)` 保留，切换不串版。测试 R06/R07 动作序列，验证没有付费调用。

## E6 · 关注、关联、显式写与不明结果（R04/R08/R11）

- [ ] `tests/research-settings.test.mjs`、`R/{preferences,object-links}.tsx`、`R/preferences-model.ts`。`webtest tests/research-settings.test.mjs`；表单自由标签、问题、匹配词、排序、读法、暂停恢复、比例与下一期预览分开，服务端再次校验。未映射公开查询显示本地匹配。比例越界不发请求；保存后本期不变。创建独立主题或问题→选择关联→按对象筛选；解除不删文献。设置不是调研授权。
- [ ] `tests/research-pending.test.mjs`、`R/{pending,commands}.ts`、`R/research-provider.tsx`；在 `src/components/app-shell/workspace-shell.tsx` 条件挂载跨页面 provider，无网络预取。不要把个人命令塞进 `src/lib/operation-engine.ts` 的 vault 类型。按 target 锁，`sending→pending→resolved`；操作 UUID、完整不可变请求与草稿只在当前工作区内存。409 保草稿重读比较；丢回执先核对，同一 ID 重放；401 禁止暴露正文；关闭写仍能核对。切页提示返回、刷新前警告、退出清内存。`webtest tests/research-pending.test.mjs`，测不同 target 独立、同 target 双击一次、跨页回执及未知错误不自动释放。

## F1 · 只预览（R11，V14 部分）

- [ ] `tests/research-preview.test.mjs`、`R/{preview.ts,reading-preview.tsx}`。`webtest tests/research-preview.test.mjs`。`previewReading(detail,reading,objects)` 返回结构化字段而非任意 HTML；只有可引用来源片段可进引用区，标版本、定位和来源。机器解释、个人理解、问题/下一步各自分区，未填留空，草稿明确标“未保存”。无全文不冒充全文，撤回时显示警告。仅在本人操作时复制，失败保留可选文本；不显示成功归档按钮。
- [ ] 夹具含代码围栏、HTML 和 YAML 符号、长 URL、空观点、两个修订版本；确保纯文本展示，不污染标题或个人栏。仅预览期间 `/api/operations`、第三方接口、自动任务请求均为 0。真实模板及重复写保护留给 [36 F2](36-b2-pilot-plan.md)。

## E7 · 联合验收（R06–R12、R16）

- [ ] 在 `tests/e2e/` 创建 `research-{navigation,reader,writes,recovery}.spec.ts` 与 `research-fixture.ts`；新建 `playwright.research.config.ts`，独立测试端口与构建输出，不加载生产或 GitHub 凭据。测试会话用现有隔离认证机制，不增加产品旁路。隔离 API 用合成响应，至少一组对接 34 真回环（不截命令），后端不可用时红灯。每个用例声明自己依赖的能力组合，先跑关闭与只读，再开写。

```bash
(cd inspirations-farm-app && ./node_modules/.bin/playwright test -c playwright.research.config.ts --workers=1)
```

- [ ] R16 拍 320/360/390/768/1440 明暗、200% 放大、键盘 Tab/Escape、真实 IME 另列。R08 双标签：A/B 同版本，A 存成功，B 保留旧文冲突；丢成功回执再切到灵感池，能核对且只保存一次。R12 在有书签、关联、回执与 outbox 的副本上停写恢复再验证。禁用时原三入口、岗位启用四入口、科研不生成第五入口，A1 关键路径和 B1c D01–10 不退化。按 32 全量记录，提请联合独立复核。
