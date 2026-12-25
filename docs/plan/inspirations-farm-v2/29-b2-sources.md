# 29｜B2 信息源调研与接入决策

2026-12-25 · 依据官方公开说明选型，**非真实采集结果**。没有请求论文数据集、测 Debian 连通性、注册账户或取得全文许可。下列接口和限制在生产试点前重查；试点顺序不是用户订阅清单。[需求](28-b2-research-brief.md) · [技术契约](31-b2-design.md) · [适配器任务](33-b2-ingest-plan.md)

## 选择：先覆盖一条真实阅读路径，再扩学科

1. **首批 arXiv + Crossref**。用 arXiv 找到新预印本，用 Crossref 按已知 DOI 补出版记录、更新关系，另对经本人确认的会议/期刊做窄查询。不能只读预印本当作计算机正式出版动向，也不能因为有 DOI 就断言通过同行评审。即使没有订阅或付费模型，仍可按批准的公开分类浏览题录、摘要和原站。两者都未覆盖的材料，明确显示未覆盖，不承诺全网最新。
2. **第二批 MIT News Research RSS + PubMed**。前者验证资讯不冒充论文，后者补认知、神经与部分心理学。没有一个是所有计算机会议、全部心理学期刊或全球科学新闻的代表。需要更多来源时先按缺口扩展，不靠多个相似源堆量。
3. **保留 OpenAlex 作覆盖对照**；不是首批关键路径。跨学科概念、引文邻居扩展与用户的研究缺口分析分开。首批不抓网页正文，不搭全文搜索，不订阅付费包。模型、全文、飞书是三个独立开关。只用浏览器访问来源不触发后台拉取。

## 官方依据与本项目取舍

### AX · arXiv

