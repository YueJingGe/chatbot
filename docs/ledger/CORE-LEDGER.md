# Core Change Ledger

> 记录核心模块变更的决策理由。当改动涉及 `web/src/hooks/`、`web/src/types/`、`server/`、`.agents/**` 或 `docs/harness/**` 时，请在本文件追加条目。
>
> 填写原则：诚实、简洁、面向 review。不需要每个字段都写，但 `Why the change is unavoidable` 必须回答。

## 条目模板

```markdown
### YYYY-MM-DD | scope | 简短描述

- Added: 新增了什么
- Reused: 复用了什么现有逻辑/组件/类型
- Removed: 删除了什么
- Consolidated: 合并/折叠了什么重复代码
- Why the change is unavoidable: 为什么必须做这个改动，不做的代价是什么
- Smaller-diff alternative considered: 是否考虑过更小的改动方案，为什么被否决
```

## 变更记录

### 2026-09-22 | frontend | 组件目录化与测试同目录组织

- Added: `docs/harness/frontend-rules.md` 中新增「组件目录」规则，要求每个组件使用 `components/<Component>/index.tsx` 与 `index.module.less`。
- Reused: 保留现有 React.memo、CSS Modules、BEM 命名等既有约定。
- Removed: 删除 `web/src/components/__tests__/` 与 `web/src/utils/__tests__/` 子目录；测试文件平铺到源码同目录。
- Why the change is unavoidable: 用户明确要求 `components/` 下文件以 `demo` 为样例采用目录化结构；测试与源码同目录可降低新增测试的认知成本，并避免后续删除 `demo/` 时需要调整 Vitest 配置。
- Smaller-diff alternative considered: 仅移动源码而不同步规则文档。被否决，因为规则文档是 AI 协作的事实源，代码与文档不同步会导致后续 agent 继续生成旧结构。

### 2026-09-22 | harness | 前端测试规范与 AGENTS 触发规则

- Added: 新增 `docs/harness/frontend-testing.md` 规范；在 `AGENTS.md` Default Protocol 中要求新增或改变前端行为时调用 `test-driven-development` skill 并补充同目录测试；根 `package.json` 的 `check:all` 在构建前运行 `npm run test --workspace=web`。
- Reused: 复用已验证的 Vitest + Testing Library + jsdom 工具链与 `web/src/test-utils/vitest.setup.ts`。
- Why the change is unavoidable: 消息复制功能已用 TDD 实现，但 harness 未固化测试策略、AGENTS 未定义触发规则、`check:all` 不跑测试，导致后续前端改动可能回退到无测试状态。
- Smaller-diff alternative considered: 仅在 `frontend-context.md` 中口头记录测试命令，不纳入 AGENTS 触发与质量门禁。被否决，因为无法保证后续需求会实际执行测试。

### 2026-09-22 | harness | 本地化 TDD skill 并收紧 new-requirement 触发条件

- Added: 将 `test-driven-development` skill 从 Qoder marketplace 插件复制到 `.agents/skills/test-driven-development/`，并同步到 `.claude/skills/`。
- Changed: `new-requirement` skill 由“自动路由”改为“显式路由”，仅在用户明确说“新需求”“新功能”“加一个 xxx”或显式调用 `/new-requirement` 时触发；不再从“帮我做 xxx”“做 xxx”等模糊表述自动推断。
- Why the change is unavoidable: 用户反馈“新增一个纯工具函数”被误判为 L1 新需求并生成 spec，导致小改动流程过重；同时 TDD skill 原依赖外部插件，未纳入项目单一事实源，存在规则漂移风险。
- Smaller-diff alternative considered: 仅放宽 L0 文件数阈值（把测试文件不计入），保留自动路由。被否决，因为问题的根源是触发条件过宽，即使放宽阈值仍会为非需求类任务生成 spec；显式触发更符合“用户说需求才走需求流程”的直觉。

### 2026-09-22 | harness | git-commit skill 增加提交与推送双重确认

- Changed: `git-commit` skill 触发条件从“用户要求提交或完成任务后”收紧为“用户明确说提交/commit 时才触发”；流程增加 commit 前确认、push 前确认两步；不再在 commit 后自动 push。
- Why the change is unavoidable: 用户反馈完成任务后 agent 自动 commit/push，未等待确认，导致无法审查就推送到远端；同时容易把尚未验收的 harness 调整提前发布。
- Smaller-diff alternative considered: 仅取消自动 push，保留完成任务后自动 commit。被否决，因为用户本意是“只有用户要求才触发提交”，自动 commit 同样越界。

