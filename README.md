# SACSI 3.0

系统支持网页和本人账号直连 Supabase。自研连接器已退役。请先看 [数据库直连与旧设备处理](docs/DATABASE_DIRECT.md) 和 [业务函数清单](docs/DIRECT_RPC_CATALOG.md)。上轮结构改造记录见 [七阶段核对记录](docs/ARCHITECTURE_20261215.md)。

CIMAC 独立园区工作区入口为 `/cimac`（法文 `/fr/cimac`），包含独立导航、园区首页、商铺地图、客户与资产详情、合同办理、客户总账、流水、应收和经营分析。已有资料维护与合同收款在园区工作区内办理；旧建材城地址按实际项目归属兼容跳转，SACSI 普通页面不混入园区业务。它复用当前登录权限、共享客户身份、原子业务服务和原始账务，不复制数据库、不增加权限，也不改变日租。公司级审计及关联核对独立标明范围；交付、开业和通用物业工单尚未建立的部分明确待建设。范围、权限及验收方式见 [CIMAC 园区工作区](docs/CIMAC_WORKSPACE.md) 与 [工作区剥离边界](docs/cimac-workspace-boundaries.md)。

SACSI 3.0 是科建地产使用的单租户房地产经营系统。系统以 Supabase 作为业务数据库，覆盖资产、长租、出售、日租、客户、应收、经营收付款、数据质量和审计，可通过业务页面和本人账号直连数据库操作。它是经营台账，不是完整复式会计 ERP。

CIMAC 财务默认进入客户总账：以现有客户 ID 汇集商铺、公寓、仓库和跨合同账务，保留原流水、应收和业务操作入口。收费约定与抄表可登记为待核资料，不自动生成未确认账单；已有受管 XOF 租金／物业费应收支持明确分配的一笔收款，USD/CNY 沿用原币流程。客户总账收款支持实际退款登记与错误收款整单冲正：追加关联记录、不覆盖历史、不发起银行转账；部分退款明确分账并恢复原未收，不自动免除债务。旧单房入口不能改写受保护的总账收款。范围和重试边界见 [CIMAC 客户总账](docs/CIMAC_BILLING.md)。

2026-10-20 已补齐中法个人待办、轻量分页审计及手机导航，保留原确认请求、权限和历史账务。日租经使用反馈恢复为本轮重做前的原版房态日历，不再默认进入新工作台；收款分析和当前业务后端保留。范围与验收边界分别见 [待办与审计验收](docs/WORKBENCH_ACCEPTANCE_20261020.md) 和 [日租页面状态](docs/DAILY_WORKBENCH.md)；发布必须核对本次确切提交的 CI、生产部署和线上检查，不能用历史发布替代。

以下为 2026-10-15 历史整体更新：兼容数据库结构及只读性能修复已应用，历史账务保持不变。交付标记 `release/product-renewal-20261015` 的范围与证据见 [整体更新与验收](docs/PRODUCT_RENEWAL.md)。自动技术验收不代替员工本人实操。GitHub `main` 是生产代码基线，但 push 成功不等于 Vercel 已部署，必须核对对应提交。

后续的 [性能根因手术](docs/PERFORMANCE_SURGERY.md) 包括共用 RLS 语句内授权集合、日租窗口读取和真实导航等待。两项兼容迁移已于 2026-10-15 21:28 UTC 应用，业务内容摘要与账号可见范围保持不变。最终应用交付按 `release/performance-surgery-20261015` 定位；只有对应提交 CI、Vercel Ready 和线上只读验收全部通过后才创建该标记，不能把前次发布结果当作本次结果。

历史迁移存在重复编号及仓库未记录的线上结构，不能在新库简单整批重放；当前重建使用已审核的结构快照及增量清单。历史背景见 [第二阶段技术验收](docs/OPERATOR_STAGE2_ACCEPTANCE.md)，现行流程见 [维护交接](docs/ENGINEERING_HANDOFF.md)。

后续 [秒开目标与读取分层](docs/PERFORMANCE_PHASE_TWO.md) 将合同列表/范围汇总/完整账务、日租窗口/月现金/候选经办人分开读取，并把应用计算区与数据库放在同一地域。鉴权、业务写入和财务口径不放宽；速度以同账号多次测量及真实交互核验为准，不承诺所有设备和网络下始终一秒内。

历史待办保留在 `/operator`，中法页面、确认记录和审计仍按原账号查看。旧 `/api/operator` 整个命名空间返回 410。

## 产品范围

