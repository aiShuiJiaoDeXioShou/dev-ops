# 清单与拆解说明

统一事项使用轻量的扁平待办清单（`checklist`），替代过去的多阶段节点与甘特排期。只改一处文案或单个函数的简单事项无需拆分，直接实施和提交验证即可。

## 何时使用清单

满足任一条件时建议在事项中维护清单：

- 改动跨两个及以上 `apps/*` 或 `packages/*`；
- 涉及接口契约、数据库迁移、共享组件或核心交互；
- 需要多次独立提交或阶段性交付；
- 用户明确要求先列步骤清单。

## 维护清单

读取当前事项的 `data.checklist`，修改后通过 `--checklist-file` 写回（最多 50 项）：

```sh
devops item get <事项ID> --json > item.json
devops item update <事项ID> --checklist-file checklist.json
```

`checklist.json` 是扁平对象数组，每项包含 `id`、`title`、`done`：

```json
[
  { "id": "t1", "title": "数据库迁移：新增统一 work_item 表", "done": true },
  { "id": "t2", "title": "后端 work-items 模块与 OpenAPI 契约", "done": true },
  { "id": "t3", "title": "重生成 api-client 并更新 CLI", "done": false },
  { "id": "t4", "title": "Web 统一事项页与首屏截图画廊", "done": false }
]
```

- `id` 只能用小写字母、数字、`-`、`_`，同一事项内不能重复。
- 标题写清楚可验证的交付结果，而不是“修改代码”。
- 也可以在 Web 事项详情页中直接勾选、新增或删除清单项。
