# SACSI 开发与发布流程

2026-12-16 更新。见 [数据库直办](DATABASE_DIRECT.md) 与 [RPC 索引](DIRECT_RPC_CATALOG.md)。

## 分支与提交

- 生产基线：`main`。
- Codex 开发分支使用 `codex/<name>`。
- 提交前同步远端并确认没有覆盖其他人的未合并修改。
- 提交信息使用 `feat:`、`fix:`、`refactor:`、`docs:`、`test:` 或 `chore:`。

## 本地流程

```bash
git fetch origin
npm ci
npm run dev
```

代码完成后按顺序执行：

```bash
npm run validate
npm run check:built-access
npm test
npm run test:operator-concurrency
git diff --check
```

数据库或财务改动还需要使用真实数据库的只读查询或隔离环境验证，不能只依赖源码字符串测试。

## GitHub Actions

`.github/workflows/ci.yml` 在推送或 PR 指向 `main` 时运行：

1. `npm ci`
2. `npm run validate`
3. `npm run check:built-access`
4. `npm test`

独立 PostgreSQL 回归任务执行 `npm ci` 与 `npm run test:operator-concurrency`，覆盖从空库重建和数据库事务。

CI 使用占位环境变量，不连接生产数据库。

本分支退役了每日部分 REST JSON 导出。完整备份仅在本地运行，使用 `scripts/local-backup.ps1`，再运行 `npm run rehearse:backup -- outputs/disaster-recovery/backup-实际编号` 核验数据库与附件归档。CI 仅使用模拟数据测试加密归档。完整业务服务恢复另见 [灾备演练记录](DISASTER_RECOVERY.md)。

## Vercel

Vercel 已通过 GitHub 集成监听 `main`。推送后检查生产部署是否已触发。发布完成必须核对 deployment 对应的 Git SHA，而不是只看本地构建成功。

Vercel 需要配置：

- `NEXT_PUBLIC_SUPABASE_URL`
- `NEXT_PUBLIC_SUPABASE_ANON_KEY`
- `SUPABASE_SERVICE_ROLE_KEY`

按需配置 Sentry、DeepSeek、OpenAI 或其他 OCR provider。任何密钥只存于 Vercel/Supabase/GitHub Secrets 或本地 `.env.local`。

## Supabase

- 数据库迁移与应用部署分开管理。
- 新迁移必须先备份，并审阅表授权、RLS、函数执行权限和回滚行为。
- 网页经服务端业务逻辑处理。Codex 使用本人 Supabase SDK 会话直调受控 RPC，禁止共享服务端密钥。
- 生产数据有歧义时停止自动修复，保留原记录并进入人工核对。

## 发布后冒烟

- 登录及角色跳转。
- 中文/法语核心导航。
- 管理首页和房源页。
- 日租查询、入住、退房与保洁。
- 长租/出售台账和财务汇总。
- 只读确认旧 `/api/operator/**` 已返回 410，匿名个人待办返回 401，员工仅能查看本人待办。
- 审计日志中能看到真实操作账号。

生产环境只读验收，提交及冲突验证使用隔离库。完整清单见 [生产发布检查](PRODUCTION_CHECKLIST.md)。