### 2026-09-22 | harness | TDD 触发条件改为代码改动类型并强化 bug fix 证据

- Changed: `AGENTS.md` 第 46 行 TDD 触发条件从“新增或改变行为”改为“新增、修改或修复组件、hook、工具函数、状态或交互行为”；第 58 行“声称修复”的验收标准增加“必须包含复现 bug 的测试失败输出，以及修复后同一测试通过的输出”。
- Changed: `test-driven-development` skill 增加“Bug Fix TDD”专节，明确要求先写复现测试、保留失败输出、再修复代码；并在 Common Rationalizations 与 Red Flags 中增加 bug fix 专属条目。
- Changed: `docs/harness/frontend-testing.md` 扩展“测试先行”章节，新增“Bug Fix 的 TDD 要求”小节， checklist 同步要求保留失败输出。
- Why the change is unavoidable: 用户指出 TDD 触发应看代码改动类型而非 prompt 关键词；同时“修改bug吧”那次交互显示 agent 先改代码后补测试，说明仅有触发条件无法保证真正执行 Red-Green，必须增加 bug fix 专用流程与证据要求。
- Smaller-diff alternative considered: 仅改 AGENTS.md 触发条件，不动 TDD skill 与 frontend-testing.md。被否决，因为只改入口仍会让 agent 在"已触发 TDD"后跳过 Red 阶段；必须从入口、流程、证据三处同时收紧。

### 2026-09-23 | harness | 提交机制与 Harness 自校验

- Added: `scripts/check-harness.mjs` 与 `npm run check:harness`；`check:all` 首位并入 harness 检查。
- Added: `commit`/`cm` 双入口 script；`.husky/pre-commit` 增加 `lint.skipLintStaged` 跳过判断；`.czrc` 限定 czg 向导 type 为 9 类。
- Changed: `.agents/skills/git-commit/SKILL.md` 删除 type/scope 表格，改为直接引用 `.commitlintrc.cjs`；`.commitlintrc.cjs` 注释去悬空引用；`llms.txt` 更新命令表。
- Changed: lint-staged 中 eslint/stylelint 增加 `--cache`。
- Changed: lint-staged 的 web/src 规则中 `test:changed` 命令增加 `arch -arm64` 前缀，避免 x86_64 架构的 git 启动 hook 时 node 以 x64 运行而缺少 `@rollup/rollup-darwin-x64`。

### 2026-09-23 | harness | git-commit skill 交互确认与 add 方式收紧

- Changed: `.agents/skills/git-commit/SKILL.md` 要求 `AskUserQuestion` 的 question 字段必须内联当前分支、文件清单、message 全文及依据，禁止"以下"等悬空引用；提交前 add 改为对每个文件用显式路径，禁止 `git add -A` / `git add .` 兜底。
- Why the change is unavoidable: 实测新会话调用 skill 时确认面板未展示清单，用户无法审查拟提交内容与 message；`git add -A` 兜底会把工作区其他未确认改动一并提交，已造成过越权提交实例。
- Smaller-diff alternative considered: 仅在 skill 里加"展示清单"的模糊要求，不指定必须内联到 question 字段。被否决，因为模糊要求无法保证确认面板里实际出现清单。

### 2026-09-23 | harness | git-commit skill message 选择改为多候选倾向

- Changed: `.agents/skills/git-commit/SKILL.md` 步骤 5/6 从"生成单个 message 草案后 A/B/C 确认"改为"根据改动生成 2-3 个候选 message（不同 type/scope 倾向），用 `AskUserQuestion` 让用户选择 A/B/C 或 D 取消"。
- Why the change is unavoidable: 用户希望根据代码改动看到多个 message 倾向再选，而不是只能接受/修改/拒绝单个草案；多候选更贴合"根据改动交互式问我倾向哪个描述"的交互方向。
- Smaller-diff alternative considered: 保留单草案 + "B 修改"选项，让用户用文字补充。被否决，因为无法让用户在多个完整候选间直接比较选择，交互效率更低。

### 2026-09-23 | harness | git-workflow.md 补充 develop 规则与保护策略缺口

