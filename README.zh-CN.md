# acdev

[English](README.md) · 简体中文

acdev 用来构建、运行和测试 Dopame 上的应用. acde 应用就是一个 web 应用 (HTML、CSS、JavaScript, 框架随意) 加一份清单.
acdev 用自己的运行时在原生窗口里跑它: V8 跑 JavaScript, Blitz 的一个 fork 在 GPU 上排版和绘制, 底下没有浏览器引擎.

文档: [docs.dopame.ai](https://docs.dopame.ai) (上手指南、`acde:` 模块、命令行参考).

## 2.0 不兼容变更

开发命令仍用 `acdev`。直接调用运行时的脚本要改用 `libexec/acde`（Windows 为 `libexec/acde.exe`），也可以通过 `acdev runtime` 调用。已设置 `ACDEV_RUNTIME` 的环境需将它指向新二进制。`acdev --version` 显示 CLI 名称，`acdev runtime --version` 显示运行时名称 `acde`。

发行启动器需要配对的原生运行时。2.0 移除了 1.x 的 JavaScript CLI 回退。`acdev help` 列出本版已实现的命令。原生 `new` 目前提供 HTML 和桌面模板。

## 组成

- **`acdev`** 是开发者命令行。2.0 的启动器调用同一发行版的原生 `acde cli`。
- **`acde`** 是 Rust 运行时, 在 Linux、macOS 和 Windows 上运行脚本、应用和桌面。

运行时本身 (V8、DOM 和渲染器、`acde:` 模块) 是运行时库 [libacde](https://github.com/0x00-Community/libacde),
检出在子模块 `vendor/libacde-next`.

## 快速开始

```sh
# 安装 (Linux、macOS)
curl -fsSL https://dl.0x00.community/agentcomputer/acdev/install.sh | sh
# 安装 (Windows, PowerShell)
irm https://dl.0x00.community/agentcomputer/acdev/install.ps1 | iex

acdev new my-app --template html --yes
acdev sdk show my-app
acdev help
```

2.0 退役了 1.x 的 JavaScript launcher、driver 和 E2E 包导出。`acdev help` 列出当前原生命令。

## 从源码构建

```sh
git clone --recurse-submodules https://github.com/0x00-Community/acdev.git
cd acdev
export ACDEV_ESBUILD="$(bash scripts/release/bootstrap-esbuild.sh vendor/libacde-next/js)"
cargo build -p acdev --bin acde                              # runtime: target/debug/acde
target/debug/acde cli --help
```

libacde 依赖一个 Blitz fork 和 acde-scene, 这两个是 GitHub 上的私有仓库, 经 ssh 拉取. 没有它们的权限, 从源码构建解析不了依赖;
上面的安装脚本装的是编好的版本. 细节见 [docs/agents/runtime-build.md](docs/agents/runtime-build.md).

### 构建发布包

在仓库根目录运行编好的原生运行时。打包需要 Python 3。

```sh
target/debug/acde run npm/scripts/dist.ts
```

CLI 和 SDK 归档写入 `npm/.dist/<版本>/`。选项见[发布打包说明](docs/agents/release-distribution.md)。

### 分支

| 分支 | JavaScript 引擎 | 钉的 libacde |
| --- | --- | --- |
| `main` | V8 | `main` |
| `for-j8` | 只有 [j8](https://github.com/0x00-Community/j8); Windows on Arm 用这个分支 | `for-j8` |

`for-j8` 是 `main` 加上 j8 的提交; 每次推送 `main` 后都合并进 `for-j8`.

## 文档

- 第一次接触: [docs/humans.md](docs/humans.md).
- 权威说明, 和代码同步: [docs/agents.md](docs/agents.md).

## 许可证

[AGPL-3.0-only](LICENSE).
