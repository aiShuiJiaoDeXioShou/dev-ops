# 项目协作与开发规范

本文件适用于整个项目，供开发者和编码助手执行。新增及修改代码必须遵守；已有不符合项在相关代码变更时修正，避免为统一风格进行无关重构。“必须”“禁止”为硬性要求，“优先”“建议”为默认选择，偏离时需说明具体理由。

## DevOps 事项追踪

本仓库的功能开发、技术改进、Bug 修复及其计划，必须在 DevOps 平台的 `devops` 项目中通过统一事项（`feature` / `bug` / `chore`）追踪。开发者和编码助手都要执行下列步骤，仅咨询或只读排查可以直接进行。

1. **制定计划前查找事项。** 核对 `devops` 项目关联的仓库与当前 Git 远端一致。按用户给出的编号（如 `#12`）、链接或任务标题查询，读取已有事项并确认范围。查无对应事项时，按性质登记为 `feature`、`bug` 或 `chore`；存在关联关系的事项在平台互相链接。
2. **把计划写回事项。** 在事项正文中记录范围、验收标准或 Bug 现象/预期/复现条件，需要时用扁平待办清单（`checklist`）拆解可独立验收的步骤。范围、负责人或阻塞情况变化时，更新对应事项或追加记录。
3. **开始实施时绑定并流转。** 修改仓库文件前，确认事项已登记并进入 `in_progress`（可直接 `work start <编号>` 或 `work start --new` 一步创建并开始）。用户只要求制定计划时，创建或更新为 `todo` 即可，等实际开工再流转。
4. **交付时关联代码并提交验证证据。** 使用 `devops work submit` 自动采集真实 Git 提交与变更统计、上传界面截图或报告等验证附件（`stage: verification`）、关联已推送提交与 PR（PR 描述里写事项编号或链接），并将事项流转为 `in_review`。仅有本地提交时仍须记录真实 SHA，推送后补关联。在交付说明中列出事项编号、当前状态、实际验证结果和未验证项；最终验收由验收人执行 `approved` / `rejected`。
5. **平台不可用时记录恢复工作。** 常规变更须完成事项登记后开工。恢复 DevOps 平台所需的变更可以先在当前交付记录中写明故障、改动和验证结果，平台恢复后补登记并关联代码。

编码助手按 [devops-workflow 技能](.agents/skills/devops-workflow/SKILL.md) 用 `devops work` 与 `devops item` 完成上述步骤：`work start` 认领或一步创建并流转，`work attach` 上传背景或验证产物，`work log` 记录决策，`work link` 关联代码，`work submit` 提交结构化验证证据并进入待验收。Codex（`.codex/hooks.json`）与 Claude Code（`.claude/settings.json`）共用 `tooling/agent-hooks/devops-hook.mjs`：未绑定事项时拒绝修改仓库文件，`git push` 后自动关联提交，结束前检查是否有未关联或未回写的提交。命令参数见 [CLI 使用说明](apps/cli/README.md)。也可在平台 Web 界面完成同样的步骤。

## 项目结构

- `apps/web/`：React、TypeScript、Vite 前端；`src/app/` 组装应用，`pages/` 组合页面，`features/` 按业务组织，`shared/` 提供公共基础。
- `apps/cli/`：Node.js、TypeScript 命令行工具；入口位于 `src/index.ts`，命令位于 `src/commands/`，测试位于 `test/`。
- `apps/server/`：Node.js、Fastify、TypeScript 后端；`src/entrypoints/` 是进程入口，`bootstrap/` 负责依赖组装。
- `apps/pipeline-agent/`：自托管流水线执行节点，主动外连平台领取租约，在 Docker 容器内执行平台固定的运行计划并回传状态、日志与产物。
- `apps/server/src/modules/`：业务模块；当前包含 identity、projects、work-items、code、collaboration、delivery、pipeline、configuration、integrations、knowledge、health。
- `apps/server/src/platform/`：进程配置、HTTP 公共能力、数据库连接与迁移执行器，不依赖业务模块。
- `apps/server/src/bootstrap/database-schema.ts`：聚合模块表定义，供 Drizzle 生成迁移；`apps/server/drizzle/` 保存版本化 SQL 与元数据。
- `packages/api-client/`：Web 和 CLI 共用的类型化客户端，接口类型和 CLI 输入校验器从后端 OpenAPI 生成。
- `packages/pipeline-protocol/`：Server 与 Agent 共用的流水线协议 TypeBox 类型与校验器，不依赖应用源码。
- `tooling/`：共享 TypeScript 配置、接口生成脚本及依赖边界检查；`tests/e2e/` 验证跨应用联通。
- `deploy/compose.yaml`、`deploy/postgres/`：本地 PostgreSQL 环境与首次初始化脚本。
- `docs/prd/`：产品需求；`docs/architecture/`：架构与数据库说明。