- Added: `docs/harness/git-workflow.md` 新增 `develop` 分支使用规则（集成测试分支、feature/fix 合入方式、与 main 同步方式）；新增 GitHub ruleset 已知缺口说明（PR 来源分支未限制，需人工把关）；新增 post-checkout/post-merge hook 自动同步说明。
- Changed: `docs/reference/naming.md` 分支示例 `feat/weather-api` 修正为 `feature/weather-api`；`docs/reference/react-components.md` 扩展为项目实际组件写法参考；归档目录扁平化并统一 `YYYY-MM-DD-` 前缀；`web/src/App.tsx` 改为命名导出并保留默认导出兼容。
- Why the change is unavoidable: 规范文档与实际运行存在偏差（develop 定位不清、ruleset 缺口只散落在 ISSUES、分支示例错误、组件导出实践未文档化），沉淀后减少 agent/新成员对流程的误解。
- Smaller-diff alternative considered: 仅修正 naming.md 一行，其他不动。被否决，因为单点修正无法解决 develop 用法、PR 层面保护、组件规范引用等多处不一致。

### 2026-09-24 | harness | 前端 TDD 分层治理（Skill + 门禁 + 文档/计划）

- Added: `scripts/check-frontend-tdd.mjs` 检查本次 git 变更中 `web/src/**` 逻辑文件是否带同目录测试；`fix`/`hotfix` 类提交额外检查是否包含测试文件变更。
- Added: `npm run check:frontend-tdd` script，并入 `npm run check:all`；`.husky/pre-commit` 与 `.husky/pre-push` 挂载该门禁。
- Changed: `docs/harness/frontend-testing.md` 新增"三层治理"小节，明确 Skill 层、门禁层、文档/计划层职责与引用关系；spec/exec-plan 模板在验收与 Verification Strategy 中引用 TDD skill 与门禁，不重复定义规则。
- Why the change is unavoidable: 已有 TDD 依赖 AI 会话中自觉调用 skill，存在绕过或遗忘风险；同时 Skill、门禁、计划模板存在多套写法的漂移可能，需要机器兜底与单一引用链。
- Smaller-diff alternative considered: 仅在 `frontend-testing.md` 中口头要求补测试，不新增门禁脚本。被否决，因为无机器校验的规则会被事后补测试冒充按序执行，无法保证 Red-Green 真实发生。

### 2026-09-24 | harness | Push-gate ledger 惰性模板与 What to do next

- Added: `scripts/push-gate.mjs` 解析 ledger 条目中日期与 scope，判断本次核心路径改动是否被近期条目覆盖。
- Added: 核心路径变更未被覆盖时，自动在 `docs/ledger/CORE-LEDGER.md` 末尾追加带日期、scope、涉及文件清单与待填写字段的模板条目，并输出可执行的 "What to do next" 提示。
- Changed: `scripts/push-gate.mjs` 复杂度敏感命中提示改为"请在现有 ledger 条目中补充变更理由"；轻量模式仅 warning，strict 模式阻塞 push。
- Changed: `.agents/skills/git-commit/SKILL.md` 提醒措辞更新为"pre-push 会兜底生成模板，但仍建议在 commit 前主动补录"。
- Why the change is unavoidable: 旧检查只验证 ledger 文件是否存在，无法保证每次核心路径改动都被记录；缺少可执行 next step 导致 push 被拦后用户不知如何处理。
- Smaller-diff alternative considered: 保留文件存在检查，仅改进错误提示。被否决，因为文件级检查仍会漏掉同一文件多次改动的记录缺失。

### 2026-10-10 | harness | 新增 platform-frontend-adaptation skill

- Added:
  - 平台设备适配技能 `platform-frontend-adaptation skill`
  - 平台设备适配规则 `docs/reference/platform-frontend-adaptation.md`
  - 平台设备适配公共方法 `web/src/utils/browser.ts`
  - 平台设备适配应用于`右上角在线文案`展示
  - 平台设备适配应用于`页面底部`展示
- Reused: 待填写
- Removed: 待填写
- Consolidated: 待填写
- Why the change is unavoidable: 待填写
- Smaller-diff alternative considered: 待填写

涉及文件：

- .agents/skills/harmony-frontend-adaptation/SKILL.md
- .agents/skills/harmony-frontend-adaptation/agents/openai.yaml
- .agents/skills/platform-frontend-adaptation/SKILL.md
- .agents/skills/platform-frontend-adaptation/agents/openai.yaml
- web/src/hooks/useConversation.test.ts
- web/src/hooks/useConversation.ts

### 2026-10-12 | frontend | 选中文本引用与复制

