# AGENTS.md — AI 协作入口

AI 对话机器人 monorepo，npm workspaces 管理前端（web/）和后端（server/）。

## Commands

- `npm run dev` — 并发启动前后端（端口 5173 / 3000）
- `npm run dev:web` / `dev:server` — 仅启动一端
- `npm run build:web` — 构建前端到 `web/dist/`
- `npm run check:all` — Harness + Prettier + ESLint + Stylelint + Test + Build
- `npm run sync:agents` — 同步 `.agents/` 到各 AI 工具

## Map（结构索引）

|路径|是什么|
|-|-|
|`.agents/context/`|稳定事实：技术栈、架构、工作流（含 harness-governance）|
|`.agents/skills/`|任务 workflow（按需触发）|
|`docs/harness/`|前后端架构规范|
|`docs/reference/`|命名 / markdown / css / 组件写法|
|`docs/specs/` / `docs/exec-plans/`|需求规格 / 执行计划（active + completed）|
|`.agents/skills/code-review/SKILL.md`（IDE 内手动审查）|code review|
|`.agents/skills/git-commit/SKILL.md`（commit message）|git 提交|
|`.agents/skills/git-branch/SKILL.md`（操作流程）|开分支/合并/发布/冲突/hotfix|
|`docs/harness/git-workflow.md`|分支模型/路径约束/版本号/禁止项/发布流程/冲突处理/worktree|

## Guardrails（硬性红线）

- 只做用户明确要求的事。布局≠交互，样式≠逻辑，修 bug≠重构。
- 禁止捏造接口字段、环境变量名、业务规则。
- 不修改 `server/.env` 等环境文件；不把 secrets / API key / token 写入会提交的文件（含 `.env.example`）。
- 不手改 lock 文件（由 npm install 更新）。
- 以下情况必须停下来问用户：需求有歧义、多个方案有不同产品后果、范围超出原始需求。

## Contributor Rules（harness 结构约定）

- `<!-- -->` 注释的内容 AI 不读、不引用（视为人工禁用）。
- `ISSUES/`、`总结/`、`docs/**/completed/` 为历史记录，不作为现行规则依据。
- 改规则改 `.agents/`，不改 `.claude/` 等同步副本；改完跑 `npm run sync:agents`。

## Default Protocol（动作触发）

- AI 启动时读 `.agents/ignore`
- 只读事实查询（≤3 文件 & ≤1 命令可答）：直接执行并回答，不建 Todo、不扩张阅读。
- 命名/格式/写法不确定：查 `docs/reference/`
- 改 web/src/** 逻辑：读 `.agents/context/frontend-context.md` + `docs/harness/frontend-rules.md`；新增、修改或修复组件、hook、工具函数、状态或交互行为时调 `test-driven-development` skill，并补/改同目录 `*.test.ts(x)`
- 改 server/**：读 `.agents/context/backend-context.md` + `docs/harness/backend-rules.md`
- 改 `/api/chat` 请求体、SSE 帧字段，或服务端心跳/三段式超时/帧缓冲/宽限期/保留期等流参数：读 `docs/harness/architecture.md` 的「API / SSE 契约」确认跨端约束，具体取值看 `.agents/context/backend-context.md` 与 `.agents/context/frontend-context.md`；`server/` 与 `web/src/` 必须同批改，并在 `docs/ledger/CORE-LEDGER.md` 记条目
- 加依赖/改 workspace：读 `.agents/context/project-overview.md` + `docs/harness/architecture.md`
- 改 `.agents/**`、`AGENTS.md`、`docs/harness/**`、`package.json` harness script、`.husky/**`：先读 `.agents/context/harness-governance.md`
- 用户要求前端设备/平台适配、跨端兼容、系统识别、PC/H5 分流或 Native/WebView 能力检测与降级时，使用 `.agents/skills/platform-frontend-adaptation/SKILL.md`，无需点名具体系统；单纯 UI 美化、原生安装打包、HDC/ADB、代理证书和单纯实机浏览器操作不加载该 Skill
- 任何代码改动：先调 `.agents/skills/karpathy-guidelines/SKILL.md`（显式假设、最小改动、可验证标准）
- 凡涉及用户可见行为/视觉/交互的改动（UI 组件、Hook、状态、API 契约、数据流），除小 bugfix / 单文件小改动 / 无设计决策外，须先走 superpowers 插件系统提供的 `brainstorming` SKILL
- 接到新需求：走 `.agents/skills/new-requirement/SKILL.md` 路由
- 改 web/src/** 涉及布局/样式/响应式/交互：调 `.agents/skills/frontend-visual-verification/SKILL.md`（4 档：T1 DOM 探针 / T2 单截图 / T3 多断点 / T4 含交互态）
- 用户说 review/审查：走 `.agents/skills/code-review/SKILL.md`
- 任务首次代码改动前：`git rev-parse --abbrev-ref HEAD` 确认分支；main / release/* / develop 先按 `.agents/skills/git-branch/SKILL.md` 切 feature 分支
- commit 走 `git-commit` SKILL（本地 commit），message 规则以 `.commitlintrc.cjs` 为准；push 走 `git-branch` SKILL（检查落后 → push）；分支/合并/发布/冲突/hotfix 也走 `git-branch` SKILL
- 实现完成：`npm run check:all` 通过后主动询问是否需要 code review
- 完成任务 / 声称修复：必须给可验证证据（命令输出 / 截图 / 数据），不是「应该好了」；修 bug 的证据必须包含复现该 bug 的测试失败输出，以及修复后同一测试通过的输出
