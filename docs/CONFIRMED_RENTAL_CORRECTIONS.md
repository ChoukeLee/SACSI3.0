# 已确认事实的专项更正

使用本人 Auth 会话和官方 SDK；仅 SACSI 范围内的 admin。原请求号、快照、审计和幂等保障均在数据库事务内。不使用旧客户端接口。

- `daily_unallocated_receipt_review_rpc` → `record_daily_unallocated_receipt_rpc` → `daily_unallocated_receipt_status_rpc`：已结清日租另收到的款项。必须明确是额外实收及原纸号。原房费、住期、应收和房费收款不变，新款独立归 `daily_payment_pending` / `daily_credit` 负债，不当作多收房费收入。
- `rental_correction_review_rpc` → `correct_rental_record_rpc` → `rental_correction_status_rpc`：`booking_credit_transfer` 在同一房间、同一旧经办身份的订单间转移现有超额余额。追加一正一负的非现金抵扣记录，原现金不变；收支证明排除抵扣。目标若另已收款，保留该款，转入后多余余额继续留存。`release_lease_occupancy` 仅在已确认空房、结算明确暂缓时终止占用；实际离店日未提供则保持空，旧应收、押金和付款不改，不虚构退款。
- `rental_correction_review_rpc` → `convert_lease_to_daily_rpc` → 同一状态查询：仅针对误建为月付长租、两个月房费和押金已分列的 XOF 在住业务。原房费付款 ID、金额、日期、方式、录入人、流水和纸号保留，只更正业务归属与分配；原合同和取消的旧应收留存审计，押金继续保留在原押金凭证，不新收或退款。未知经办允许明确标为待补，保留已知客人，不能借用其他人的经办身份。普通新预订仍要求经办。
- `property_receipt_link_review_rpc` → `link_property_receipt_asset_rpc` → `property_receipt_link_status_rpc`：将已登记但未关联的手工物业收入，关联到收据清楚记载的 SACSI 房间；缺档时只建最小档案，建设和住用保持待核，不启用租售经营。金额、日期、原币和原凭证不变，不据此推定物业费应收已核销。

写入前先存原输入和新鲜 token；结果未知仅查原号。新状态查询带当前数据，历史完成本身不等于当前仍一致。所有新私有请求表启用 RLS、不给员工直接表权限；公开入口撤销匿名和服务角色执行权。维护发布只含 DDL，真实业务由员工本人单独执行。