- Added: 新增 `useTextSelection` hook（选区监听与 assistant 气泡内校验）、`SelectionToolbar` 弹层组件（引用/复制，复制后 3 秒自动消失）、输入框引用条（`InputArea` 新增 quote props）、用户气泡引用行（`MessageList` 渲染 quote）、`ConversationMessage.quote` 字段与 `REF_TEXT_MIME_TYPE` 契约常量、server `mergeRefTextMessages`（识别 `ref_text/plain` 独立项，仅消费最后一个，拼进当轮问题 `[引用材料]/[问题]`，不透传 mimeType）。
- Reused: 复用 antd `message` 反馈、`copyToClipboard` 工具、SSE 流式链路与函数式消息状态更新。
- Consolidated: 引用清空逻辑统一收口在 App `updateQuote`（状态与 localStorage 同源）：发送成功消费、失败/中断/服务端错误保留。
- Why the change is unavoidable: 用户要求选中回答文本后可引用到对话或复制，多次操作以最后一次为准；引用需随请求供模型参考并持久化展示，必须打通选区→状态→请求契约→服务端拼接全链路。
- Smaller-diff alternative considered: 仅前端把引用拼进问题文本发送、不动契约。被否决：服务端无法区分引用与用户输入，历史消息会重复拼接，且引用项需独立标记以便契约演进。

涉及文件：

- web/src/hooks/useTextSelection.ts + useTextSelection.test.ts
- web/src/components/SelectionToolbar/index.tsx + index.module.less + index.test.tsx
- web/src/components/InputArea/index.tsx + index.module.less + index.test.tsx
- web/src/components/MessageList/index.tsx + index.module.less + index.test.tsx
- web/src/types/conversation.ts + conversation.test.ts
- web/src/App.tsx + App.test.tsx
- server/server.js
- docs/specs/completed/2026-10-12-feature-text-selection-quote-copy.md
- docs/exec-plans/completed/2026-10-12-feature-text-selection-quote-copy.md

### 2026-11-05 | harness | 前后端契约单一事实源 + 依赖门禁 + Codex Git 命令门禁

- Added: `docs/harness/architecture.md` 新增「API / SSE 契约」节（请求体字段、4 类 SSE 帧 payload、3 个异常出口、5 条契约变更规则）与「新增依赖门禁」节（5 条）；`AGENTS.md` Default Protocol 新增 1 行契约同步触发；新增 `.codex/rules/git-gates.rules`（`git push`/`reset`/`restore`/`checkout --`/`clean`/`revert` → prompt；`npm run check:all`/`git status`/`git diff`/`git log` → allow）。新增 `.codex/hooks.json`（PreToolUse 拦截 Bash）与 `.codex/hooks/block-dangerous.py`（递归强制删除的变体识别）；`.gitignore` 白名单放行 `/.codex/`；`.coderabbit.yaml` 的 server 审查指令对齐契约节。
- Fixed: 2026-11-06 复审修正——拦截 hook 由 PostToolUse 改为 PreToolUse（原先命令执行后才拦截，等同无防护），并收紧匹配（-rf / -fr / -r -f / --recursive --force / sudo / 绝对路径 / `sh -c` 嵌套；按 shell 分隔符切段解析，避免 commit message 等文本误伤）；删除 Bash 命令记录脚本；`server/server.js` 把 SSE 响应头后置到请求体校验之后（400 恢复 JSON Content-Type），并新增非法 JSON 请求体的 400 `{ error }` 出口；`docs/harness/backend-rules.md` 与 `.agents/context/backend-context.md` 的 SSE 描述改为引用契约节，消除多事实源。
- Reused: 契约字段全部从 `server/server.js` 写入端与 `web/src/App.tsx` 解析端现有实现反推，未发明新字段；依赖门禁复用 AGENTS.md 既有「加依赖/改 workspace：读 `docs/harness/architecture.md`」触发行，未新增 Protocol 行；`.codex/rules` 语法照抄现有 `default.rules`（含 `match`/`not_match` 内联断言）。
- Removed: `.codex/hooks/log-bash.py`（Bash 命令记录功能，日志收益不抵维护成本）；未改动 `default.rules`。
- Why the change is unavoidable: 契约此前分散在后端写入与前端解析两处，任一侧改字段都没有规则要求同步，前端只会静默丢帧；新增依赖此前只有 monorepo 边界表、无准入门禁；push 与回滚类不可逆命令此前仅靠文档自觉，无机器兜底。
- Smaller-diff alternative considered: 只写 `.codex/rules` 不动文档。被否决——rules 只约束命令行为，无法阻止契约漂移；反之只写文档则 push/回滚仍靠自觉。本次严格按用户指定范围落地，后端测试规范、前端错误处理规范、`npm install` 门禁按用户要求暂不做。

涉及文件：