- 多项目与多楼栋：SACSI 3/4/5/6/7/11，以及 CIMAC 商业项目。
- 公司经营首页：按当前项目及账号权限展示净收款、到期未收、合同/资产关注事项和经营趋势。业务概览以长租、出售、资产为主，日租保留为最后一行，不以示例房间数或混合资产状态制造入住率。
- 合同工作区：长租/出售默认紧凑表格，支持搜索、排序、筛选及分页；出售以履约、付款事实和合同资料侧栏核对，保留楼层视图和原有业务操作。
- 日租房态：恢复原版桌面日历的天/周/月、房态筛选、统计及原办理表单；手机恢复原日租卡片视图。预订、入住、续住、收款、退房、取消、纠正、保洁、补录与收据沿用当前受控业务流程，房态复制、打印及独立收款分析保留。见 [日租页面状态](docs/DAILY_WORKBENCH.md)。
- 日租收款分析：`/daily-rentals/receipts`（法语 `/fr/daily-rentals/receipts`），提供完整历史逐笔查询、同口径汇总、12 个完整月趋势、同比/环比和 CSV 导出；只向现有 `finance:read` 角色开放。
- 长租：合同、租金、物业费、押金、组合收款、应收和退租记录。
- 出售：销售合同、付款计划、收款、退款及过户状态。
- 收款事实与账期：区分客户、经办人、实际收款人及认证录入者；按明确证据记录收款事实、服务账期和核销关联，不把录入账号当成历史收款人，也不猜填旧账期。
- 客户/资产工作台：客户服务端搜索与明确身份筛选，资产按单楼栋独立状态查询；稳定 ID 联查并返回原范围，详情／关系按需分页。完整档案保留合同、收付款、应收和审计；未知身份不推算日租欠款。见 [工作台改造范围](docs/PRODUCT_RENEWAL.md)。
- 数据质量：检查失败或数据覆盖不足显示未知/不可用，不把空列表当成“数据良好”。
- CIMAC：保留建设/交付、租赁准备及独立资产库存；只租不卖，不套用住宅日租规模或入住率。
- 系统能力：Supabase Auth、角色权限、RLS、原子 RPC、幂等请求、审计日志、Sentry、本地加密备份和隔离恢复演练。
- 外部录入可用 Codex 解析指令及图片，使用实际经办账号直连 Supabase 数据库函数。预订、收款、退款、纠错和原币核销仍遵守现有权限、证据和幂等规则。

## 日租历史收款统计口径

- 默认最近完整月；选择本月时截至阿比让时间昨日，与上月、去年同月相同日期段比较。自选区间与紧邻的等长上期比较，不把它标作月环比。同期天数不同、基期无记录/非正数、存在未纳入记录时不生成误导性的增长率。
- 净收款按账务记录日期统计：正向收款减实际退款，加录错冲正调整；跨月冲正不悄悄重述原月份。它不是住宿履约收入、应收或利润。非现金抵扣、非 XOF、异常金额和无法解释的负数单列为未纳入，不猜汇率或退款类型。
- 历史收款方式未记录的有效付款保留金额，显示“方式未记录”，不推断现金。客人、经办人、审计登录账号分别展示；经办人不代表实际收款人。
- 只读 `daily_receipts_read_rpc` 对完整权限范围做同一 SQL 快照查询，不从日历页面已加载的付款数组推算统计。每页 50 笔，导出最多 10000 笔，超过上限明确拒绝，不静默截断。已取消订单和不再启用日租房源的历史收款不会仅因当前状态消失。
- 数据最早记录日期不代表历史完整性证明。补录、更正和未归档的微信/Excel 凭证仍需人工核实。流水详情只显示实际关联到付款的凭证；凭证临时签名链接 5 分钟有效，操作日志为当前账号有权查看的最近 20 条关联记录。
- 发布须先通过本地数据库重建与边界测试，再应用 `20261015154715_daily_receipts_analysis.sql`，最后部署应用；该迁移只新增只读函数和索引，不修改账务数据。源文件由 CLI 创建，发布时版本号已与生产迁移历史登记值对齐，SQL 内容哈希保持不变。

## 技术栈

- Next.js 15 App Router、React 19、TypeScript
- Tailwind CSS、Radix UI、Framer Motion
- Supabase PostgreSQL、Auth、Storage、RLS、PostgREST/RPC
- Vitest、GitHub Actions、Vercel、Sentry

## 架构原则

网页业务和外部录入共用数据库权限、事务与审计。

```text
网页本人登录 ── 服务端业务操作 ──┐
                                ├─ Supabase Auth → 业务 RPC → PostgreSQL → 审计与结果核验
个人会话 ── 官方 Supabase SDK ──┘
```

使用本人身份直接调用已有业务函数。写前核对对象、原币和分账，写后按原请求号核对结果。自研连接器原有版本字段仅用于兼容历史事务和证据。

