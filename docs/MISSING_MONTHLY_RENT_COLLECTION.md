# 明确月份缺失账单与实收登记

采用 v2 函数名，内部业务协议保持 v1。[改名迁移](../supabase/migrations/20261216171835_monthly_rent_rpc_v2.sql) 原位保留权限、请求号和历史账务，旧客户端不能再按原名称调用。身份和请求号处理见 [数据库直办](DATABASE_DIRECT.md) 与 [RPC 索引](DIRECT_RPC_CATALOG.md)。

处理已起租且生效的 XOF 月租合同：用户明确一个完整自然月及已收全额月租，原系统却没有该月账单。`collect_missing_monthly_rent_v2_rpc` 在一笔数据库事务中创建有明确服务期的账单，并调用现有 `lease_collection_rpc` 完成收款、分账、流水及审计；任何一步失败全部回滚。

本功能不更改租期、客户、租金、押金、其他账单、房态或已缴至日期。旧账未登记、账期存在缺口时，本笔月份可独立入账，原台账覆盖日期保留，历史差异须单独核对。不得把未知旧月份推算为已付或代录旧收款。

## 权限与范围

- 本人 authenticated JWT；admin、组合收款 L3、租金收款 L2 和房源范围同时通过。
- 独立 `private.missing_rent_collection_protocol` v1 开关；关闭后拒绝本功能，现有业务不受影响。
- 仅 XOF 月付合同、完整自然月、正整数金额且等于合同月租。已确认租期不允许超出。更复杂账期仍需专项支持。
- 原账单在月份内到期、服务期重叠（包括已取消账单），或同合同同收款日同金额已有租金付款，均拒绝并要求核对。
- 整件请求保留一个 UUID。快照令牌绑定原合同、收款、账单和分账/账本；执行时锁定父合同及相关记录并重新核验。请求号与本人、合同、完整输入绑定，不允许变更原请求重放。
- 业务 SQL 不通过管理员直接记账。本迁移仅发布函数及协议表，不插入任何租户账单/收款。业务调用仍使用本人的 JWT，不使用 service_role。

## 员工本人直连

1. 以员工自己的 Supabase Auth 会话登录。在提交前保存唯一 UUID。用 `missing_rent_collection_status_v2_rpc(p_request_id)` 核查原请求，已完成时停止提交并独立核对账务。
2. 用 `missing_rent_collection_review_v2_rpc(p_contract_id)` 读取原合同和相关账务，核对月份、范围、金额和覆盖情况。将本次快照的 `token` 作为 `expectedToken`。
3. 调用 `collect_missing_monthly_rent_v2_rpc(p_contract_id,p_input,p_request_id)`。输入对象包含 `expectedToken,periodStart,periodEnd,amountXof,paymentDate,paymentMethod,reason,inputSource`，可选 `externalReceiptNo`。按实际来源使用 `natural_language` 或 `excel_screenshot`，不复用已被纠正的收据编号。
4. 按原号再次调用状态函数，核对操作人、合同、币种、金额、日期、方式、服务期、账单核销、付款关联、原覆盖日期和审计。断网或响应无效时保留未知状态，不自动重放、不换号。

## 验证

[原生事务测试](../tests/missing-monthly-rent.native.ts) 检查权限、协议、原账保留、快照冲突、重复及并发。[证据校验测试](../tests/missing-monthly-rent-evidence.test.ts) 检查输入范围、来源与回读证据。
