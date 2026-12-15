# 前端编码红线

> 写前端代码时必读。

## 格式

|规则|说明|
|-|-|
|缩进|2 空格，禁止 Tab|
|引号|双引号|
|分号|有分号风格|
|变量声明|禁止 `var`，用 `const`/`let`|
|import 顺序|React → 第三方库 → 组件 → 样式，组间空一行|

## 组件

|规则|说明|
|-|-|
|叶子组件必须 `React.memo`|渲染路径末端、props 为原始值或稳定引用；避免无效重渲染|
|传给子组件的 callback 必须 `useCallback`|配合 memo 生效|
|禁止 JSX 中传内联对象/函数|导致 memo 失效|
|组件使用命名导出|`export { ComponentName }`，禁止匿名默认导出|
|props 必须解构|禁止 `props.xxx` 写法|
|组件目录|每个组件使用 `components/<Component>/index.tsx` 与 `index.module.less`；存在组件测试时使用同目录 `index.test.tsx`|

## 状态管理

|规则|说明|
|-|-|
|会话与消息状态集中持有|会话、消息与流状态必须在唯一的持有者里维护（状态归属表见 `.agents/context/frontend-context.md` 的「状态归属」）；组件内只允许纯 UI 态（展开、悬停、选区）。禁止在组件里复制一份消息或流状态——组件卸载会连数据一起丢|
|涉及前值用函数式更新|`setX(prev => ...)`|
|异步回调用 `useRef` 保持最新值|避免闭包陷阱|

## TypeScript

|规则|说明|
|-|-|
|禁止 `any`|包括显式和隐式|
|禁止 `non-null` 断言（`!`）|除非确实必要|
|组件 props 接口以 `Props` 结尾|`MessageListProps`|

## CSS

|规则|说明|
|-|-|
|使用 CSS 变量（Design Tokens）|定义在 `:root`|
|BEM 命名，类名 kebab-case|`.block__element--modifier`|
|禁止 CSS-in-JS|styled-components/Emotion|
|禁止直接写颜色值|必须用 CSS 变量，否则改主题困难|
|禁止在 `.module.less` 写全局选择器|破坏局部作用域|

## 列表渲染

|规则|说明|
|-|-|
|必须提供稳定唯一的 `key`|禁止数组索引|

## 流式数据与并发

|规则|说明|
|-|-|
|写入消息必须显式传 `conversationId`|`updateMessages` / `updateAssistantMessage` 首参是会话 id；禁止回退到 `activeId`，否则切走会话后后台流会写进当前会话|
|流状态只能走状态机|非法转换必须忽略，不得在组件里散写 if/else 猜状态。状态集、判定函数与表驱动实现见 `.agents/context/frontend-context.md` 的「流式客户端」|
|生成入口的并发守卫只有一个事实源|新增发送/续传/重新生成入口必须过同一组守卫，顺序固定：同会话已有流 → 直接返回；名额已满 → 提示后返回；两者都必须在改动消息之前。名额数值与槽位结构见 `.agents/context/frontend-context.md` 的「流式客户端」，禁止在入口处另建计数|
|续传与重新生成占用同一名额|名额统计的是「活跃流数」而非「新会话数」：断网续传、过期重新生成与首轮生成共用同一名额池，超额一律走同一提示文案；不得为续传单独开口子|
|同一会话至多一条流（含续传）|同会话的续传与重新生成必须与首轮共用同一判定，且当前会话有活跃流时其所有中断提示按钮必须不可点；只有不同会话之间才能并行续传|
|拒绝并发时不得吞输入|被上限拒绝时保留输入框内容，不插入消息，不中止其他会话的流|

## 前端安全

|规则|说明|
|-|-|
|禁止 `dangerouslySetInnerHTML`|除非配合 DOMPurify|
|禁止在前端代码中出现 API key|前端会被打包发送到浏览器|
