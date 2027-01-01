# pi-purge

在 Pi 中按请求管理提示词注入，并在模型明确拒答后按有界阶梯重新请求。它只使用 Pi 的扩展钩子，不修改 Pi 安装文件，也不读取 DSH 配置。

## 安装

```bash
# 直接加载一次
pi -e ./extensions/purge.ts

# 作为本地 Pi 包安装
pi install ./
```

安装后扩展保持禁用。输入 `/purge` 打开 TUI 管理台，或先执行：

```text
/purge enable
/purge prompt edit
/purge retry on
```

注入正文默认为空。请填写自己有权使用的提示词；启用后可以单独打开强化段。

## 行为

- **每次请求组装**：正文可放在系统提示开头、末尾或两处，强化段始终排在提示词部分最后。组装带固定标记，工具循环、压缩恢复和重试不会重复叠加，也不会改动工具声明。
- **立即生效**：菜单和 CLI 只修改本机文件；模型请求会重新读取设置，所以启用、停用和编辑在下一次请求生效，无需重启 Pi。
- **有界拒答重试**：回答结束后检查开头 400 字符。命中拒答且该轮没有工具调用时，从模型上下文移除这次回答并继续请求。重试顺序为加固说明、重新审视、可选的起始续写、可选的拆分说明。新输入、工具调用、中止或重启都会清除未完成的重试状态。
- **文本重试**：设置重试推理档后，只有整段请求没有工具历史时才会移除工具声明并尝试覆盖推理档。只改写已知的提供方字段；未知格式保持原样并在状态中标注。
- **探针**：生成 30 分钟有效的标记并注入下一次请求，回答中原样出现即确认送达。

默认关闭重试。即使启用扩展，也需要单独执行 `/purge retry on`。

## 命令

TUI 菜单中的操作都有对应子命令：

```text
/purge status
/purge enable | disable
/purge position head | tail | both
/purge boost on | off
/purge retry on | off
/purge retry seed on | off
/purge retry decompose on | off
/purge retry effort off | low | medium | high | max
/purge prompt edit | show | reset
/purge probe arm | status | clear
/purge reset
```

CLI 共享同一套配置和核心逻辑：

```bash
pi-purge status [--json]
pi-purge enable
pi-purge prompt set ./my-prompt.md
pi-purge retry on
pi-purge probe arm
pi-purge reset --yes
```

退出码：成功 `0`，配置或读写失败 `1`，参数错误 `2`。

## 文件与恢复

配置位于 `$PI_CODING_AGENT_DIR/purge/`，未设置时是 `~/.pi/agent/purge/`：

- `config.json`：总开关、注入位置、强化段和重试设置
- `prompt.md`：用户正文覆盖；文件不存在表示默认空正文
- `probe.json`：探针标记、过期时间和最近一次确认

写入使用进程锁、临时文件和原子替换。配置损坏、版本未知或无法读取时按禁用处理，并在状态和命令中报错。

## Pi 适配边界

- 只处理已完成的文本回答。Pi 扩展无法中途取消并重建提供方流，所以不提供思考前缀早停，拒答可能短暂显示；提供方直接返回的结构化拒答错误也不会重试。
- 不清除会话原始记录，只通过 Pi 的上下文编辑把拒答从模型上下文移除。
- 不移植宿主补丁、权限绕过、规则/技能/预设、备份、压缩保护、红队工具或 Web 面板。
- 不内置上游 Purge 的默认注入正文。强化段和重试说明使用中性的内置文案，可通过全局开关控制。

## 开发

```bash
npm test
npm run smoke
npm run test:pi   # 需要 PATH 中有 pi，会启动本地假提供方做端到端重试验证
```

测试覆盖配置与并发写入、提示词投影、拒答误判边界、重试阶梯、工具剥离、探针、CLI 和扩展钩子。仓库不依赖第三方运行时包。

上游拒答规则改编自 dsh-purge Community 1.9.13，许可见 `THIRD_PARTY_NOTICES.md`。
