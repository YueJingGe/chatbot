# ToolCard 各区块复制按钮（L1 简化）

> 启动 2026-12-14 | 路由依据：影响 3 个文件（组件 / 样式 / 测试）/ 约 45 行

## 背景

ToolCard 展开后展示「入参 / 结果 / 错误」三个区块，但内容只能手动选中复制；消息气泡已有复制入口，工具卡片缺少逐块复制能力。

## 设计

|决策点|选择|依据|
|-|-|-|
|入口位置|展开后「入参 / 结果 / 错误」每个区块的标签行右侧各一个图标按钮|用户选定；与代码块复制习惯一致|
|复制内容|入参：`JSON.stringify(args, null, 2)`（与展示一致）；结果：`call.result` 原文；错误：`call.error` 原文|复制所见即所得，不附加区块标签|
|无内容时|`args` 为 null/undefined（展示「入参无法解析」）时不渲染入参复制按钮；`result` / `error` 为空时对应区块本就不渲染，自然无按钮|避免复制空串或占位文本|
|复制实现|统一调用 `utils/copy.ts` 的 `copyToClipboard`|frontend-context 既有约束，禁止另写一套|
|反馈|成功 `message.success("复制成功")`，失败 `message.error("复制失败")`|与消息复制一致；异步操作必须同时覆盖 success / error 分支|
|无障碍|原生 `<button type="button">`，`aria-label` 为「复制入参」「复制结果」「复制错误」|键盘可达；图标按钮必须有可读名称|
|图标|组件内联 CopyIcon（与 MessageList 现有图标一致），不抽公共组件|单次使用不抽象，最小改动|

## 验收

- [x] 展开且入参 / 结果 / 错误均有值时，三个区块各显示一个复制按钮，分别复制对应文本
- [x] 入参复制内容为格式化 JSON 字符串，结果 / 错误复制原文
- [x] `args` 为 null 时不渲染入参复制按钮
- [x] 复制成功提示「复制成功」，失败提示「复制失败」
- [x] 复制按钮为原生 `button` 且带 `aria-label`，支持键盘操作
- [x] TDD：按 `.agents/skills/test-driven-development/SKILL.md` 执行 Red-Green-Refactor，同目录 `index.test.tsx` 覆盖以上用例，保留 Red 失败输出证据

## 涉及

- `web/src/components/ToolCard/index.tsx`：区块标签行结构 + 复制按钮 + copy handler
- `web/src/components/ToolCard/index.module.less`：标签行 flex 布局与复制按钮样式
- `web/src/components/ToolCard/index.test.tsx`：新增复制相关用例

## 不做

- 不在收起态头部增加整体复制按钮
- 不新增剪贴板工具函数，不改 `utils/copy.ts`
- 不改 ToolCard 折叠 / 展示逻辑与数据契约
