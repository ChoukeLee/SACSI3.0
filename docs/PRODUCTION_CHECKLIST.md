# SACSI 3.0 生产发布检查

2026-12-22 更新。录入和权限要求见 [数据库直办](DATABASE_DIRECT.md) 与 [RPC 索引](DIRECT_RPC_CATALOG.md)。

## 每次提交

```bash
npm ci
npm run validate
npm run check:built-access
npm test
npm run test:operator-concurrency
git diff --check
```

`validate` 已串行运行类型检查和构建。原生 PostgreSQL 回归保留历史 npm 脚本名，使用本地一次性数据库。构建检查用隔离环境，避免加载真实生产凭据。

## 数据库变更

### 应用函数与恢复核验

1. 用 Supabase 官方工具在目标库只读运行 [函数清单](../scripts/application-functions.sql)，记录 `active`、`archived` 和 `fingerprint`。比对迁移历史时同时核对名称、原文指纹及顺序。服务端登记版本号可能与仓库时间戳不同。
2. 本轮归档完成后，应有 8 个已撤权的指定历史函数。用 Node 24 执行 `node scripts/check-function-parity.mjs <线上指纹> 8`，从清单重建一次性测试库并比对可用函数。归档项不会复制进新库。指纹包含签名、结果、函数体的空白规范化摘要、执行模式、配置及匿名和员工执行权限。表、策略、存储对象与托管认证需要另行核查。
3. 迁移前后以同一员工身份核对业务表、原币收款、核销、凭证和审计的记录数和内容摘要。遇到差异先查并发录入和原请求，不自动修改历史。分别检查共享客户、待核明细、退款日期、日租断网恢复和资产原始证据。网页回退保留原数据库历史。
4. 备份按 `npm run rehearse:backup -- <本机备份目录>` 验证。记录恢复演练覆盖的范围和未覆盖的托管服务，不把备份、凭据或员工会话放进版本库。

### 通用要求

- 先备份生产数据，对照 [重建清单](../supabase/baselines/rebuild-manifest.json) 比对线上已应用迁移的版本与指纹，排除差异后再操作迁移。
- 退役项目切换时依次应用 [客户可见范围](../supabase/migrations/20261222142810_sacsi_customer_archive_boundary.sql) 和 [项目隔离及撤权](../supabase/migrations/20261222142932_retire_cimac_workspace.sql)。完成下方隔离检查后再发布应用。
- 迁移文件必须通过 Supabase CLI 创建并按时间排序。
- 公开 schema 中的新表必须启用 RLS，并审阅 Data API 的 schema 暴露和角色 `GRANT`。
- UPDATE 策略同时检查 `USING` 和 `WITH CHECK`。
- `SECURITY DEFINER` 函数必须说明必要性、固定 `search_path`、检查当前用户，并撤销不需要的 `PUBLIC EXECUTE`。
- 关键 RPC 必须验证事务回滚、幂等请求、重复请求冲突和审计记录。
- Vercel 部署不会自动代表数据库迁移已经应用。
- 切换时核实 [网页退房更正](../supabase/migrations/20261216171052_daily_checkout_web_audit.sql) 与 [缺月收款 v2 改名](../supabase/migrations/20261216171835_monthly_rent_rpc_v2.sql) 的登记及权限。后者需核对旧名称不可调用、原请求仍能查回、旧账务和审计未变。
- 验证 [能力发现撤权](../supabase/migrations/20261216172117_retire_client_capability_discovery.sql) 生效，认证角色不可再调用 `get_my_operator_capabilities()`，原业务动作权限及真实身份校验仍有效。

### 园区退役切换

1. 暂停旧园区网页和直办写入。核对目标库、已应用迁移指纹和可恢复备份，单独记录项目、客户、合同、原币收款、核销与审计的基准统计。
2. 在同一维护窗口顺序应用 [客户可见范围](../supabase/migrations/20261222142810_sacsi_customer_archive_boundary.sql) 和 [工作区退役](../supabase/migrations/20261222142932_retire_cimac_workspace.sql)。第一项新建三项索引，需要预留数据库写锁时间。两项都完成后再部署同版本应用。
3. 核对旧项目数据和资金总额未变，检查员工账号无法执行园区专用公开函数、访问专用表或通过共享函数处理园区单元。验证共享客户仍可查看 SACSI 名下业务。旧中法文园区链接与专用导出均应返回 410。
4. 如有偏差，保持园区停用，核对旧授权和函数定义后通过独立修复迁移处理。仅回退网页无法恢复权限，勿对生产库重放基线或直接覆盖现有账务。