应用分别维护 package.json，仓库统一使用 pnpm 工作区和根锁文件。新增依赖在所属工作区声明，并更新根锁文件。应用使用 TypeScript 7；工程工具因编译器 API 兼容性使用根目录的 TypeScript 5，不能让工具依赖改变应用编译器。

`apps/server` 使用 Node ESM：`apps/server/package.json` 声明 `"type": "module"`，TypeScript 配置为 `module` 与 `moduleResolution: NodeNext`。相对导入统一写 `.ts` 扩展名（与源文件一致）；共享 Node tsconfig 开启 `rewriteRelativeImportExtensions`，`tsc` 输出到 `dist/` 时自动改写为 `.js`，本地开发由 `tsx` 直接解析 `.ts` 源文件。这是 NodeNext ESM 的标准做法，不是模块化配置问题。

运行方式见 [README.md](README.md)，后端扩展约定见 [apps/server/README.md](apps/server/README.md)，CLI 用法见 [apps/cli/README.md](apps/cli/README.md)。后端使用 PostgreSQL 18、Drizzle ORM 和 `pg` 连接池，数据库操作见[数据库说明](docs/architecture/database.md)。目标模块归属见[架构方案](docs/architecture/system-design.md)；基础工程接入不代表业务功能已经实现。

## 模块依赖

1. Web 按 app → pages → features → shared 单向依赖，允许上层直接引用下层的具体文件。跨 feature 直接引用所属功能中定义组件、查询或类型的文件。禁止反向引用上层代码及循环依赖。
2. 后端按业务模块组织代码，模块用于组织代码而不是强制封装：跨模块可以直接导入对方 service、read、repository、表定义，也可以跨模块 SQL join。同一张表的写入逻辑优先集中在数据所属模块，避免散落；该约定靠代码评审维持，不做静态依赖限制。bootstrap 可访问路由与构造入口完成组装，platform 不反向依赖业务模块。
3. Web、CLI 只通过 API 操作 Server；共享包不导入应用源码，Server 不依赖生成的 api-client。
4. 生成的接口类型与校验器不手工修改、不提交。修改 TypeBox 契约后运行根目录 `pnpm api:generate`，完整检查使用 `pnpm check`。
5. 新增导入须通过 `pnpm check:boundaries`；根级检查同时验证越界导入和循环依赖确实会失败。

## 项目必须遵循的规范

1. 所有代码注释、文档注释和数据库注释必须使用中文；标识符、协议名及工具指令保留原文。注释解释设计原因、业务约束和边界条件，避免逐句翻译代码。
2. 公开函数必须提供中文 JSDoc，包含用途、参数含义、返回值及适用的异常、副作用和边界条件。公开函数包括导出函数、公共方法和对外提供的回调接口；修改实现时同步更新文档。
3. Git 提交遵循 `<行为>(模块): <更改内容>`，说明使用中文。例如 `feat(project): 增加项目成员权限校验`。行为使用 `feat`、`fix`、`refactor`、`docs`、`test`、`perf`、`build`、`ci` 或 `chore`，模块名应指向实际改动范围。
4. 变更只包含当前任务所需内容。保留他人未完成的修改，不擅自回退文件，不顺手重排无关代码，不提交密钥、真实凭据或生成产物。
5. 使用 `.nvmrc` 和各项目 `package.json` 约定的工具版本。依赖变更同步更新对应锁文件，不混用包管理器；新增依赖前先评估现有依赖和标准库。

## 代码简洁守则

