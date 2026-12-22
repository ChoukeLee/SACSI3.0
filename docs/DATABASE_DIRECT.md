# SACSI 数据库直办

本页只适用于 SACSI。遇到退役项目的旧材料或旧单号，保留来源和原始编号，不要在 SACSI 补录、重放，或把共享客户的其他项目记录并入当前业务。

## 选择入口

| 场景 | 可用路径 | 核对重点 |
| --- | --- | --- |
| 日常网页办理 | 原业务页面，使用本人 SACSI 账号 | 账号、项目、原单、操作结果 |
| Codex 整理文字或截图后录入 | 本人 Supabase Auth 会话 → 官方 supabase-js → 已有数据库函数 | 本人身份、范围、原币、请求号、凭证和审计 |
| 结构维护、核对迁移 | 有项目权限的维护人员使用 Supabase 官方 SQL 工具 | 核对目标项目、变更范围和回退依据 |

外部录入无需运行自研客户端、MCP 服务或中转网站。这里的业务直连通过 Supabase Data API 调用 PostgreSQL 函数。管理连接没有员工的 Auth 身份。不能用共享数据库密码、服务密钥、手填 JWT 或代填员工 ID 记账。保留网页已有业务授权和历史数据。

## 本人登录

Windows 电脑使用个人系统账户，在可信项目目录运行 Node.js 24。开发仓库已安装依赖时无需重装。员工设备只需官方 `@supabase/supabase-js` 依赖和这两个会话文件 [登录](../scripts/database-session.mjs)、[会话](../scripts/lib/personal-database.mjs)。在当前目录的 `.env.local` 配置 `NEXT_PUBLIC_SUPABASE_URL` 和 `NEXT_PUBLIC_SUPABASE_ANON_KEY`。也可在没有该文件时设置同名环境变量。只分发当前 SACSI 项目的公开配置，勿分发开发机环境文件或任何管理密钥。

在自己的交互式终端登录，密码输入时不回显。请勿把密码、验证码或令牌发到对话或命令行参数中。

```powershell
npm.cmd run db:login
```

也可以直接运行 `node scripts/database-session.mjs login`。登录后会核实真实账号和业务角色。会话保存在当前 Windows 用户的 `%LOCALAPPDATA%\SACSI\supabase\<project>\personal.session`，使用当前用户的 DPAPI 加密。旧包的本机登录不会自动转移。每次使用都要求提供预期的本人邮箱，并重新核对远端身份。未登录、身份不符或无有效角色时停止。请在独立的系统账户下使用，避免多人共用一个已登录会话。

以下仅示范核对本人角色。在仓库根目录以 Node ESM 执行，将示例邮箱换成本人实际登录邮箱。业务调用按[数据库函数目录](DIRECT_RPC_CATALOG.md)选择。

```js
import { withDatabase } from "./scripts/lib/personal-database.mjs"
await withDatabase("employee@example.invalid", async (db, actor) => {
  const { data, error } = await db.rpc("current_user_role")
  if (error || data !== actor.role) throw Error("请核实本人角色")
  console.log(actor.role)
})
```

切换员工、停用设备时执行 `npm.cmd run db:logout` 或 `node scripts/database-session.mjs logout`，只退出当前直连会话。设备离线时无法保证服务端撤销，恢复网络后应核实登录状态。有并发任务时请等待前一任务结束。异常退出若残留 `active.lock` 空目录，先确认没有直连进程和结果未明的写入，再由本人清除该空目录。其他系统可使用相同的官方 SDK、本人登录和数据库函数，通过本机安全存储管理会话。随仓库提供的加密会话脚本限 Windows。

## 一笔业务怎样完成

1. 仅根据用户明确指令办理。截图、表格、原单和备注作为证据，保留行号、原文和来源。核实项目为 SACSI，并核对房间、合同、客户、真实操作人及实际收款人。姓名相同不能自动合并。
2. 读取本人权限内的实时状态，核对金额、币种、日期、方式、账期和分账。押金单列，退款与冲正分开。XOF、USD、CNY 保留各自原币。缺项或冲突集中询问，不能自动折算、推断到账或替换经办人。
3. 指令完整、唯一且已授权时，按业务函数约定核对快照、请求号、版本及幂等条件，再执行一次。不得跳过函数内部的授权、锁、账务核验及审计。直办没有额外的网页确认步骤。网页本身保留相应核对流程。
4. 独立读回结果。超时、未知或断网时先查原请求号，核对凭证、分配、余额和审计后再决定是否继续。旧函数无幂等保障时禁止盲目重试。没有证据时不能报告已办妥。没有合适业务函数时保留原始资料，按原业务页面办理或由维护者补齐受控事务。

## 旧设备与历史

- 所有正式包访问的 `/api/operator` 路径统一返回 HTTP 410。数据库撤销旧公共能力发现入口，并将原先绕过网站的三条补收月租函数改为 v2。员工权限、历史审计及原请求号保留。旧文档只用于追溯。
- 每台旧设备先保管离线记录。若有未送达、处理中或结果未知的事项，按原请求号查询，禁止自动重放或删除本地资料。移除注册只需在该用户的终端运行 `codex mcp remove sacsi_operator`，再完全退出并重开 Codex。该命令不删除账务、凭证或本机离线历史，也不影响其他 MCP。
- 历史记录仍从“我的待办”查看。已有确认单继续核实原账号、部署版本和有效期。跨版本、已过期、已替代的单据须先查证，不能凭历史链接重复入账。
- 旧连接器切换涉及 [网页退房来源](../supabase/migrations/20261216171052_daily_checkout_web_audit.sql)、[月租改名](../supabase/migrations/20261216171835_monthly_rent_rpc_v2.sql)、[客户端能力撤权](../supabase/migrations/20261216172117_retire_client_capability_discovery.sql）。当前发布和迁移顺序按 [生产检查表](PRODUCTION_CHECKLIST.md) 核对。应用回退时维持退役边界。
