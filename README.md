# 麒麟安装器修复（卡在「安装中」）

银河麒麟桌面 V10 上，部分旧版图形安装器（`kylin-installer`）安装 deb 软件时会一直停在
「【安装中】」，底层 `dpkg` 却没有开始工作。排查发现，将 `kylin-installer` 及其
`libkysdk` 运行库升级到 Kylin 官方仓库中的 `2.0.2.2` 组合后，问题消失。

本插件把这个修复做成 DSH 工具和命令：检查当前系统是否存在旧版问题；经管理员授权后，
用插件内置的 9 个 arm64 官方 deb 包完成升级，整个修复过程不需要联网。

## 安装

插件上架后可在 DSH 插件市场直接安装；也可以：

```bash
dsh plugin --profile web add github:777676773/dsh-kylin-installer-fix
```

或在 DSH 插件管理器中从本地目录安装（`plugin_manager action: install_bundle target: <本目录绝对路径>`）。

## 使用

- 对模型说出「检查麒麟安装器卡住的问题」，模型会调用 `kylin_installer_fix`（默认只检查）。
- 说「修复麒麟安装器」时模型会传入 `action: "fix"`，或直接：

  ```text
  /kylin-installer-fix fix
  ```

  只检查则用 `/kylin-installer-fix`。
- `fix` 发现问题时会通过 `pkexec` 弹出管理员密码框。授权被取消或失败时不会改动系统，并在结果中给出日志和手动重试命令。
- 修复完成后会再检查一次；确认 `kylin-installer` 版本不低于 `2.0.2.2` 且 `ldd` 不再报缺失运行库后，才报告 `fixed`。

## 判定与修复范围

- 判定为需要修复：`kylin-installer` 未安装或版本低于 `2.0.2.2`，或者 `ldd /usr/bin/kylin-installer` 报运行库缺失。
- 修复只安装「内置清单里缺失或版本低于内置版本」的包，不会降级已安装的更高版本。
- 只适用于银河麒麟桌面 V10 **arm64**。其他系统或架构只报告 `unsupported`，不会改动系统。
- 需要系统提供 `dpkg`、`apt-get`；非 root 运行时需要 `pkexec`（polkit）。

## 已验证与未验证

- 2026-12-23 在已修复的银河麒麟 V10 SP1 arm64 机器上运行 `check`：返回 `healthy`（`kylin-installer 2.0.2.2-0k1.10`，运行库完整，内置 9 个 deb）。
- 用替身命令模拟旧版 `1.1.67kordhw2` 与缺失运行库：`check` 正确报告 `needs_fix`；模拟授权失败时，`fix` 正确报告 `failed` 并附日志和手动命令，没有改动系统。
- 工具与 `/kylin-installer-fix` 命令注册、本机 `healthy` 路径已实测。
- **未覆盖**：真实弹出 pkexec 授权并完成升级的完整交互流程未在本次自动化测试中复现（早期手工修复时使用的就是这组包）；修复失败后的部分安装状态、gnome/ukui 图形会话下 pkexec 的具体授权提示未逐一验证。
- 未验证市场上架后的下载安装流程（依赖仓库、Release 和条目发布）。

## 隐私与卸载

- 不联网、不发送遥测；日志只包含 `apt-get` 的输出末尾（最多约 6000 字符）。
- 内置 deb 来自 Kylin 官方仓库，来源 URL 与 SHA-256 见
  [`assets/debs/arm64/SOURCES.md`](assets/debs/arm64/SOURCES.md) 和同目录 `SHA256SUMS`。
- 卸载插件不会把已升级的系统包降级；如需回退，需自行用 Kylin 官方源安装旧版本（不推荐）。

## 已知限制

- 只修复这一种「安装器卡在安装中」的成因（安装器旧版依赖组合）；不处理 dpkg 锁占用、磁盘满、deb 包本身损坏等其他问题。
- 离线修复依赖内置包能覆盖系统缺失的全部依赖；若系统还缺其他未内置的依赖，`apt-get` 可能尝试联网或失败，日志会给出原因。
- 仅内置 arm64 包；amd64 版本暂未提供（官方仓库目前缺少相应的完整 libkysdk amd64 组合）。

## 许可

MIT
