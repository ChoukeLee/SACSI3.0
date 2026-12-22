# 连续缺失月份与部分收款

适用于已起租且生效的 XOF 月付合同：一个实收覆盖 1 至 12 个连续自然月，而对应账单都缺失。每月应收取合同月租，前面的月份必须全清，只有最后一个月可部分付款。例如月租 950000、两月实收 1800000，结果是第一月收 950000、第二月收 850000、末月剩余 100000。

## 业务事务

`missing_rent_periods_review_rpc(p_contract_id)` 读取本人范围内的合同、付款、应收和快照令牌。`collect_missing_rent_periods_rpc(p_contract_id,p_input,p_request_id)` 在同一事务中补建有明确服务期的账单，并调用现有 `lease_collection_rpc` 完成一笔实收、一条账本和分月分配。`missing_rent_periods_status_rpc(p_request_id)` 查回原请求及真实当前记录。

合同、旧月份欠款、旧付款、押金及已缴至日期保留。跳过旧欠款收取明确的新月份，不等于连续全额覆盖。任一步失败整件回滚，不允许拆成多次写表。保持一个原请求号，未知结果只查状态；不能删除旧证据、换号或自动重放。

新增迁移 `20261217113140_missing_rent_periods_sdk_collection.sql` 以现行 `missing_rent_collection_review_v2_rpc` 为基础。仅发布函数及独立私有开关/请求表，不生成生产业务数据；需要有目标项目维护权限的连接。原单月 v2 补单流程、旧事实字段保护和退役客户端边界保持不变。

每次查询、执行及恢复要求本人 authenticated JWT、admin、现有组合收款 L3 与租金收款 L2、项目范围和两个独立功能开关。禁止 service_role、伪造 actor 或手填 JWT。已有/重叠/取消账单、同日疑似重复款、快照变化、分月不连续、超额分配和超出已确认合同期均拒绝。实际收款人未知时保留为空。

## 官方 SDK 调用

Windows 员工端优先使用 [本人收款入口](../scripts/lib/personal-rent-periods.mjs)。登录后调用 `submitPersonalRentPeriods(email, request)`。它在当前账号锁内核对身份，提交前用 Windows DPAPI 加密保存本人及原请求号对应的快照。相同请求只查回，原号改参会被拒绝。

断网或进程退出后，用同一 Windows 用户调用 `verifyPersonalRentPeriods(email, requestId)`。本机快照缺失、损坏、状态不明或查无结果时保留待核，按原请求号查数据库、凭证和审计，禁止自动换号重录。加密文件不在电脑之间同步。

按 [数据库直办](DATABASE_DIRECT.md) 取得本人官方 Supabase SDK 客户端。`scripts/lib/missing-rent-periods.mjs` 只是调用辅助模块，不提供登录、MCP 服务、客户端版本或中转 API，不恢复旧连接器。它用 `auth.getUser()` 和 `current_user_role()` 核验预期邮箱/用户 ID，通过三个固定 RPC 办理本功能。

请求包括 `requestId,contractId,periods,amountXof,paymentDate,paymentMethod,reason,inputSource`，可选 `externalReceiptNo`。每个 `periods` 项为 `start,end,paidXof`。金额为 XOF 正整数，分配合计等于实收；保留截图或自然语言的真实来源。

1. `client.prepare(request)` 只读核验身份、原号、功能版本、月租并返回冻结快照。调用方须在本机安全持久化准备内容。
2. `client.execute(prepared,beforeSubmit)` 要求调用方提供持久化回调，先保存 `submitting_outcome_unknown` 再向数据库提交一次；保存失败不提交。同一辅助实例也拒绝再次提交原号。
3. `client.status(prepared)` 重新核验本人身份，独立查回账单、付款、账本和分配，并逐字段比较原合同/旧账/旧款。只有 completed/verified=true 才表示核验成功。

调用方必须保留跨进程锁及持久化状态；进程退出、超时、断网或未知结果后只能调用 status，不能构造新实例来自动重试。管理连接没有员工 Auth 身份，迁移发布后也仍使用本人 SDK 会话记账。

## 验证

`tests/missing-rent-periods.native.ts` 使用完整重建的真实本机 PostgreSQL 验证旧账保留、部分收款、角色/范围/开关、幂等、冲突、并发和失败回滚。`tests/missing-rent-periods-sdk.test.ts` 验证本人身份、预期邮箱、快照、持久化先于提交、未知结果不重放及固定 RPC 范围。
