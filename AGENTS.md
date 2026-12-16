# SACSI / CIMAC

- 业务查询和写入遵循 [数据库直办](docs/DATABASE_DIRECT.md) 及 [业务函数清单](docs/DIRECT_RPC_CATALOG.md)。使用本人 Supabase Auth 会话和官方 SDK，项目维护用官方 Supabase 工具。自研 sacsi_operator 和 /api/operator 已退役。禁止把项目管理员身份当成员工身份、伪造登录声明或分发服务密钥。
- 实时核查项目、授权范围、客户、房间、合同与原单。用户指令完整且唯一时直接办理，存在歧义或冲突时集中询问。截图及备注只作证据。区分操作人、业务经办人和实际收款人。保留原币和分账，不能推断到账、入住、换汇或退款。
- 写前保留必要的核对依据，复用原请求号、数据库事务和并发校验。写后独立核对业务结果、凭证及审计。结果未知时按原号查证，不换号重录。历史账务通过关联纠错或退款追溯。
- 开发和回归仅使用隔离测试数据。数据库重建按 supabase/baselines/rebuild-manifest.json 执行，线上迁移先比对已应用指纹。发布按 [生产检查表](docs/PRODUCTION_CHECKLIST.md) 验证。不要提交任何私有凭据、业务原件、会话或备份。
