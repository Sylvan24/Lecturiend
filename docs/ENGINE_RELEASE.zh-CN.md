# 引擎发布操作指南

引擎可以脱离软件单独更新：推送一个 `engine-v*` 标签，GitHub 便会构建、签名、检查并发布。用户只需检查更新、下载、重启，不用重装软件，也不用重新下载模型。原理与安全设计见 [ENGINE.md](ENGINE.md)（英文）。

## 首次准备（只做一次）

签名密钥已经生成，公钥在 `engine-keys.json` 中。私钥只有发布者持有，不在仓库里。首次发布引擎前，需要把私钥交给 GitHub：

1. 创建受保护的发布环境：

   ```powershell
   gh api -X PUT repos/Sylvan24/Lecturiend/environments/engine-release
   ```

2. 写入私钥（将路径换成私钥的实际位置）：

   ```powershell
   Get-Content -Raw D:\keys\lecturiend-engine-private.pem | gh secret set LECTURIEND_ENGINE_KEY --env engine-release -R Sylvan24/Lecturiend
   ```

3. 将私钥离线备份，例如存到 U 盘。**私钥丢失后，已安装的软件无法再接收引擎更新**，只能换新密钥并发布新的软件版本。私钥不得放入仓库、安装包、聊天或 Issue。

可选：在 Settings > Environments > `engine-release` 中开启 Required reviewers，这样每次签名前都需要你批准。

## 发布新引擎

1. **修改引擎。** 可单独更新的内容：
   - llama.cpp 版本：同时修改 `scripts/fetch-runtime.mjs` 中的 `BUILD`、`SHA256`，以及 `scripts/build-translator.mjs` 中的 `FOR` 和头文件校验值
   - `native/lecturiend_translate.cpp`、`native/transcribe.patch`
   - `native/ggml` 中的处理器计算内核。更换 llama.cpp 或 transcribe.cpp 版本时，同时修改 `scripts/build-cpu.mjs` 中的提交号，并更新 `native/ggml` 中对应的补丁
2. **提高版本号。** 修改 `engine.json` 中的 `engineVersion` 和中英文 `releaseNotes`。`minimumAppVersion` 是能使用该引擎的最低软件版本，通常不用改。
3. **本地构建并试用：**

   ```powershell
   npm run engine:build
   ```

   ```powershell
   npm run dev
   ```

4. **提交、推送，再推送标签。** 标签必须与 `engineVersion` 一致：

   ```powershell
   git push origin main
   ```

   ```powershell
   git tag engine-v1.0.1
   ```

   ```powershell
   git push origin engine-v1.0.1
   ```

5. **查看结果。** 工作流 **Engine** 全部通过后，Release 会自动出现，用户随即可以更新。任何一步失败都不会发布。

预览版使用 `1.1.0-beta.1` 这样的版本号，工作流会自动标记为 Pre-release，正式版软件不会收到它。

**接口有变化时**（`src/` 需要同时修改，或语音库的接口改变）：提高 `engine.json` 的 `engineApiVersion` 和 `src/shared/engine.ts` 的 `ENGINE_API`，先发布新的软件版本，再发布引擎。旧软件会跳过不兼容的引擎，并继续使用与它兼容的最新版本。

## 本地打包与签名（可选）

不经过 GitHub 检查完整的包时使用：

```powershell
$env:LECTURIEND_ENGINE_KEY_FILE = 'D:\keys\lecturiend-engine-private.pem'
```

```powershell
npm run engine:package
```

```powershell
npm run engine:smoke
```

产物位于 `release/engine/assets`：引擎压缩包、`engine-manifest.json`、`engine-manifest.sig`、`SHA256SUMS.txt`。

要直接发布本地签名的文件，标签所指提交的说明中须包含 `[skip ci]`，否则推送标签会启动工作流，再次构建并发布同一版本。先等上一个提交的 CI 通过，再推送这样的提交和标签。

## CUDA 组件

NVIDIA 显卡的 CUDA 组件是引擎 Release 中的附加文件，使用同一把密钥、不同的用途标记。推送引擎标签后，工作流会先发布引擎，再编译（每个库可能需要数小时）、签名并上传组件。编译失败不影响引擎更新，软件会继续使用 Vulkan。

也可以在本地完成。需要 Visual Studio 的 C++ 工具、CMake 和 Ninja，编译器会自动从 NVIDIA 下载并核对校验值：

```powershell
npm run engine:build
```

```powershell
npm run cuda:build
```

```powershell
npm run cuda:package
```

```powershell
npm run cuda:verify
```

`cuda:package` 需要设置 `LECTURIEND_ENGINE_KEY_FILE`。产物位于 `release/cuda/assets`，全部上传到对应的 `engine-v*` Release，**清单 `cuda-manifest.json` 最后上传**，因为软件先查找它。

- 组件与两个 `ggml-base.dll` 的校验值绑定。更换 llama.cpp 或 transcribe.cpp 版本后必须重新编译，并更新 `scripts/cuda.mjs` 中的提交号和 `native/cuda` 中的补丁。
- 出现“NOT FOR PUBLICATION”表示只编译了部分显卡架构，不能发布。

## 发布主程序更新

主程序与引擎使用同一把密钥，但签名内容带有不同的用途标记，不能互相冒用。主程序在本地构建和签名，不经过 GitHub：

1. 提高 `package.json` 的版本号，填写 `app-release.json` 中的中英文更新说明。
2. 设置 `LECTURIEND_ENGINE_KEY_FILE`（同上），运行 `npm run dist`。
3. 创建 `v<版本号>` 的 Release，上传 `release/` 中的安装包、`SHA256SUMS.txt`、`*.cdx.json`，以及 `app-manifest.json` 和 `app-manifest.sig`。

缺少后两个文件时，软件只会提示有新版本并打开下载页面，不会自行下载安装。

## 用户如何更新

设置 > 关于 > 引擎版本 > 检查更新 > 下载 > 重启并应用。CUDA 组件在同一页面单独下载，不需要重启。正在听课或转写时不能重启应用更新。重启后软件会先试运行新引擎，失败则自动换回旧引擎。

## 引擎有问题时

- **尚未大量安装：** 将该 Release 改为草稿，软件便不再提供它。
- **已有用户安装：** 发布更高的版本号来修复，例如用旧代码发布 `1.0.2`。不要替换已发布的附件，也不要移动标签，因为已签名的清单与原文件绑定。
- **用户自行恢复：** 设置 > 关于 > 恢复之前的引擎。软件自带的引擎始终保留，删除 `%LOCALAPPDATA%\Lecturiend\engines` 也会恢复到它。
- **私钥泄露：** 立即从 `engine-keys.json` 移除对应公钥，更换密钥并发布新的软件版本。
