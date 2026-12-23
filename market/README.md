# 上架到 dsh-market

仓库：<https://github.com/777676773/dsh-kylin-installer-fix>

DSH 插件市场（dsh-market）展示的是 [awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin) 仓库里的条目。
**上架 = 向该仓库提一个 PR，只新增 `data/plugins/777676773__dsh-kylin-installer-fix.yml`**；不需要向 dshmarket 仓库提条目。

## 当前状态（2026-12-23）

- 插件本体、图标、locale、详情页、9 个内置 arm64 官方 deb 与 `SHA256SUMS` 已就绪。
- 本地已安装到 web profile 并验证：`kylin-installer-fix` 已启用（`availability: profile`、`installed: true`）。
- Release 附件已打包：`dist/dsh-kylin-installer-fix-1.0.0.tgz`（1,080,596 字节）。
- 投稿条目内容见 [entry.yml](entry.yml)，直接复制为 awesome 仓库的 `data/plugins/777676773__dsh-kylin-installer-fix.yml`。
- **尚未提交**：本机当前无法解析/连接 `api.github.com`、`github.com`（curl 报 `Could not resolve host` 或 `Connection timed out`），且 `~/.config/dsh-github-token` 中的 token 之前验证返回 401 `Bad credentials`，本机也没有 `gh` CLI、SSH key 或全局 git 身份。

## 网络与凭据恢复后的步骤

1. 创建并推送公开仓库（仓库名 `dsh-kylin-installer-fix`）：

   ```bash
   cd dsh-kylin-installer-fix
   git remote add origin https://github.com/777676773/dsh-kylin-installer-fix.git
   git push -u origin main
   ```

2. 在 GitHub 上创建 Release `v1.0.0`，上传附件 `dist/dsh-kylin-installer-fix-1.0.0.tgz`。
   附件 URL 必须与 [entry.yml](entry.yml) 中 `tarball` 一致：
   `https://github.com/777676773/dsh-kylin-installer-fix/releases/download/v1.0.0/dsh-kylin-installer-fix-1.0.0.tgz`。

3. Fork `awesome-dsh-plugin/awesome-dsh-plugin`，在最新 `main` 上新建分支（例如 `submit-kylin-installer-fix`），
   仅新增 `data/plugins/777676773__dsh-kylin-installer-fix.yml`，内容即 [entry.yml](entry.yml)。

4. 提 PR 到 `awesome-dsh-plugin/awesome-dsh-plugin` 的 `main`，说明该插件用于修复麒麟图形安装器卡在「安装中」的问题。

5. 首次投稿需要维护者批准运行 PR check 工作流；合并后站点和 dsh-market 通常一天内自动收录。

## 安装验证

```bash
dsh plugin --profile web add github:777676773/dsh-kylin-installer-fix
# 或使用 Release 附件
dsh plugin --profile web add https://github.com/777676773/dsh-kylin-installer-fix/releases/download/v1.0.0/dsh-kylin-installer-fix-1.0.0.tgz
```

本地目录安装（已在本机验证）：

```bash
# plugin_manager action: install_bundle target: <插件目录绝对路径>
```