- docs/harness/architecture.md
- docs/harness/backend-rules.md
- .agents/context/backend-context.md
- AGENTS.md
- .coderabbit.yaml
- .gitignore
- server/server.js
- .codex/hooks.json
- .codex/hooks/block-dangerous.py
- .codex/rules/git-gates.rules

### 2026-11-10 | core | 修复聊天流与 Git 门禁的六类审查问题

- Fixed: `web/src/App.tsx` 缓存跨网络分块的 SSE 行并流式解码 UTF-8；通过引用修订号仅消费当前请求携带的引用。`server/server.js` 将 AbortSignal 传入 SDK 请求选项，并在 finally 统一清理超时定时器。
- Fixed: `scripts/check-frontend-tdd.mjs` 保留 porcelain 首行的前导状态空格，避免漏检未暂存文件；porcelain 分支排除已删除（`D` / `AD`）文件，与 `--diff-filter=ACMRT` 分支语义对齐，删除逻辑文件（连同其同目录测试）不再被要求补测试。
- Changed: `.husky/pre-commit` 与 `.husky/pre-push` 显式传播 TDD 和 ledger 检查退出码。husky 包装器 `.husky/_/h` 本就以 `sh -e "$s"` 执行 hook，故生产拦截行为不变；显式退出码只覆盖绕过 husky、直接 `sh .husky/pre-commit` 调用的场景。
- Added: `web/src/App.test.tsx` 的分块与引用竞态回归测试、`server/server.test.js` 的路由测试、`scripts/git-gates.test.mjs` 的门禁测试（以 `sh -e` 镜像 husky 真实调用方式，并额外覆盖非 `-e` 直接调用）；`server/server.test.js` 的 require 桩对未映射模块直接抛错，避免静默 undefined；后端与门禁测试接入 `package.json` 的 `check:all`。
- Reused: 现有 React refs、ReadableStream、AbortController、Node 内置测试运行器与 Vitest，未新增依赖。
- Why the change is unavoidable: 用户要求按优先级修复审查发现的问题；修复前的回归测试已复现回复丢失、引用误清空、超时失效、定时器遗留和门禁错误放行。
- Smaller-diff alternative considered: 仅修改实现但不接入自动回归检查。被否决，因为现有测试曾全部通过却未覆盖这些异常路径，需要让后续 check:all 和 CI 能持续发现回归。

### 2026-12-08 | core | 工具调用升级为结构化帧 + 可折叠卡片

- Added: `tool_call` 帧补 `toolCallId` 与 `args`（`arguments` 解析失败时为 `null`）；新增 `tool_result` 帧，携带 `ok` + `result` / `error`，并用可选 `message` 给出完成态摘要（过去式，如「已查询杭州的天气」）。`web/src/types/conversation.ts` 新增 `ToolCallStatus`（`running` / `success` / `error` / `unknown`）、`ToolCallRecord`（`id` / `tool` / `args` / `status` / `result?` / `error?` / `message?`）与 `ConversationMessage.toolCalls`。新增 `web/src/components/ToolCard/`：原生 `<button aria-expanded aria-controls>` 折叠卡片，四态文案（执行中 / 已完成 / 失败 / 调用结果未知），展开显示入参与结果或错误。`server/server.js` 用 `buildToolStatusMessage` / `buildToolDoneMessage` 分别生成进行时与完成态文案；入参非法、工具不支持、执行抛错三条失败路径统一走 `failTool()`，都发 `tool_result(ok:false)` 并向模型回填 `role:"tool"` 消息。`server/weather.js` 的 `getWeatherTool` 失败时直接抛错。
- Changed: `web/src/App.tsx` 按 `toolCallId` 新建/更新卡片，`tool_result` 的 `message` 覆盖 `tool_call` 的进行时文案、`ok` 决定成功/失败终态；整条流的失败判定收窄为 `data.error && data.status !== "tool_result"`，工具失败帧不再中断读取。流结束时仍为 `running` 的卡片在 `finally` 里统一落 `unknown`；续传继承已记录的卡片，`tool_result` 仍按 `toolCallId` 归位。
- Removed: `web/src/App.tsx` 中把 `data.status` 直接写进 `statusMessage` 的分支；`server.js` 中未包裹 try/catch 的 `JSON.parse(arguments)` 与内联状态文案三目表达式；`weather.js` 中把错误吞成字符串的 try/catch。
- Why the change is unavoidable: 只带 `tool` + `message` 的帧无法表达成功/失败与结果，前端无从判断工具是否执行成功、失败原因是什么；`JSON.parse(arguments)` 抛错会让整条流以「处理中断」结束；工具内部吞错则让卡片显示「已完成」而正文是失败说明，模型也拿不到 `ok:false` 无法自我修正。
- Smaller-diff alternative considered: 只在前端把 `message` 渲染成折叠样式、不改契约。被否决：没有 `tool_result` 就无法表达成功/失败/结果，也无法在断流时把卡片落到确定终态。

