# SACSI 数据库直办索引

使用员工本人会话的配置步骤见 [数据库直办](DATABASE_DIRECT.md)。旧客户端能力发现入口 `get_my_operator_capabilities()` 已撤销认证角色的执行权限。普通业务动作权限按下文核对。

本页按仓库中的 [重建清单](../supabase/baselines/rebuild-manifest.json) 和 [迁移](../supabase/migrations) 核对。范围是原自研连接器涉及的业务、现有网页共用的交易入口及历史查证。表中列出数据库检查的主要条件。实际可办范围取决于目标库已应用的迁移、本人角色、授权项目、对象状态和行级权限。本页不授予任何权限，也不代表某个生产账号已通过验证。

## 怎样选择入口

1. **本人会话**。用操作员工自己的 Supabase Auth 会话，直接调用 Supabase Data API 的 `public` 函数。下文用函数签名列出 JSON 参数名，客户端按名称传入，例如 `supabase.rpc('lease_collection_receipt_read_rpc', { p_request_id: requestId })`。普通 SQL 管理连接没有可核验的员工身份。不得用管理员密钥、手填 JWT 声明、`actor_id` 或 `p_actor` 代替本人登录。没有本人会话时走原有网页。
2. **先核对对象**。检查 `current_user_role()`、项目和房间范围。涉及动作等级时再查 `can_execute_operator_action(p_action_name,p_risk_level)`。L0、L2、L3 是数据库里的动作授权等级。角色、动作许可、项目范围需同时满足对应要求。不能只凭姓名、房号或旧缓存选择对象。
3. **一件业务一个事务**。支持请求号的接口先保存唯一 UUID，使用 `p_request_id` 或请求内的 `requestId`。读取当前余额、版本、时间戳及预览结果，按真实来源提交。组合收款、退款、入住变更用对应整件交易，禁止拆成多次写表。一次明确指令可包含多步数据库调用，不需要另建连接器待办。
4. **查证结果**。超时先按原号查状态，核对本人、目标、原币、金额、分配、余额、凭证和审计。已完成的历史请求只能证明当时执行过。未找到、版本冲突、过期或 `verified=false` 时先复核，不能自动换号重投。没有请求号的旧函数不能假定重试安全。审计工作台 `audit_workbench_read_rpc(p_input,p_mode,p_log_id)` 仅限 admin、boss，模式为 `list`、`detail`、`export`。其他角色按各自业务权限查回单。

## 日租

| 业务 | 入口和参数 | 授权与边界 |
| --- | --- | --- |
| 房态和订单 | `daily_calendar_window_rpc(p_building_id,p_from,p_to)`、`operator_query_daily_booking(p_booking_id,p_building_code,p_unit_no)` | 楼栋范围。订单查询需 `query_daily_booking` L0。多候选时按入住日期、客人及订单 ID 核实。经办人用网页在可选名单中核对 |
| 单笔收款 | `daily_record_payment_rpc(p_booking_id,p_amount,p_payment_date,p_receipt_no,p_request_id,p_actor)` → `verify_operator_daily_payment(p_booking_id,p_request_id)` | `record_daily_payment` L2，XOF。显式给出日期和请求号。此签名没有独立的付款方式参数，无法表达真实凭证时选完整收款流程 |
| 预订、入住及更正 | `operator_booking_operation(p_mode,p_request,p_id,p_snapshot,p_expires_at,p_deployment,p_replaces_id)` | 下表列出操作。预览与执行校验原状态，不能通过直接更新房号、日期或支付状态替代 |
| 续住并收款、退房并收款 | `preview_daily_workflow(p_request)` → `create_daily_workflow(p_request,p_snapshot,p_expires_at,p_deployment,p_replaces_id)` → `confirm_daily_workflow(p_id)` | admin、front_desk、rental_sales，另需 `record_daily_payment` L2 和 `query_daily_booking` L0。请求含 `requestId,bookingId,operation,originalInstruction,effectiveCheckOut,amountXof,paymentDate,paymentMethod`。操作为 `extend_and_collect` 或 `checkout_and_collect` |
| 已全额退款并取消预订 | `operator_cancel_refunded_reservations(p_request_id,p_booking_ids,p_amount_each,p_refund_date,p_method)` → `operator_cancel_refunded_reservations_status(p_request_id)` | admin 同时具备 `refund_daily_payment` 和 `cancel_no_show_booking` L3。1 至 20 个不同订单，每笔等额。登记实际退款，不适用于冲正录错款 |