1. 遵循 KISS（保持简单）和 YAGNI（只实现当前需求）。优先使用直接、可读的实现，禁止为假设中的需求预建抽象层、配置项或扩展机制。
2. 函数和模块围绕单一职责组织。出现多个独立业务步骤或难以命名的职责时拆分；不要为了凑行数拆成大量只转发调用的函数。
3. 遵循 DRY（避免重复知识）。同一业务规则和配置只保留一个权威定义；确认语义和变化原因一致后再提取公共逻辑，避免仅因代码相似而强行复用。
4. 使用能表达业务含义的英文命名，避免拼音、含糊缩写及 `data1`、`temp2` 等名称。变量和函数使用 `camelCase`，类型与 React 组件使用 `PascalCase`，布尔名称表达明确判断。
5. 优先采用卫语句和提前返回，减少嵌套。复杂条件提取为有业务名称的变量或函数；避免多层三元表达式和难以追踪的链式操作。
6. 业务状态、错误码和带含义的数值应有明确命名与统一定义；不为显而易见的局部值建立无意义常量。
7. 保持类型准确。外部未知数据使用 `unknown` 并校验后收窄；禁止以 `any`、非空断言、强制类型转换或关闭检查掩盖问题。必要的互操作例外需限定范围并说明原因。
8. 保持副作用可见，通过参数传入可替换依赖，避免隐藏的全局可变状态。删除与本次变更相关的死代码、未使用导出和注释掉的旧实现。
9. 错误必须被明确处理或向上传递。禁止空 `catch`、吞掉异常、以成功结果掩盖失败；只在能恢复、转换错误或补充上下文时捕获。
10. React 组件聚焦展示与交互。可由现有 props 或 state 计算的数据直接派生，避免重复保存状态；共享逻辑确有复用需求时再提取组件或 Hook。

## 可读性与可维护性

1. 文件与函数按业务职责和变更边界组织。同一业务流程、相关查询或测试夹具可以集中维护，通过清晰的命名、顺序和分区保持可读。行数和嵌套深度用于提示可读性审查。职责需要独立演进，或局部逻辑难以理解、复用或验证时，再按用例提取有业务名称的函数或模块。纯 row→view 映射放 `*.view.ts`，service 只负责权限、事务和编排。
2. 同一校验、分页、用户展示或格式化逻辑出现第 3 次时提取到共享模块（例如 `platform/http/pagination.ts`、`identity.display.ts`），禁止复制粘贴；只有第二个调用者出现前不预建抽象。
3. 数据库 `text` 转业务枚举用 `isXxx`/`toXxx` 类型守卫在映射边界收窄，用户输入用 `validateXxx`；禁止用 `as` 断言把 `text` 直接当成业务类型。
4. 命名表达层次：`row`/`record` 表示持久化数据，`view`/`item`/`detail` 表示响应，`input` 表示请求；布尔值使用 `is`、`has`、`can`、`should` 前缀。
5. 注释解释为什么和约束，不复述代码；公开函数 JSDoc 写用途、参数、返回和异常，显而易见的内部函数不强制。
6. 错误分层：用户输入或业务规则用 `ApiError` 和业务错误码；数据库读出的值不合法属于数据异常，用普通 `Error` 说明“数据库…不合法”，不要伪装成用户输入错误。

## 页面设计与交互（强制）