涉及文件：

- docs/harness/architecture.md
- docs/harness/backend-rules.md
- server/server.js
- server/server.test.js
- server/weather.js
- server/weather.test.js
- web/src/App.tsx
- web/src/App.test.tsx
- web/src/types/conversation.ts
- web/src/components/MessageList/index.tsx
- web/src/components/MessageList/index.module.less
- web/src/components/MessageList/index.test.tsx
- web/src/components/ToolCard/index.tsx
- web/src/components/ToolCard/index.module.less
- web/src/components/ToolCard/index.test.tsx

### 2026-12-08 | core | 可续传流注册表：断线续传 + 停止生成 + 三段式超时

- Added: 新增 `server/stream-registry.js`（进程内 run 注册表：`push` 自动加 `id:` 并入缓冲、`framesSince` 重放、`attach` 接管旧连接、`detach`、`settle`、`stop`、`dispose`、`sweep`；常量 `MAX_FRAMES=2000` / `MAX_RUNS=50` / `GRACE_MS=60s` / `RETENTION_MS=15s` / `SWEEP_INTERVAL_MS=10s`）。`server.js` 的 `/api/chat` 接入注册表：请求带 `streamId` 即建 run、每帧带 `id: <seq>`；请求带 `streamId` 且存在 `Last-Event-ID` 请求头（含 `0`）即续传语义，只补发该序号之后的帧，run 不存在或序号早于缓冲起点一律 `410`；注册表满且无可淘汰对象返回 `503`。新增 `POST /api/chat/stop`（命中 run 即 `stop(run, "user")`，未知/已结束的 `streamId` 幂等返回 `{ ok: true }`）与只读探测接口 `GET /api/chat/stream/:streamId`（返回 `{ status, lastSeq, stopReason }`，未命中 `404`，不注册订阅者、不刷活性时间）。
- Added: 三段式超时替代单一整轮超时：`TOTAL_TIMEOUT`（整轮，默认 300s，保留 `REQUEST_TIMEOUT` 回退）、`FIRST_TOKEN_TIMEOUT`（45s，每轮 `create` 前重置）、`INTER_TOKEN_TIMEOUT`（60s，每个 chunk 重置）；计时器只标记 `run.stopReason="timeout"` 再 `abort()`，由 `endAborted()` 统一收尾。`for await` 结束后清包间计时并检查 `controller.signal.aborted`——DashScope 兼容模式下 abort 会让上游流静默结束，只看 `finish_reason` 会把截断回答当正常完成。中止来源为 `timeout` / `grace` 时先补发 `{ "error": … }` 原因帧再 `res.end()`，`user` 不发帧，三者都不补发 `[DONE]` 且 run 终态置 `aborted`。
- Changed: 写帧统一走 `send()`（有 run 进缓冲并广播，无 run 直写 `res`）；心跳为每 5s 一条 `: ping` 注释帧，只写当前连接、不进续传缓冲，续传连接自带心跳；`res` 触发 `close` 且未 `writableEnded` 时，无 run 直接 `abort()` 上游，有 run 只 `detach()` 并进入 60s 宽限（从最后一个订阅者离开起算，生成侧 `push` 不重置）。巡检回收已结束的 run 时，断线过的 run 必须同时满足保留期与宽限期。
- Added: `web/vite.config.ts` 的 `proxy.configure` 监听 `proxyReq`，在 `res` close 且 `!res.writableEnded` 时 `proxyReq.destroy()`：Vite 默认只 `proxyRes.pipe(res)`，不传播浏览器断开，dev 下 `res.on("close")` 不触发、宽限期永不启动。
- Reused: 复用现有 SSE 写帧协议、`AbortController`、`generateUuid`、`node --test`；未新增依赖、未改 lock。
- Why the change is unavoidable: 断线后前端只能整条重发，模型会重算全部内容，费用与等待时间翻倍且工具调用会重复执行；关页或点停止后上游仍在生成，白白烧 token。没有中止原因帧时，服务端主动中止在前端只能表现为「断流」，重连耗尽后误报网络故障，用户看不到真实原因。
- Smaller-diff alternative considered: ① 只在客户端做「断线重发整条请求」——无法避免重复计费与重复的工具调用。② 用 Redis 持久化 run 状态——run 绑定的是上游 socket，Redis 只能存已生成的帧、无法恢复生成；当前单进程、单 run ≤2000 帧，内存占用不是瓶颈，且注册表接口已与存储实现解耦，多实例部署时只需替换该文件。