[API 手册](https://info.arxiv.org/help/api/user-manual.html)（查询、Atom、版本与错误）｜[使用条款](https://info.arxiv.org/help/api/tou.html)（元数据、许可、速率）｜[学科目录](https://arxiv.org/category_taxonomy)。官方免费接口；描述性元数据含摘要按 CC0，论文正文不是同一授权。所控机器的传统接口合计单连接，至少间隔 3 秒，包括 RSS 与 OAI-PMH。项目选择单 Debian 作业统一排队，间隔 ≥4 秒；若已有其他任务无法协调则不开。按条款注明 arXiv 来源与非背书关系，链接到摘要页，不在服务器镜像 PDF。

- `GET https://export.arxiv.org/api/query`，结构化参数 `search_query=cat:cs.AI OR cat:cs.LG`、`sortBy=lastUpdatedDate`、`sortOrder=descending`、`start=0`、`max_results=25`，由编码器转义。以上为测试示意，可另配 `astro-ph.*` 下具体类别，不把通配字符串当作有效类别。用户输入先映射经批准的类别/公开检索词，不直接拼入表达式。
- Atom entry `id` 分出带版本的地址、去尾版本的来源键、数字版本，兼容旧式含 `/` ID；`published` 是第一版，`updated` 是该条更新时间。取 title、authors、categories、summary、可选 DOI / journal_ref；journal DOI 作为**指向另一出版物的证据线索**，不把它替代预印本 ID。缺摘要降级，错误 entry 不计零结果。按更新时间倒序扫至上次完整扫描边界前 48h；初次限 7 日，遇页限未越界标 partial。页码漂移靠重叠与唯一键消重，不能对外保证无漏收。

### CR · Crossref

[REST 文档](https://www.crossref.org/documentation/retrieve-metadata/rest-api/)｜[访问、速率和并发](https://www.crossref.org/documentation/retrieve-metadata/rest-api/access-and-authentication/)｜[过滤字段](https://www.crossref.org/documentation/retrieve-metadata/rest-api/rest-api-filters/)。公共池免注册：单 DOI 5 次/秒，列表 1 次/秒，均并发 1；polite 需要联系信息，未经批准不传邮箱。项目公共池串行、间隔 ≥1.2 秒，取响应头与本地更严者。元数据可能含版权受限摘要，默认只收题录与关系，不转发摘要。

- `GET https://api.crossref.org/works/{doi}`，逐段编码，核返回 DOI；404 仅代表未在这一端确认。窄查 `/works`，指定公开检索范围、`filter=from-index-date:...,until-index-date:...`、`rows=25`、`cursor=*`；同一截止窗口内沿 `next-cursor` 分页，短页结束；游标过期重扫同一窗口。时间指索引更新，不等于首次发表。缓存已核结果，优先查新 DOI、关注条目的版本和更正。
- 读取 `type, DOI, title, author, container-title, issued, indexed, relation, update-to, license, URL`。`is-preprint-of`/`has-preprint` 需核方向、双方 ID 和类型；错误或缺失不硬并。撤稿、勘误通知不是原文；核实通知指向再给原项上警示、停推。没有更新字段不等于确定未撤稿。

### PM · PubMed / NCBI

[检索说明](https://pubmed.ncbi.nlm.nih.gov/help/)｜[E-utilities 参数](https://www.ncbi.nlm.nih.gov/sites/books/NBK25499/)｜[脚本政策与摘要权利](https://www.ncbi.nlm.nih.gov/home/about/policies/)。无需购买 API key 的小批量方案，无 key 上限 3 次/秒，项目串行不超过 1 次/秒。试点前确认 `tool/email`、注册要求、免责声明与版权提示；未获准提供联系信息则跳过。非全文库，不把 PMID/PMCID 当全文许可。

- 经批准的词表和日期窗口调 `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi`，`db=pubmed,retmode=json,datetype=edat,mindate,maxdate,retmax=25`，`retstart` 分页；对 PMID 分批 `esummary.fcgi` JSON 查题录和 ArticleIds。首版不采集摘要；EFetch XML 和全文另评。入库时间非出版时间，旧记录勘误另核；ID 数大于可取窗口先切小日期，仍超预算标截断。PMID 与 DOI 分别保留，不把综述与其引用的实验合并。

### MIT · 机构资讯

[MIT News 官方 RSS 目录](https://news.mit.edu/rss)列出 Research News 和分主题订阅。用官方目录的 Research News 链接，启用前人工固定最终 HTTPS 地址和主机；没有声明数值配额，项目最多每日一次条件读取，304 复用上次检查，失败不能清空。只保留来源、标题、链接、时间、GUID；不复制正文和图片，不默认发送第三方模型。标题不是学术结论。无可核论文标“机构资讯”；有明确论文标识时用报道关系链接，不计为独立研究；RSS 截尾不承诺补齐历史。

### OA · 扩展候选

[OpenAlex 认证和额度](https://help.openalex.org/api/authentication/)说明轻量查询与免费验证密钥的区别，游标翻页需密钥，免费账户的 API 用量预算为每日 1 美元等值（不是模型预算）。不注册、不自动加购。仅当试点暴露系统性缺漏才评估增量收益；需复查计费、密钥、可用字段和许可。学科目录不是个人兴趣表。

## 采集与筛选策略（以下均为本项目建议，不是供应商承诺）

| 层 | 规则 | 用户能看见什么 |
|---|---|---|
| 范围 | 公共检索配置与私人主题分离；自定义问题先本地匹配。没有对应来源时显示“仅在已有材料中匹配” | 覆盖来源、最近成功、窗口、命中词；从不把日记或问题原文自动外发 |
| 合格性 | 标识、出处、日期、材料等级；已撤回不上推荐，待核验不冒充已出版，纯题录可进资料库但不生成发现 | 标明预印本/会议/期刊/综述/报道；审稿状态默认未知 |
| 高质量 | 研究问题清楚、有可指向的方法/结果、有独立出处优先；分学科看实验对照、理论假设或观察不确定性。不拿热度、期刊名、引文量或新闻数代替证据 | 为什么推荐、还不能推断什么；异议需实际证据，允许没有精选 |
| 拓展 | 概念直觉、反常现象、跨学科联系；放宽阅读任务，不放宽事实可靠性 | 轻读也显示材料出处和局限，可随时转精读 |
| 停机 | 网络、限流、额度、字段漂移或许可不明分开；有效邻项可看，失效来源不推进水位 | 完成无结果、部分完成、全部失败、未启用分别显示；失败显示旧期日期 |

**试点建议**：单次每查询最多 4 页、每源 100 条、总请求 ≤32（含重试与 DOI 补查），每次解压后 ≤2 MiB、单请求 10 秒、批次 180 秒；先受限者停止。公开 GET 仅 429/5xx/超时最多补 1 次，尊重 Retry-After 和源间隔，超窗口留待下次。403 暂停。首轮不发送任何模型请求，用户预算默认为 0。跨源 HTTP、XML/JSON、逐条清洗与事务详见 31/33。

**上线前验证，尚未运行**：先合成源，再经许可用 Debian 手动跑 1 次小窗并与原站对照，连续 7 日人工记录每源曝光、命中、空摘要、迟收、重复、撤回、入选原因和本人“值得再读/轻读已足够/不相关”反馈。每轨各抽最多 10 条核原文，样本不够报分母；错误合并、错版本、伪造依据或超支任一项即停该源/生成。只有噪声高则收紧查询，不把轻读后未收藏当负反馈。个人兴趣、概率、调度时间由本人设置；不宣称已测覆盖率或实际费用。