预订操作的 `p_mode` 先用 `preview` 传原请求，再用 `create` 传原请求、快照、有效期和真实部署标识。将返回的 `id` 传给 `p_id`，用相同部署标识执行 `confirm`。传 `status` 和含 `requestId` 的 `p_request` 查原号，或传 `get` 和 `p_id` 查本人详情。存在替代旧单的场景才使用 `p_replaces_id`。快照或部署标识无法核实时，使用网页处理。

| 请求中的 operation | 数据库要求 |
| --- | --- |
| `create` | admin、rental_sales 且有 `create_daily_booking` L2 |
| `check_in` | admin、front_desk、rental_sales 且有 `check_in_daily_booking` L2 |
| `cancel`、`reverse`、`refund` | admin 和对应的取消、冲正或退款 L3 权限。分别处理未到店、记账错误和实际退款 |
| `transfer`、`correct_room` | admin 和 `transfer_daily_booking` L3，按订单状态区分转移与整单纠错 |
| `change_stay`、`void_checkin`、`correct_checkout` | admin 和相应 L3 更正授权。已退房更正要保留实际退房日、折扣、原因及真实输入来源。网页更正仅覆盖其允许的固定住期缩短场景 |

保洁、确认预订等仍保留网页入口。部分旧函数如 `daily_complete_cleaning_rpc`、`daily_confirm_booking_rpc`、`daily_create_booking_rpc` 依赖应用层检查或调用方补充元数据。本索引不把这些底层函数列作独立员工操作。

## 长租、出售和财务

| 业务 | 入口和参数 | 授权与边界 |
| --- | --- | --- |
| 定位待收款 | `query_operator_collection(p_domain,p_target_id,p_building_code,p_unit_no)` | `daily`、`lease`、`sale` 分别需对应查询 L0，优先按已核实的目标 ID 查询 |
| [已收租金核销月份更正](LEASE_RENT_RECEIPT_REALLOCATION.md) | `rental_correction_review_rpc` → `reallocate_lease_rent_receipts_rpc` → `rental_correction_status_rpc` | admin、correct_lease_payment L3；仅移动同约XOF原收款的完整核销，不新增现金或改原凭证 |
| 按应收收款 | `lease_collection_rpc(p_input,p_request_id)` → `lease_collection_receipt_read_rpc(p_request_id)` | admin、finance。按原币 XOF、USD、CNY 及指定应收分配，不能混币、自动折算或自行推断覆盖期 |
| 外币租金及明确缴至日 | `record_native_lease_rent_rpc(p_contract_id,p_payment_date,p_amount,p_currency,p_paid_through_date,p_payment_method,p_notes,p_external_receipt_no,p_request_id)` | admin、finance，限 USD、CNY。仅在缴至日期有明确依据且符合合同条件时使用 |
| 缺月租金补建并收款 | `missing_rent_collection_review_v2_rpc(p_contract_id)` → `collect_missing_monthly_rent_v2_rpc(p_contract_id,p_input,p_request_id)` → `missing_rent_collection_status_v2_rpc(p_request_id)` | admin 和 `record_combined_lease_payment` L3、`record_lease_rent` L2。输入 `expectedToken,periodStart,periodEnd,amountXof,paymentDate,paymentMethod,reason,inputSource`，可带 `externalReceiptNo`。需已应用 [v2 迁移](../supabase/migrations/20261216171835_monthly_rent_rpc_v2.sql)，原请求号继续有效 |
| [连续缺月收款](MISSING_RENT_PERIODS_COLLECTION.md) | `missing_rent_periods_review_rpc` → `collect_missing_rent_periods_rpc` → `missing_rent_periods_status_rpc` | 仅限 XOF 月付合同、admin、组合收款 L3、租金收款 L2 和相应项目与功能授权。末月可部分收款，使用同一请求号查回 |
| 租约 | `lease_lifecycle_rpc(p_operation,p_input,p_request_id)` | `create`、`activate` 允许 admin、rental_sales，涉及收款还需财务权限。`terminate` 仅 admin，`move_out` 允许 admin、finance。欠租、实收、可退押金分别核实 |
| 售房收款 | `record_sale_payment_rpc(p_contract_id,p_schedule_id,p_amount,p_payment_date,p_receipt_no,p_request_id)` | admin、finance。核实合同和对应分期 |
| 财务与售房变更 | `finance_operation_rpc(p_operation,p_input,p_request_id)` | `manual_entry`、`sale_payment` 允许 admin、finance。`sale_installment`、`sale_transfer` 允许 admin、rental_sales。`sale_terminate`、`daily_backfill`、[`daily_backfill_in_house`](DAILY_IN_HOUSE_BACKFILL.md)、`daily_sync`、`daily_undo_checkin` 仅 admin |
| 客户档案 | `customer_profile_save_rpc(p_operation,p_customer_id,p_patch,p_expected_updated_at)` | admin、finance、rental_sales，另受客户和审计行级策略约束。`create` 的客户 ID 和旧时间戳传空，`update` 携带已核对的客户 ID 和原更新时间。证件加密仍走网页已有流程 |

