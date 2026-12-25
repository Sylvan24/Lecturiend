# 引擎发布操作指南

引擎可以脱离软件单独更新。原理与安全设计见 [ENGINE.md](ENGINE.md)（英文）。

## 首次准备：配置签名密钥（只做一次）

1. 在仓库以外的文件夹生成密钥对：

   ```powershell
   node scripts/engine.mjs keygen D:\keys\lecturiend
   ```

2. 将输出的公钥写入 `engine-keys.json`，例如 `["MCowBQYDK2Vw…"]`，提交后**发布一个新的软件版本**。只有包含公钥的软件版本才能接收引擎更新。
3. 在 GitHub 仓库的 Settings > Environments 中新建 `engine-release`，建议开启 Required reviewers，并添加 Secret `LECTURIEND_ENGINE_KEY`，内容为私钥文件的全文。
4. 将私钥离线备份。私钥不得放入仓库、安装包、聊天或 Issue。

## 发布新引擎

1. **修改引擎。** 可单独更新的内容：llama.cpp 版本（`scripts/fetch-runtime.mjs` 与 `scripts/build-translator.mjs`）、`native/lecturiend_translate.cpp`、`native/transcribe.patch`。
2. **提高版本号。** 修改 `engine.json` 中的 `engineVersion` 和中英文 `releaseNotes`。如果与旧软件不兼容，还要提高 `engineApiVersion`，并先发布支持新接口的软件。
3. **本地构建并检查：**

   ```powershell
   node scripts/build-translator.mjs
   npm run engine:build
   $env:LECTURIEND_ENGINE_KEY_FILE = 'D:\keys\lecturiend\lecturiend-engine-private.pem'
   npm run engine:package
   npm run engine:smoke
   ```

   产物位于 `release/engine/assets`：引擎压缩包、`engine-manifest.json`、`engine-manifest.sig`、`SHA256SUMS.txt`。
4. **提交并推送标签**，标签必须与版本号一致：

   ```powershell
   git tag engine-v1.0.1
   ```

   ```powershell
   git push origin engine-v1.0.1
   ```

5. 工作流 **Engine** 会构建、签名并创建**草稿** Release。核对附件和说明后手动发布，**不要勾选 “Set as the latest release”**。预览版（如 `1.1.0-beta.1`）须勾选 “Set as a pre-release”。

## 用户如何更新

设置 > 关于 > 引擎版本 > 检查更新 > 下载 > 重启并应用。正在听课或转写时不能重启应用更新。重启后软件会先试运行新引擎，失败则自动换回旧引擎。

## 引擎有问题时

- **尚未大量安装：** 将该 Release 改为草稿，软件便不再提供它。
- **已有用户安装：** 发布更高的版本号来修复，例如用旧代码发布 `1.0.2`。不要替换已发布的附件，也不要移动标签，因为已签名的清单与原文件绑定。
- **用户自行恢复：** 设置 > 关于 > 恢复之前的引擎。软件自带的引擎始终保留，删除 `%LOCALAPPDATA%\Lecturiend\engines` 也会恢复到它。
- **私钥泄露：** 立即从 `engine-keys.json` 移除对应公钥，更换密钥并发布新的软件版本。
