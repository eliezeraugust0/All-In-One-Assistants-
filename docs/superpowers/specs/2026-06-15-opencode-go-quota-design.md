---
name: opencode-go-quota
description: OpenCode Go 套餐用量查询功能设计文档
status: draft
created: 2026-06-15
---

# OpenCode Go 套餐用量查询功能设计

## 背景

cc-switch 管理多个 AI 供应商配置。当 Claude/Codex 等应用的 Provider 使用 OpenCode 作为后端路由时，用户需要能看到关联的 OpenCode Go 套餐的用量（滚动~5h / 每周 / 每月百分比），以便在额度耗尽前切换供应商。

## 设计目标

- 用户在用量查询配置中新增"OpenCode Go 套餐"模板类型
- 手动填写 workspaceId 和 authCookie
- Rust 后端爬取 `opencode.ai` Dashboard 获取用量
- 复用现有 `UsageFooter` 通用渲染路径显示三个窗口的用量

## 架构总览

```
UsageScriptModal (新模板类型 "opencode_go")
  → 用户填写 workspaceId, authCookie
  → 存储到 provider.meta.usage_script
  → useUsageQuery → usageApi.getOpencodeGoQuota()
    → invoke("get_opencode_go_quota", { workspaceId, authCookie })
      → Rust services::opencode_go::get_opencode_go_quota()
        → reqwest GET opencode.ai/workspace/{id}/go
        → 正则解析 SolidJS SSR 数据
        → 返回 UsageResult (3 个 UsageData 条目)
  → UsageFooter 通用渲染路径
```

## 详细设计

### 1. 模板类型常量

**文件**: `src/config/constants.ts`

新增 `TEMPLATE_TYPES.OPENCODE_GO = "opencode_go"`。

归类为 native 模板（无需 JavaScript 脚本），与 GITHUB_COPILOT / TOKEN_PLAN / BALANCE / OFFICIAL_SUBSCRIPTION 同级。

### 2. UsageScriptModal 变更

**文件**: `src/components/UsageScriptModal.tsx`

- 预设模板按钮区增加 "OpenCode Go 套餐" 按钮
- 选中时显示 workspaceId 和 authCookie 两个输入框（均为密码模式，authCookie 较长）
- 测试按钮调用 `usageApi.getOpencodeGoQuota()` 并 toast 结果
- 保存时清除脚本 code（native 模板无需脚本）

配置字段存储示例：
```json
{
  "templateType": "opencode_go",
  "opencodeGoWorkspaceId": "ws_xxx",
  "opencodeGoAuthCookie": "eyJ...",
  "enabled": true,
  "autoQueryInterval": 5
}
```

### 3. 前端 API 层

**文件**: `src/lib/api/usage.ts`（扩展）

新增 `getOpencodeGoQuota(workspaceId, authCookie)` 方法，调用 Tauri 命令 `get_opencode_go_quota`。

### 4. Rust 后端

**文件**:

- `src-tauri/src/commands/opencode_go.rs` — Tauri command 入口
- `src-tauri/src/services/opencode_go.rs` — 核心 scraping 逻辑

Tauri command:
```rust
#[tauri::command]
pub async fn get_opencode_go_quota(
    workspace_id: String,
    auth_cookie: String,
) -> Result<UsageResult, String>
```

Scraping 逻辑:

1. 构造 URL: `https://opencode.ai/workspace/{workspaceId}/go`
2. 发送 GET 请求，Header:
   - `User-Agent`: Firefox UA
   - `Accept: text/html`
   - `Cookie: auth={authCookie}`
3. 超时: 10 秒
4. 正则解析 HTML 中的 SolidJS SSR 数据，提取三个窗口：
   - `rollingUsage`: usagePercent + resetInSec
   - `weeklyUsage`: usagePercent + resetInSec
   - `monthlyUsage`: usagePercent + resetInSec
5. 转换为 `UsageResult`:
   - 每个窗口生成一个 `UsageData`:
     - `planName`: "5h" / "Weekly" / "Monthly"
     - `used`: usagePercent
     - `remaining`: 100 - usagePercent
     - `total`: 100
     - `unit`: "%"
     - `extra`: 格式化的倒计时文本（直接在 Rust 端计算），如 `"▼2h30m"` 或 `"▼4d12h"`
       - 纯文本格式，非 JSON 字符串，`UsagePlanItem` 直接展示

错误处理:
- HTTP 非 200 → 返回有意义的错误（包含状态码和响应摘要）
- 正则无法匹配任何窗口 → 提示 parse 失败
- 网络超时 → 提示超时

### 5. 注册 Tauri 命令

- `src-tauri/src/commands/mod.rs` — 添加 `mod opencode_go` 并 `pub use`
- `src-tauri/src/lib.rs` — 注册 `get_opencode_go_quota` 命令

### 6. 查询 hook 集成

现有 `useUsageQuery` 已经通过 `templateType` 路由到不同的查询路径。需要扩展 `usage.ts` 中的 `fetchUsage` 函数（或在 `queries.ts` 层面），使 `opencode_go` 模板类型触发 `getOpencodeGoQuota` 调用。

具体路径：检查 `usage.ts` 中的 `usageApi.getUsage()` → 根据 templateType 分发。OpenCode Go 需要单独处理，类似 Copilot 和 Token Plan 的独立路径。

### 7. UI 展示

#### 展开模式（ProviderCard 内）
完全复用 `UsageFooter` 的通用展示路径（非 Token Plan 路径）。三个 `UsageData` 条目自然显示为三行：

```
💰 5h         ▼2h30m           used 80.00 | remaining 20.00 %
💰 Weekly     ▼4d12h           used 30.00 | remaining 70.00 %
💰 Monthly    ▼12d8h           used 45.00 | remaining 55.00 %
```

各字段对应：
- `planName`: "5h" / "Weekly" / "Monthly" → 标题区显示
- `extra`: 倒计时文本（如 `"▼2h30m"`）→ 中间区显示
- `used` / `remaining` / `total` / `unit`: 百分比数值 → 右侧区显示

#### Inline 模式（ProviderCard 尾部紧凑行）
使用 `UsageFooter` 现有的通用 inline 路径，自然只取第一个 `UsageData`（5h/rolling）显示。

### 8. UsageFooter 适配

**文件**: `src/components/UsageFooter.tsx`

通用 inline 路径已经自动兼容（只取 `data[0]`），无需额外逻辑。展开模式也自动兼容，三个条目作为独立 `UsagePlanItem` 渲染。
```