按应收收款的 `p_input` 包含 `contractId,paymentDate,currency,amount,paymentMethod,allocations`。每项分配给出 `receivableId,amount,expectedOutstanding` 并尽量传原始 `expectedUpdatedAt`。分配合计必须等于实收。可提供 `externalReceiptNo,notes`。如记录实际收款人，`actualCollector` 和 `collectorBasis` 同时给出。实际收款人、经办人与登录录入人分别记录。

跨订单 XOF 批次若符合原事务条件，使用 `preview_operator_collection(p_request)` → `create_operator_collection(p_request,p_snapshot,p_expires_at,p_deployment,p_replaces_id)` → `confirm_operator_collection(p_id)`。逐项检查对应收款 L2，长租一行多项分配还需 `record_combined_lease_payment` L3。保留凭证行号、来源和真实分配依据。若来源、版本或协议条件不适用，不能模拟旧客户端提交。

## 历史兼容和不适用范围

- **历史个人待办**。通过网页保留本人记录和允许的确认操作。数据库分页入口为 `operator_task_inbox_page_rpc(p_filters,p_page)`。按原请求号查 `find_operator_payment_confirmation(p_request_id)`、`find_operator_collection(p_request_id)`、`find_daily_workflow(p_request_id)` 或预订的 `status`。详情分别用 `get_operator_payment_confirmation(p_id)`、`get_operator_collection(p_id)`、`get_daily_workflow(p_id)` 和预订的 `get`。旧单过期或已完成不自动重建。
- **旧协议外币收款**。历史请求可按原号使用 `find_operator_native_collection(p_request_id)` 核对。不得伪造客户端版本、来源或签名。新业务优先使用上表独立事务。
- **离线草稿**。原设备上的加密待办没有数据库等价物。离线暂存不能证明已提交，不能从网页空列表推断不存在。保留原文件和原请求号，先按号查证，再由本人核实未提交的材料。不得批量重放、自动补录或随卸载删除凭证。
- **保留历史关系**。`operator_` 前缀也用于数据库权限、交易、请求号认领、原始快照和审计记录。退出旧软件不需要重写历史渠道、改动账务、删除外键或开放 `private` 表。网页签名、旧本机登录和数据库员工授权属于不同层，旧服务退役后仍须满足数据库授权。