## 权限检查

- `admin` 仍受项目范围、动作授权和业务状态限制。
- `boss`：经营与审计只读。
- `finance`：财务写入，其余授权页面只读。
- `front_desk`：法语日租操作和长租只读。
- `rental_sales`：客户、日租、长租和出售业务。
- 中间件处理旧地址退役、会话刷新和未登录跳转。服务端和数据库仍需独立授权。
- 浏览器代码中不得出现 service role key。

## 核心路由冒烟

中文：

- `/management`
- `/daily-rentals`
- `/leases`
- `/sales`
- `/units` 与 `/units/[id]`
- `/customers` 与 `/customers/[id]`
- `/finance`
- `/reports`
- `/operator` 个人待办，以及旧入口 `/assistant` 跳转
- `/asset-operations`
- `/data-quality`
- `/settings` 与 `/settings/audit-logs`

法语：检查对应的 `/fr/*` 路由，确认文案、权限和数字格式没有回退到中文。

## 关键业务回归

### 日租

- 新建订单使用原子 RPC 和请求 ID。
- 同日换房必须先完成退房和保洁。
- 收款不得超过未收金额。
- 退房同步最终金额、应收、保洁任务和房态。
- 已收款订单不能直接删除。区分冲正、实际退款与已退房更正。验证网页更正经服务端调用数据库事务，保留原折扣、登录人和网页审计来源。

### 长租

- 租金和物业费拆分之和等于真实入账金额。
- `paid_through_date` 不得覆盖正式合同结束日期。
- 付款、总账、应收冲抵、合同状态和审计同成同败。
- 原币合同保留 USD 或 CNY 及原金额，汇率为空且不计入 XOF 合计。已折算的历史收款沿用真实历史汇率。

### 出售

- 合同、付款计划、应收和房态原子创建。
- 只有明确付款计划产生逾期。
- 修改总价、退款和终止合同需要高风险权限和完整审计。

### 房源

- `/units` 能读取项目、楼栋、业务标记和当前客户。
- 多个 `daily_bookings → customers` 外键必须显式指定关系。
- 项目账号只能读取被授权项目。

### 退役项目隔离

- 在隔离库用合成数据验证旧入口、项目参数、资产直链和员工数据库调用均无法读取或改写退役项目业务。访问失败时不能默认选中其他房间。
- 客户目录、未归属客户、详情和资料保存分别验证。仅与退役项目关联的客户不可见且不可修改，同时保留真正未归属客户。共享客户只展示 SACSI 合同和业务记录，资料更正仍有版本校验与审计。
- 比对迁移前后的账务、原始凭证、合同和审计记录，确认保留原币、分账、原请求号和关联关系。

### 数据库直办与网页待办

- 以个人 Supabase SDK 会话验证只读查询和权限拒绝。隔离库另测事务提交、审计归属、跨账号拒绝、失败回滚及原请求号恢复。
- 旧 `/api/operator/**` 返回 410、`operator_retired` 和 `Cache-Control: no-store`。不再分发连接器或依赖旧签名参数。
- 匿名 `GET /api/tasks` 返回 401。拒绝携带 Authorization 的待办请求。网页确认还须拒绝跨域、越权、过期、已替代或部署不符的记录。
- 生产只读验收，勿为测试填写真实账务。遇到未明结果，按原请求号查证。

## 部署

- GitHub Actions 的 `Validate + Test` 和 `Native database regression and clean rebuild` 均通过。
- Vercel Production deployment 指向本次 `main` 提交且已就绪。
- 必要环境变量已配置：Supabase URL、匿名/发布密钥和服务端密钥。
- 可选集成按需配置：Sentry、DeepSeek/OpenAI/OCR provider。
- 发布后以本人身份只读检查 SACSI、个人待办与审计页面。
- 异常时暂停受影响操作，修补发布或恢复仍保持退役边界的验证版本。回退不得重新开放旧连接器或重写历史记录。

## 备份与恢复

- 发布前核对本地加密备份和最近一次还原结果。本分支移除旧的定时部分 JSON 导出，未触碰历史归档。默认分支是否已更新须在发布后确认。
- 2026-12-15 已还原当天新快照并验证两项迁移。离线副本、独立密钥保管和整站切换需要分别核实，见 [灾备验收](DISASTER_RECOVERY.md)。
- Supabase 建议开启 PITR 作为主要恢复能力。
- 大型迁移前额外执行按业务域备份脚本。
- `.env.local`、数据库导出和凭证文件不得提交到 Git。