新增或修改 Web 页面、组件、样式或交互前，必须先读 [DSH UI 技能](.agents/skills/dsh-client-ui-ux/SKILL.md)、[设计规范总入口](docs/design/DESIGN.md)、[设计 Token](docs/design/tokens.md)、[组件选择](docs/design/components.md)和对应[页面模式](docs/design/patterns.md)。交互遵循[交互规范](docs/design/interactions.md)，按改动阅读[页面设计与交互规范](docs/ui-guidelines.md)中的相关章节。使用 [DSH 视觉基准](docs/ui-guidelines.md#dsh-reference)中的对应实图和源码对照布局、密度、排版、控件和明暗主题，取值与业务行为遵循本仓库规范。

- 改页面布局、信息层级或窄屏表现时，读[页面布局与响应式](docs/ui-guidelines.md#layout)。
- 改样式、主题或组件时，读[主题与组件](docs/ui-guidelines.md#components)。
- 改控件行为、键盘、菜单或弹窗时，读[控件、键盘与浮层](docs/ui-guidelines.md#controls)。
- 改请求、表单或操作状态时，读[加载、空内容与操作反馈](docs/ui-guidelines.md#feedback)。
- 改对话、输入框或流式回复时，读[对话与流式输出](docs/ui-guidelines.md#conversation)。

### 实现

1. 可交互控件优先复用 `apps/web/src/shared/ui/controls/`。布局结构使用 `prototype` 层基础类。新增代码禁止裸写 `<button>`、`<input>`、`<select>`、`<textarea>`、`<table>`，禁止新增 `@/prototype/*` 依赖。
2. 颜色、圆角、状态色必须来自 `design/tokens.json` 和 `apps/web/src/shared/styles/index.css`。禁止裸色值和任意 Tailwind 值（`w-[...]`、`text-[...]` 等）。样式分层顺序固定为 `theme, base, prototype, components, utilities`。`apps/web/src/main.tsx` 必须先导入 `@/prototype/styles/layered.css`，再导入 `shared/styles/index.css`。
3. 数据界面必须覆盖 loading、empty、no-match、error、read-only、提交中与重试状态。交互必须支持键盘、焦点可见、Esc 关闭和关闭后焦点归还。

### UI 验收

每次 UI 改动都要运行 `pnpm ui:check`，并按[格式化、静态检查与提交](#格式化静态检查与提交)完成适用的静态检查。`tooling/design/ui-baseline.json` 记录存量债务，只能减少。禁止用 `pnpm ui:baseline` 放行新增违规。验收用到生成客户端时，如果本地生成物缺失或接口契约有改动，先运行 `pnpm prepare:clients`。

- **局部改动**。只改页面文案、局部间距等展示细节时，在受影响页面及适用视口核对视觉效果。可能影响换行、截断或布局时补看窄屏，需要留存视觉差异或交付证据时截图。完成静态检查和页面核对即可。其他页面内的改动按影响补验相关交互、状态和测试。
- **共享组件或核心交互改动**。改共享组件、全局样式、设计 Token、共用断点，或表单提交、导航、浮层焦点等核心交互时，先从相关入口验证受影响的行为和状态，在 1440×1000 与 390×844 下截图对照参考设计。入口验证通过后，运行 `pnpm --dir apps/web check`、`pnpm --dir apps/web build` 和 `pnpm test:visual` 完成 Web 回归。按[视觉回归说明](apps/web/visual/README.md)更新有意改变的快照。

交付说明列出实际检查结果和未验证的视觉与交互项。有截图时附路径。

## 后端遵循规范

1. 按业务模块组织代码。路由负责 HTTP 输入输出，schema 定义接口契约，service 承载业务规则，repository 负责持久化；后两层按实际需求添加，不生成空壳分层。
2. 业务函数通过参数接收依赖，避免直接依赖 Fastify 的 request/reply。跨模块写入优先通过对方提供的用例函数，避免绕过模块约定直接修改其他模块内部状态。
3. 请求和响应使用 TypeBox schema，类型尽量从 schema 推导，避免重复维护相同结构。外部输入必须在入口校验，数据库查询结果不能未经筛选直接作为接口响应。
4. 对外业务 HTTP 接口只使用 GET 与 POST：GET 用于读取且不得产生副作用；POST 用于创建、修改、删除、状态流转、关联调整和批量动作。禁止为业务路由定义 PUT、PATCH、DELETE 等非 GET/POST 方法，不得使用 `X-HTTP-Method-Override` 等方法覆盖；写操作通过明确动作子路径表达，例如 `/requirements/:id/submit-test`、`/resources/:id/remove`。
5. 平台自研接口（包括 `/api/v1/health`、`/api/v1/ready`）统一返回 HTTP 200 与统一响应信封：成功为 `{ success: true, code: "OK", message, requestId, data? }`，业务失败为 `{ success: false, code: <业务错误码>, message, requestId, data? }`。不使用 201、202、204 等其他成功码；禁止用 4xx/5xx 表达可预期的业务失败。第三方认证协议端点（Better Auth）按其协议原样返回；流水线产物下载（`GET /api/v1/pipeline-artifacts/:artifactId/download`）与附件下载作为登记的文件传输显式例外，成功返回二进制流并带 `X-Content-SHA256`，失败仍返回 HTTP 200 + 统一信封；Bot 实时事件流（`GET /api/v1/teams/:teamId/bot-stream`）作为登记的 SSE 显式例外，鉴权通过后返回 `text/event-stream`，鉴权失败仍返回 HTTP 200 + 统一信封。以上例外在接口文档与 OpenAPI 中列明。
6. 业务错误码在后端集中定义并登记到 OpenAPI 与接口说明，使用稳定的大写下划线命名，同一语义全项目复用同一码。Web 和 CLI 按响应信封的 `success` 与 `code` 判断成败，不得只依赖 HTTP 状态码。新增或修改接口同步维护 `/api/v1` 路由前缀下的 OpenAPI 契约与接口文档。
7. 配置集中加载和校验，新增环境变量同步更新 `.env.example` 与说明。禁止在业务代码中散落读取环境变量或硬编码部署地址、凭据。
8. 日志记录排障所需的业务标识和请求上下文，敏感字段脱敏；不得向客户端暴露内部堆栈、SQL 或凭据。不要在多个调用层重复记录同一异常。
9. 涉及用户或项目资源的接口必须在服务端校验身份、资源归属和操作权限；前端隐藏按钮不能代替鉴权。
10. 外部调用设置超时。重试需有上限，并确认操作幂等；并行和批处理需限制规模，避免一次请求耗尽连接或内存。

## CLI 遵循规范

1. CLI 通过后端 API 操作平台资源，不直连 PostgreSQL，不绕过后端鉴权和业务校验。新增命令按业务放入 `apps/cli/src/commands/`，参数解析和退出码由 CLI 入口统一处理。
2. 命令解析与校验使用 `commander`、`zod` 等第三方库，交互使用 `@inquirer/prompts`；HTTP、文件与加密优先使用 Node.js 内置能力。新增依赖在 `apps/cli/package.json` 声明并说明用途，不预建插件系统。
3. 帮助和版本命令无需服务在线。命令错误输出到 stderr，结果输出到 stdout；提供 JSON 输出的命令必须保证 stdout 只包含可解析结果。
4. 退出码统一为 0（成功）、1（请求或运行失败）、2（参数错误）。业务函数返回结果或抛出错误，不直接调用 `process.exit()`。
5. 网络命令必须校验地址、限制超时并校验响应。配置优先级为命令参数、环境变量、本地配置、默认值；API Token 只从环境变量或标准输入读取，禁止命令行参数；不得在错误输出中泄露凭据或原始敏感响应。
6. 新增命令同步维护帮助、README 和行为测试，覆盖非法参数、失败退出码及网络异常。入口与命令实现分离，测试不依赖公网或生产服务。

## PostgreSQL 数据库规范

数据库使用 PostgreSQL。本节依据 PostgreSQL 官方文档制定项目约定；项目采用 PostgreSQL 18，文中引用固定为该主版本文档；升级时需核对所用特性和迁移兼容性。命名方式、审计字段及禁用外键属于项目要求，不代表 PostgreSQL 官方限制。数据库建模、访问和迁移均须遵守以下要求。

### 表结构与字段

1. 数据库设计禁止使用外键约束，包括 ORM 自动生成的外键，因此也不使用数据库级联。关联字段可以存在，其有效性、删除顺序和并发一致性必须由业务逻辑负责；删除子记录时在同一事务中显式处理。
2. 库、表、字段使用小写 `snake_case`，名称以字母开头，避开保留字。表名使用单数实体名，必要时加业务前缀，例如 `project_member`。
3. 业务表必须有主键 `id`、创建时间 `created_at` 和更新时间 `updated_at`。审计时间使用 `timestamptz`，创建和更新路径必须维护其值；默认值不会自动维护后续的 `updated_at`。
4. 主键应稳定且不承载可变业务含义，关联字段与被引用字段类型保持一致。ID 生成策略在首次建模时统一；数据库生成整数 ID 时优先使用 `bigint GENERATED ALWAYS AS IDENTITY` 并显式声明主键。需要分布式生成时评估原生 `uuid`。`bigint` ID 通过 API 统一以字符串传输。参见 [Identity 列](https://www.postgresql.org/docs/18/ddl-identity-columns.html)。
5. 字段类型、长度和精度按业务范围选择。金额等精确数值使用 `decimal`/`numeric` 并定义精度与小数位，不使用浮点类型；应用层也不得通过普通浮点运算破坏精度。
6. 必填字段使用 `NOT NULL`，默认值必须具有业务含义。允许空值时明确其含义，不使用空字符串、零或特殊日期掩盖“未知”或“不适用”。
7. 表和字段必须有中文说明，状态字段注明取值含义，数值字段注明单位。调整语义时同步修改 schema、迁移和注释。
8. 不使用逗号分隔字符串存储关联 ID 列表。需要检索、约束或关联的数据应显式建模；结构灵活的数据优先使用 `jsonb` 并定义校验规则，不能借此规避关联建模。参见 [JSON 类型](https://www.postgresql.org/docs/18/datatype-json.html)。
9. 逻辑删除按业务需要引入，同时明确默认查询过滤、恢复、清理和唯一性规则。冗余字段必须说明权威来源与同步方式。

### 索引与查询

1. 业务唯一性必须由唯一约束或唯一索引保证，不能仅依赖“先查后写”。多租户或项目内唯一的字段应将所属范围纳入唯一键。可空唯一字段必须明确空值语义；默认允许多个 NULL，需要将 NULL 视为相同时评估 `NULLS NOT DISTINCT`。参见[约束](https://www.postgresql.org/docs/18/ddl-constraints.html)。
2. 可自定义名称的主键约束、唯一索引和普通索引分别使用 `pk_`、`uk_`、`idx_` 前缀，并包含表名和关键字段以避免命名冲突。
3. 索引服务于实际的过滤、关联和排序需求。联合索引结合等值条件、范围条件、排序及区分度设计，并用 `EXPLAIN` 验证；主键及唯一约束已生成对应索引，不再重复建立。`EXPLAIN (ANALYZE, BUFFERS)` 会实际执行语句，只在可控环境使用。参见[执行计划](https://www.postgresql.org/docs/18/using-explain.html)。
4. 业务查询显式列出所需字段，禁止使用 `SELECT *`。避免循环逐条查库导致 N+1 查询，批量操作需限制单批大小。
5. 列表查询必须限定返回量并使用稳定排序，必要时追加唯一键作为排序条件；大偏移量分页优先评估游标分页。
6. 关联查询检查字段类型、连接条件和索引。复杂关联、模糊搜索或大表查询必须结合目标数据库执行计划评估，不套用统一的表数量或行数阈值。
7. 原生 SQL 值使用 `$1`、`$2` 等占位符绑定，ORM 使用其参数绑定机制，禁止拼接用户输入；动态表名、列名和排序方向通过白名单映射。ORM 查询与原生 SQL 遵循相同要求。
8. 行数统计使用 `COUNT(*)`，空值判断使用 `IS NULL` / `IS NOT NULL`。聚合结果可能为空，按业务语义处理，不能一律将空值视为零。

### 事务、数据变更与迁移

1. 同一业务操作中必须共同成功或失败的写入放在同一事务中。事务保持短小，不包含外部网络请求、用户交互或长时间计算。
2. 禁用外键后，新增关联和删除被引用记录必须采用一致的并发控制方案，例如事务内锁定同一父记录并校验状态；仅做事务外存在性检查不足以保证完整性。
3. 并发更新使用条件更新、乐观锁或必要的行锁，并检查受影响行数。可重试写入明确幂等键或去重规则，不能只依赖进程内判断。
4. 禁止使用存储过程承载业务逻辑。跨系统操作需明确失败补偿或可靠投递方案，不把数据库事务视为外部调用的原子性保证。
5. 业务代码中的 `UPDATE`、`DELETE` 必须带有明确限定范围的条件。数据订正先查询并核对目标与数量，再分批执行，执行后核对受影响行数。
6. 表、字段和索引变更必须通过版本化迁移管理。已在共享环境执行的迁移不得改写，修正使用新迁移；不得通过手工修改线上结构绕过迁移记录。
7. 破坏性结构变更先评估数据保留、锁表影响、部署兼容性及恢复方式；大表回填分批执行，避免长事务。迁移必须验证空库初始化和已有数据升级路径。

### PostgreSQL 类型与运行约定

1. 布尔字段使用 `boolean`，非负数等值域约束使用 `CHECK`；必填值另加 `NOT NULL`，不能依赖 `CHECK` 排除空值。字符串无长度上限需求时使用 `text`，有业务长度上限时使用 `varchar(n)` 或约束，不依赖类型名称推断性能。参见[数据类型](https://www.postgresql.org/docs/18/datatype.html)与[约束](https://www.postgresql.org/docs/18/ddl-constraints.html)。
2. 时间点使用 `timestamptz`，连接时区统一为 UTC，接口输出带时区的 ISO 8601 时间；纯日期使用 `date`。`timestamptz` 不保存原始时区名称，需要按用户时区重复调度时另存时区标识。参见[日期时间类型](https://www.postgresql.org/docs/18/datatype-datetime.html)。
3. 默认评估 B-tree 索引；针对 `jsonb` 包含查询等需求再评估 GIN，不为每个 JSON 字段默认建立索引。逻辑删除后仍需保证活跃记录唯一时，使用与过滤条件一致的部分唯一索引，并验证恢复冲突。参见[部分索引](https://www.postgresql.org/docs/18/indexes-partial.html)和[创建索引](https://www.postgresql.org/docs/18/sql-createindex.html)。
4. 在线创建大表索引时评估 `CREATE INDEX CONCURRENTLY`。该操作不能放在事务块中，迁移需显式处理事务边界、失败后的无效索引及重试策略。参见[并发创建索引](https://www.postgresql.org/docs/18/sql-createindex.html#SQL-CREATEINDEX-CONCURRENTLY)。
5. 使用连接池，设置连接、语句与锁等待超时。异常路径必须回滚并释放连接，避免空闲事务长期持锁；应用账号仅授予业务所需权限，结构迁移使用独立授权。

## 格式化、静态检查与提交

1. 统一使用根目录 Prettier 配置：无分号、单引号、2 空格、行宽 120、尾随逗号；提交前运行 `pnpm format`。CI/交付检查运行 `pnpm format:check`，不得以编辑器自动格式化结果代替。导入块与后续代码之间保留一个空行，由 ESLint 的 `import-x/newline-after-import` 检查；Prettier 不负责语句之间的空行。
2. 统一使用根目录 ESLint flat config；`pnpm lint` 必须通过，禁止用 `eslint-disable` 绕过规则，确需例外时在紧邻位置说明原因并缩小范围。各应用原有的 oxlint 脚本保留为快速检查，不作为唯一质量门禁。
3. 新增或修改 TypeScript 必须通过类型检查，禁止 `any`、非空断言和强制类型转换掩盖问题。Web 单独检查类型使用 `pnpm --dir apps/web typecheck`，Web 完整回归已包含类型检查。Web 界面改动按 [UI 验收](#ui-验收)选择构建和测试范围，其他代码改动运行对应应用的 check/build。涉及数据库时运行 `pnpm --dir apps/server test:db`。
4. 每实现一个可独立验收的功能，必须提交对应 Git 文件，提交前确认：
   - 功能代码、接口契约、测试和相关配置一并纳入，不把无关 UI 或他人未完成改动混入；
   - 通过 `pnpm lint`、`pnpm format:check` 及相关测试；
   - 不提交 `.env`、密钥、真实凭据、生成产物和本地验收文件；
   - 提交消息使用 `feat(module): 中文说明` 等约定格式，一个提交只表达一个功能或一个明确修复。
5. 并发协作时先确认工作区文件归属；不得提交或回退其他线程尚未完成的 UI、样式和原型改动。跨端功能按“后端/共享客户端/前端”拆分提交，便于独立回滚。
6. PR 评审者合并前必须核对关联的 DevOps 事项及其验证记录，具体要求见 [DevOps 事项追踪](#devops-事项追踪)。

## 验证与交付

1. 完整工程检查在仓库根目录运行 `pnpm check`，包含契约生成、全部构建、依赖边界、应用测试和联通测试。Web 界面改动按 [UI 验收](#ui-验收)执行。其他代码改动做局部检查前先运行 `pnpm prepare:clients`，命令以各项目 `package.json` 为准。Web 非界面代码变更运行 `pnpm --dir apps/web lint` 和 `pnpm --dir apps/web build`。后端代码变更运行 `pnpm --dir apps/server check` 和 `pnpm --dir apps/server build`。CLI 代码变更运行 `pnpm --dir apps/cli check` 和 `pnpm --dir apps/cli build`。
2. 业务逻辑变更与缺陷修复补充有意义的测试，优先覆盖边界、失败路径、权限和并发条件。测试验证外部行为，避免只重复实现；纯文档修改检查内容、链接和命令是否准确即可。
3. 涉及数据库配置、迁移或持久化的变更运行 `pnpm --dir apps/server test:db`，验证迁移、权限、约束、事务和连接生命周期。业务关联建立后补充无外键一致性测试，不能仅以 mock 测试替代数据库验证。
4. 交付前检查改动范围与敏感信息，同步受影响的接口和文档；接口变更同时核对 HTTP 方法、统一响应信封与业务错误码登记。说明实际完成内容、执行过的验证及未验证项，不将未运行的检查描述为通过。
