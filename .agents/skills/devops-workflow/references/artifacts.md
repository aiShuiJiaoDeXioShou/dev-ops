# 产物上传

过程产物与验收证据留在统一事项中，供评审、测试和后续接手的人直接在 Web 首屏查看。使用 `devops work attach`（或提交验证时通过 `devops work submit --attach` 一并上传），已有附件全部保留。

| 产物 | `--stage` | `--kind` | 何时上传 |
| ---- | --------- | -------- | -------- |
| 设计稿、交互原型（HTML、图片） | `context` | `design` | 方案确定后、开始实现前；方案调整后补充新版本 |
| 界面截图、GIF 录屏 | `verification` | `screenshot` | UI 改动完成验收时（将在 Web 详情首屏画廊直接平铺展示） |
| 操作录屏（MP4/WebM） | `verification` | `video` | 需要展示动态交互过程时 |
| 测试报告、性能数据、执行计划输出 | `verification` | `report` | 提交验证前 |
| 其他说明文件 | `context` / `verification` | `other` | 需要时 |

```sh
devops work attach ./docs/design/work-items.html --stage context --kind design --note "统一事项设计稿"
devops work attach ./shots/items-1440.png ./shots/items-390.png --stage verification --kind screenshot --note "1440×1000 与 390×844"
devops work submit --summary "完成事项页重构" --check "pnpm ui:check:passed" --attach ./shots/items-1440.png ./shots/items-390.png
```

- 服务端根据 `stage`（`context` / `verification`）和 `kind` 结构化归类，不再往文件名强行拼接中文前缀。未显式传 `--kind` 时按 MIME / 扩展名自动推断。
- 单个事项最多绑定 50 个附件，单次提交验证最多关联 10 个验证附件，单文件大小受服务端策略限制（`devops attachment policy`）。
- 不上传包含密钥、真实凭据或用户个人数据的文件。截图前确认页面上没有真实账号信息。
- 设计稿需要随代码演进时，同时保存在仓库内（例如 `docs/design/`），附件只作为当时的快照。