涉及文件：

- web/vite.config.ts
- docs/harness/architecture.md
- docs/harness/backend-rules.md
- server/stream-registry.js
- server/stream-registry.test.js
- server/server.js
- server/server.test.js

### 2026-12-08 | core | 客户端流内核：SSE 解析 + 退避续传 + 读超时 + 耗尽前核对

- Added: 新增 `web/src/utils/chatStream.ts`。`parseSSE` 严格按行解析：支持 `data:` / `id:`，忽略 `: ping` 注释行，剔行尾 `\r`，未完成事件重建回 `rest`，单帧解析失败只 `console.warn`。`streamChat` 承担续传链路：未收 `[DONE]` 即断流时按 500/1000/2000ms 退避（叠加 0~200ms 抖动）重连，最多 3 次；`Last-Event-ID` 在「调用方显式传 `initialSeq`（含 `0`）/ 已进入补读 / 已收到过帧」时必带，普通重试的零帧首请求不带；4xx 不重试、`410` 直接返回 `expired`，同一 `streamId` 并发调用返回 `busy`，`onFrame` 返回 `false` 可提前结束。
- Added: `READ_TIMEOUT_MS=10_000` 单次读取超时（内部 `ReadTimeoutError`），任意字节（含 `: ping`）到达即重置，`readTimeoutMs` 可注入；`probeStreamStatus` 在重试耗尽前核对服务端事实，自带 `PROBE_TIMEOUT_MS=3000` 期限，超时与请求失败均归 `unknown`；`settleAfterFailure` 统一请求抛错 / 5xx / 读流断三个失败出口：`finished` / `aborted` 且服务端有更多帧 → 免退避补读一次（只补一次，不计入重试），`finished` 无缺口 → `done`，补读后仍有缺口 → `error`，`aborted` → 带回 `stopReason`，`missing` → `expired`，`running` / 探测失败 → `error`。
- Changed: 退避等待与 `AbortSignal` 竞速，点停止后不再占着会话槽位空等；`isOnline()` 返回 false 时跳过退避直接返回 `offline` 并保留 `lastSeq`，把恢复交给用户手动点击。
- Reused: 复用既有 SSE 帧格式与 `id:` 序号、`AbortController`、Vitest；未新增依赖。
- Why the change is unavoidable: 没有读超时，真实断网下 `reader.read()` 会挂到 TCP 超时（几十秒到几分钟），界面无法区分「模型在思考」与「连接已死」；没有耗尽前核对，会把「服务端早已完成、只是终帧丢了」或「服务端已中止」误报成网络故障，用户只能重新生成并重复计费。
- Smaller-diff alternative considered: 只加前端读超时、不核对服务端状态。被否决：帧本身就可能丢在路上，前端无从判断该补读还是该报错，只能整条重发。

涉及文件：

- web/src/utils/chatStream.ts
- web/src/utils/chatStream.test.ts
- docs/harness/architecture.md

### 2026-12-08 | core | 会话级中断态、并发槽位与流状态机

