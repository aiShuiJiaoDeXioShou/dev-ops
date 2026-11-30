---
name: devops-workflow
description: 在本仓库做需求开发、技术改进或 Bug 修复时使用，包括只制定计划。覆盖从查找或创建统一 DevOps 事项、上传背景与验证截图、关联代码提交，到提交结构化验证证据并进入待验收的完整流程，统一通过 devops work / devops item 命令完成。也用于查询事项与流水线，以及按用户要求发布本仓库。
---

# DevOps 事项流程

本仓库的每次修改都挂在 DevOps `devops` 项目的一个统一事项（`#12`，类型为 `feature` / `bug` / `chore`）上（AGENTS.md「DevOps 事项追踪」）。`devops work` 把当前工作区绑定到事项，并把创建认领、附件上传、代码关联和结构化验证提交封装成单条命令。仓库为 Codex 和 Claude Code 配置了 hooks：未绑定事项时拒绝修改文件，结束前若还有未关联推送提交或未回写的新提交会要求补完。hooks 只是兜底，按下面三个阶段主动完成。

| 阶段 | 完成标准 |
| ---- | -------- |
| 1 认领 / 新建 | `devops work status` 显示已绑定事项（`#编号`），状态为 `in_progress` |
| 2 实施与留证 | 代码已提交，必要的设计稿或验证截图已上传，关键决策用 `work log` 记录 |
| 3 提交验收 | `devops work submit` 已采集真实提交与检查结果、上传验证截图并进入 `in_review`；交付说明列出编号、状态与验证结果 |

## 1 认领或新建

- 用户给了编号或链接：运行 `devops work start 12`（或 `devops work start '#12'`）。命令按 Git 远端自动匹配项目，若事项为 `todo` 会自动流转为 `in_progress`。
- 只给了描述：先用 `devops item list --project <项目ID> --search <关键词> --json` 查重。查不到时一步创建并进入进行中：
  - 功能/需求：`devops work start --new feat "<标题>" --body "<范围与验收点>"`
  - Bug：`devops work start --new bug "<标题>" --body "<现象、预期与复现步骤>"`
  - 杂项/重构：`devops work start --new chore "<标题>"`
  - 与已有事项存在关联时，运行 `devops item link <事项ID> --target <目标事项ID>`。
- 用户只要求制定计划、暂不改代码时：用 `devops item create --project <项目ID> --type feature --title ... --content-file -` 写入范围和待办清单（保持 `todo`），等实际开工再运行 `devops work start <编号>`。
- 只读排查和咨询不需要事项。确实无需事项的修改（平台故障恢复、用户明确说不登记）运行 `devops work start --skip "<原因>"`。

## 2 实施与留证

- 复杂跨端改动需要拆解步骤时，可通过 `devops item update <事项ID> --checklist-file <清单JSON>` 维护扁平待办清单（见 [规划说明](references/planning.md)）。
- 产生设计稿 HTML、界面截图、演示 GIF 或测试报告时及时上传（规则见 [产物上传](references/artifacts.md)）：
  - 背景/设计稿：`devops work attach ./design.html --stage context --kind design --note "改版设计稿"`
  - 验证截图：`devops work attach ./shots/1440.png ./shots/390.png --stage verification --kind screenshot --note "1440×1000 与 390×844"`
- 方案取舍、范围变化或遇到阻塞时，用 `devops work log "<说明>"` 记录。
- 推送后 hook 会自动运行 `devops work link` 关联提交；无 hooks 环境手动执行 `devops work link`。

## 3 提交验收与收尾

先完成 AGENTS.md 要求的静态检查、测试与界面验证，再用单条命令打包提交真实证据：

```sh
devops work submit \
  --summary "完成统一事项页与首屏截图画廊" \
  --check "pnpm check:passed" \
  --check "pnpm ui:check:passed" \
  --check "390px 移动端视觉核对:skipped:无本地浏览器" \
  --attach ./shots/desktop-1440.png ./shots/mobile-390.png \
  --pr 34
```

- `--check` 格式为 `<检查名>:<passed|failed|skipped>[:<说明>]`，必须如实填写实际运行结果，没运行的标为 `skipped` 并写清原因。
- `--attach` 会自动把文件按 `verification` 阶段上传并绑定到本轮验证记录，供评审人在详情页首屏画廊直接浏览。
- `work submit` 会自动采集当前分支真实提交与 `git diff --stat`、关联已推送的提交与 `--pr`，并将事项流转为 `in_review`（阶段性记录、暂不进入待验收时加 `--draft`）。
- 只有本地提交时，验证记录仍会记下真实 SHA；推送前先征得用户同意，推送后再执行 `devops work link`。
- 交付说明中列出事项编号（`#12`）、当前状态、实际验证结果和未验证项。
- 事项结束后运行 `devops work stop`；切换事项时直接 `devops work start` 新事项。
- 人工验收结论由测试或验收人在 Web/CLI 执行 `devops item review <ID> --decision approve|reject`，编码助手不代签验收通过。

## Hooks

Codex 读取 `.codex/hooks.json`，Claude Code 读取 `.claude/settings.json`，两者调用同一脚本 `tooling/agent-hooks/devops-hook.mjs`：

| 时机 | 行为 |
| ---- | ---- |
| 会话开始 | 注入绑定事项（`#编号`）、状态与待补缺项 |
| 修改仓库文件前 | 未绑定事项时拒绝，提示 `devops work start` |
| `git push` 后 | 自动运行 `devops work link` 关联已推送提交 |
| 结束前 | 有已推送未关联提交、有新提交未回写或事项仍为 `todo` 时阻断一次要求补完；仅有未提交工作区改动时仅温和提示 |

- 首次使用要在 Codex 或 Claude Code 的 `/hooks` 中信任项目 hooks；hooks 修改后需重新信任。
- hook 优先使用仓库内构建的 CLI（`pnpm --dir apps/cli build`），否则使用 PATH 中的 `devops`。
- 平台故障时设置 `DEVOPS_HOOKS_DISABLED=1`，并按 AGENTS.md 第 5 条在交付说明中记录。

## 其他操作

- 查询事项、流水线和发布本仓库：见 [查询与发布](references/release.md)。
- 命令参数：[CLI 说明](../../../apps/cli/README.md) 与 `devops <命令> --help`。