现金、应收核销、押金负债是不同指标：净收款不等于利润，也不能用付款总额和核销余额取较大值代替对账。金额沿用业务事务的历史汇率和精度，合同现金可保留两位 XOF，日租严格整数规则独立保留。规则见 [财务口径规范](docs/finance-metrics-spec.md)。

数据库尚未将所有旧财务表的允许角色 DML 收拢为 RPC-only。项目 RLS 策略为 RESTRICTIVE，不能误称 `FOR ALL` 以 OR 绕过角色；剩余入口及兼容收拢方案见 [财务访问边界复核](docs/FINANCIAL_ACCESS_REVIEW.md)。

详细说明见 [系统架构](docs/ARCHITECTURE.md) 和 [AI 开发进度](docs/AI_PROGRESS.md)。

## 本地运行

要求 Node.js 24。

```bash
npm ci
cp .env.example .env.local
npm run dev
```

`.env.local` 至少需要：

```text
NEXT_PUBLIC_SUPABASE_URL=
NEXT_PUBLIC_SUPABASE_ANON_KEY=
SUPABASE_SERVICE_ROLE_KEY=
```

`SUPABASE_SERVICE_ROLE_KEY` 只能在服务端使用，不能添加 `NEXT_PUBLIC_` 前缀，也不能提交到 Git。

## 验证

```bash
npm run check:daily-rental-rules
npm run typecheck
npm test
npm run build
```

提交前的完整检查使用：

```bash
npm run validate
npm test
npm run test:operator-concurrency
git diff --check
```

在隔离环境中使用 CI 同款占位配置验证构建和匿名访问。纯数据库重建执行 `npm run test:db-rebuild`，仅创建临时本地集群。重建来源固定在 `supabase/baselines/rebuild-manifest.json`，变更需审核哈希并回归，不能批量重放历史迁移。

工程化范围和遗留风险见 [工程化验收](docs/ENGINEERING_REFACTOR.md)，开发、发布、恢复与人工验收步骤见 [维护交接](docs/ENGINEERING_HANDOFF.md)。

2026-12-15 的发布前加密快照已在本地隔离还原，111 张表和 3 个附件核验通过。历史 Auth、Storage 演练与本轮范围见 [灾备验收](docs/DISASTER_RECOVERY.md)。

日租运营台使用完整窗口 RPC，不采用最近 N 条截断；区间切换按需读取，办理表单再次核验实时数据，首屏不加载月现金或完整经办人目录。历史住宿按日期窗口查询，已取消订单的财务追溯由收款分析承接。员工独立账号的实际使用验收仍需由本人完成，不以自动测试或管理员代测替代。

## 主要目录

```text
src/app                 页面、路由和 API
src/components          应用外壳与通用 UI
src/features            业务模块与 Server Actions
src/features/management 项目经营快照、趋势与首页
src/features/contracts  合同列表及现金/应收展示模型
src/features/ai-workbench
                        AI 查询、草稿、确认与财务匹配
src/features/business-actions
                        业务动作目录和 AI 证据链服务
src/lib/supabase        浏览器、服务端与特权客户端
src/types               领域与数据库类型
supabase/migrations     数据库迁移、RLS 和原子 RPC
scripts                 仍在使用的备份、核对和运维脚本
tests                   跨模块业务规则测试
docs                    当前架构、业务规则和运维文档
```

## 角色

- `admin`：全部业务与系统维护。
- `boss`：经营与审计只读。
- `finance`：财务登记及授权数据读取。
- `front_desk`：法语日租操作、长租只读。
- `rental_sales`：客户、日租、长租和出售业务。

页面权限只是第一层保护；关键写入还必须经过服务端角色校验和数据库授权。

## 部署与数据库变更

- 推送 `main` 后核对 GitHub Actions。Vercel Git 集成若未触发，需按授权发布流程另行部署；不能假设每次 push 必然自动上线。
- 应用部署不会自动替代数据库迁移。新增迁移必须先备份、审阅 RLS/RPC 权限并在隔离环境验证。
- `.env.local`、`.vercel`、构建产物和本地工具目录均不得提交。
- 生产检查流程见 [PRODUCTION_CHECKLIST](docs/PRODUCTION_CHECKLIST.md)。

## 当前 AI 状态

自然语言和图片由外部工具解读。本人身份、实时业务事实和数据库权限决定操作范围。缺少金额、对象、币种、账期或分账证据时，集中核实后再处理。

历史查询、凭证草稿和证据链模块仍有共享依赖。[AI_PROGRESS](docs/AI_PROGRESS.md) 仅保留原内嵌能力的研发记录。