- Added: `InterruptKind` 五态（`offline` / `network` / `expired` / `aborted` / `stopped`）与 `InterruptInfo{kind,text,resume?}`，仅 `offline` / `network` 携带 `resume{streamId,lastSeq}`；新增 `web/src/hooks/useOnlineStatus.ts`（`useSyncExternalStore` 订阅 `online`/`offline`）；新增 `web/src/utils/streamState.ts`（`idle` / `connecting` / `receiving` / `reconnecting` / `done` / `interrupted` 六态表驱动状态机，非法转换返回 `null`）。
- Added: `App.tsx` 抽出 `runStream` 作为发送 / 续传 / 重新生成的唯一流执行入口，状态按会话存 `Record<conversationId, StreamSlot>` + `slotsRef` + 按会话的 `abortSourcesRef`，`MAX_CONCURRENT_STREAMS=3` 统计活跃流数；三个入口共用同一组守卫（同会话已有流直接返回；名额已满 `message.warning` 后返回，不吞输入、不杀其他会话）。新增 `handleStop`（先 `POST /api/chat/stop` 再本地 abort）、`handleInterruptClick`（`offline`/`network` 按原 `streamId` + `lastSeq` 续传，`expired` 复用 `handleRegenerate` 用新 `streamId` 重新生成替换内容）。`MessageList` 新增可点击中断提示块、`streamingMessageId` 与「重新生成」按钮，`InputArea` 加载态渲染停止按钮。
- Changed: `useConversation` 的 `updateMessages` / `updateAssistantMessage` 首参加入 `conversationId`，切走会话后后台流不再写错会话；落盘/加载统一经 `sanitizeForStorage`——`interrupt` 只保留 `stopped` / `aborted`，`offline` / `network` / `expired` 与 `statusMessage` 剔除，`toolCalls` 的 `running` 降级为 `unknown`。错误帧保留已生成内容并写入 `interrupt(kind="aborted")`，无内容时才显示「抱歉，服务端出错」；`aborted` 文案优先取服务端原因帧，帧已丢失时用探测返回的 `stopReason` 兜底；`expired` 仅在续传收到 `410` 时写入，前端不按时间自行判定。断网即时 `message.warning` 并只 abort 本地读流（不调 stop，否则 60s 宽限与续传一并丢失）；`buildRequestMessages` 只取待回答问题自身的 `quote`。
- Changed: 工具栏在该条流式接收中整条不渲染，结束后出现；`CopyActions` 升级为 `MessageActions`，「重新生成」只给最后一条 assistant 消息，并先清空该条旧工具卡片；重连状态行在内容区之外独立渲染，气泡已有内容时也不会被吞掉。
- Removed: 把中断文案拼进 `content` 的写法。
- Reused: 复用 `stream-registry` 宽限/重放与 410 契约、`chatStream` 退避链路、`updateAssistantMessage` 局部更新、antd `message`；未改服务端帧格式，未新增依赖。
- Why the change is unavoidable: 中断信息必须随消息记下「能否恢复、恢复到哪一帧」，否则无法命中服务端 run；会话级槽位是并发名额与消息写入正确性的唯一事实源，切走会话后后台流仍要写回原会话；「重新生成」需要独立于中断入口的常驻位置，否则正常完成的消息无任何重跑方式。
- Smaller-diff alternative considered: ① 保留单例 `isLoading`，用 `Map` 旁路记录其他会话状态——两份事实源，按钮态与写入逻辑仍不同步。② 只在中断消息上显示重新生成——`stopped` / `aborted` 这类终态消息将完全没有重跑入口。

涉及文件：

- web/src/hooks/useOnlineStatus.ts
- web/src/hooks/useOnlineStatus.test.ts
- web/src/types/conversation.ts
- web/src/utils/streamState.ts
- web/src/utils/streamState.test.ts
- web/src/hooks/useConversation.ts
- web/src/hooks/useConversation.test.ts
- web/src/components/MessageList/index.tsx
- web/src/components/MessageList/index.module.less
- web/src/components/MessageList/index.test.tsx
- web/src/components/InputArea/index.tsx
- web/src/components/InputArea/index.module.less
- web/src/components/InputArea/index.test.tsx
- web/src/App.tsx
- web/src/App.test.tsx
- web/src/index.css
- docs/harness/architecture.md
- docs/harness/frontend-rules.md

### 2026-12-08 | core | 提交门禁：拦截 API key 进仓库

- Added: `.husky/pre-commit` 首段扫描 `git diff --cached -U0` 的新增行，命中 `sk-*` / `ghp_*` 直接 `exit 1`；位置固定在 `lint.skipLintStaged` 早退之前，因此 `npm run commit` 路径同样会被扫描。
- Added: `scripts/git-gates.test.mjs` 两个用例（拦截含 key 的暂存 diff / 无 key 时正常放行），`runHook` 增加 `GATE_TEST_DIFF` 桩。
- Changed: `README.md` 与 `.agents/skills/git-commit/SKILL.md` 的 pre-commit 说明统一为「API key 扫描 + `check:frontend-tdd` + lint-staged」，并写明 `commit`/`cm` 入口只跳过后两项。
- Why the change is unavoidable: key 一旦进入 public 仓库历史，删文件也不会回收，只能靠轮换；本地门禁是唯一能在提交瞬间阻断的环节（历史上有 `.env` 被提交进 public 仓库并被自动化扫描器取用的先例）。
- Smaller-diff alternative considered: 只依赖 GitHub Push protection —— 需要仓库开启且只对 public 仓库免费，本机其他仓库无覆盖；本地正则五行即可补齐。

涉及文件：

- .husky/pre-commit
- scripts/git-gates.test.mjs
- README.md
- .agents/skills/git-commit/SKILL.md
