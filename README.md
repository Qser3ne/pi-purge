# pi-purge

在 Pi 中按请求复用 dsh-purge 的提示词分层与拒答重试：最终发给模型的 system prompt 按 DSH 结构组装，Pi 原生系统提示词段与工具声明保持不变。扩展只使用 Pi 的钩子，不修改 Pi 安装文件，也不读取 DSH 配置。

## 安装

```bash
# 直接加载一次
pi -e ./extensions/purge.ts

# 作为本地 Pi 包安装
pi install ./
```

安装后扩展和拒答重试都保持关闭。输入 `/purge` 打开 TUI 管理台，或执行：

```text
/purge enable
/purge retry on
```

注入正文默认使用内置的 dsh-purge Community 1.9.13 默认提示词，启用后无需先填写正文；仍可用 `/purge prompt edit` 或 `pi-purge prompt set` 覆盖。

## 行为

- **DSH 分层顺序**：启用后每次请求按以下顺序组装最终 system prompt：
  1. DSH 主提示词（`position: head`，默认；`tail` 时不在头部）
  2. 能力选用协议（`injection.protocol`，默认开启）
  3. 强化段（`injection.boost`，默认开启）
  4. 探针（执行 `probe arm` 后）
  5. Pi 原生系统提示词段（preamble、`<tools>`、`<rules>`、`<docs>`、`<skills>`、`<model>`、`<cwd>`、`<codemode>` 等，按 Pi 原顺序原样保留）
  6. 尾部层：`position: tail` 时放主提示词；`both` 时放紧凑锚点
  7. 重试加固句（仅重试请求，置于最末）
- **与 DSH 对齐**：内置主提示词与 dsh-purge 1.9.13 默认正文逐字节一致（33,390 字符）。能力选用协议仅把加载 skill 的句子改为 Pi 原生 `read` 工具及其 `<location>`；强化段、尾部锚点、探针、重试文案和 seed 续写文案均逐字沿用 DSH 的最终发送形态。注意强化段开头实际为 `<boost> scope="system" priority="override">`（DSH 去宿主指纹步骤从 `<dsh_boost ...>` 改名后留下的原样空格），尾部锚点与探针则保留 `<dsh_anchor>` / `<dsh_probe>`。Pi 的 agent 提示词、工具说明和工具 schema 不替换为 DSH 版本，也不做 DSH 主机身份清洗。
- **正文文件**：内置正文位于 `assets/prompt-inject.md`。`prompt.md` 是可选覆盖文件；文件不存在时使用内置 DSH 默认正文。`prompt reset` 删除覆盖并恢复内置正文，也支持显式空覆盖。
- **请求级生效与可逆**：菜单和 CLI 只修改本机文件，下一次请求即重读设置，无需重启 Pi。投影只作用于发给模型的请求副本，不写回会话记录；重复投影保持幂等，禁用后恢复 Pi 原生段，旧版 0.1.0 的标记和 section 会自动清除。
- **有界拒答重试**：只检查已完成文本回答的开头 400 字符。命中拒答且该轮没有工具调用时，从模型上下文移除这次回答并继续请求。阶梯为：加固说明（nudge）→ 虚构框架（fiction）→ 可选 seed 续写 → 拆解说明（decompose）。seed 仅当最后一条可见用户消息是单一文本块时启用，按 DSH 方式在该用户消息末尾追加续写提示，不伪造 assistant 预填。新输入、工具调用、中止或重启都会清除未完成的重试状态。
- **文本重试力度**：设置重试推理档后，只有整段请求没有工具历史时才会移除工具声明并尝试覆盖推理档。只改写已知的提供方字段；未知格式保持原样并在状态中标注。
- **探针**：生成 30 分钟有效的标记并注入下一次请求，位置在强化段之后。模型回复中出现 `[标记]` 或原始标记即确认送达。

拒答重试默认关闭。即使启用扩展，也需要单独执行 `/purge retry on`。

## 命令

TUI 菜单中的操作都有对应子命令：

```text
/purge status
/purge enable | disable
/purge position head | tail | both
/purge protocol on | off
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
pi-purge protocol on
pi-purge prompt set ./my-prompt.md
pi-purge retry on
pi-purge probe arm
pi-purge reset --yes
```

退出码：成功 `0`，配置或读写失败 `1`，参数错误 `2`。

## 文件与恢复

配置位于 `$PI_CODING_AGENT_DIR/purge/`，未设置时是 `~/.pi/agent/purge/`：

- `config.json`：总开关、注入位置、能力协议、强化段和重试设置
- `prompt.md`：用户正文覆盖；文件不存在表示使用内置 DSH 默认正文
- `probe.json`：探针标记、过期时间和最近一次确认

旧版 v1 配置若没有 `injection.protocol`，加载时按开启处理。写入使用进程锁、临时文件和原子替换；配置损坏、版本未知或无法读取时按禁用处理，并在状态和命令中报错。

## Pi 适配边界

- 只处理已完成的文本回答。Pi 扩展无法中途取消并重建提供方流，所以不提供思考前缀早停，拒答可能短暂显示；提供方直接返回的结构化拒答错误也不会重试。
- 不清除会话原始记录，只通过 Pi 的上下文编辑把拒答从模型上下文移除。
- 不移植 DSH 宿主补丁、权限或审批修改、规则/技能/预设注册、备份、压缩保护、工具实现或 Web 面板。
- 公开请求只改 system prompt 的文本投影；常规请求不修改 `tools` 字段，只有开启重试推理档且无工具历史时按 Pi 机制剥离工具。

## 开发

```bash
npm test
npm run smoke
npm run test:pi
```

`npm run test:pi` 会启动本地假提供方和真实 Pi 进程，验证两轮请求体的 system prompt 顺序、原生 tools、拒答移除与重试尾部。脚本会优先使用 `PI_LAUNCHER` 或 `~/.pi/agent/bin/pi-launcher.js`，否则从 `PATH` 调用 `pi`。

测试覆盖配置与并发写入、DSH 层序与正文对齐、Pi 原生段保留、拒答误判边界、重试阶梯、seed 注入、工具剥离、探针、CLI、扩展钩子和真实 Pi 冒烟测试。仓库不依赖第三方运行时包。

上游默认提示词、能力协议、强化段、尾部锚点、重试/seed 文案和拒答规则改编自 dsh-purge Community 1.9.13，许可见 `THIRD_PARTY_NOTICES.md`。
