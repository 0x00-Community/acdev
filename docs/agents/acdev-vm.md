# VM 模拟二进制 acdev-vm (`crates/acdev-vm`)

> 路径相对仓库根。规格见 #17 第 3 节「Binaries」「Version check」, 合并是 #21.

`crates/acdev-vm` 是 acdev 的 VM 模拟程序: 一份源码、一个版本, 宿主和客户机用同一个程序的不同构建. 它取代了原来的两个独立 crate
`crates/acdevd` (设备守护进程) 和 `crates/acdev-agent` (客户机代理); 两者的源码原样搬进来, 成为子命令. acde 按 `--acdev-win` 那一套找、查宿主上的
acdev-vm (见 `docs/agents/acde-binaries.md`), 再把同版本的客户机构建装进客户机.

## 子命令

| 子命令 | 在哪跑 | 作用 | 说明 |
| --- | --- | --- | --- |
| `acdev-vm devd [--port PORT] [--allow-socket PATTERN]...` | 客户机, root, `acdevd.service` | 设备守护进程 acdevd: 推送、运行、停止、隧道 | [devd.md](devd.md) |
| `acdev-vm agent [--socket PATH]`、`agent overlay mount\|reset`、`agent stuck` | 客户机, root, `acdev-agent.service` | 客户机代理: 管家的开发钩子、合成器驱动、时间线、push 的覆盖层、卡死取证 | [agent.md](agent.md) |
| `acdev-vm connect CID [PORT]` | Linux 宿主 | 把标准输入输出接到客户机 `CID` 的 acdevd (vsock); 宿主的 bun 和 Node.js 开不了 vsock, `RelayTransport` 起它 | [devd.md](devd.md) |
| `acdev-vm --version` | 都可以 | 打一行版本 (下面「版本行」) | |

源码: `src/main.rs` (按第一个参数分派)、`src/version.rs`、`src/devd/` (原 acdevd)、`src/agent/` (原 acdev-agent; 原来的 `agent.rs` 现在是
`agent/state.rs`)、`src/guest/` (`key` 读与比对密钥, `seat` 问 logind 的活动用户; 守护进程和代理共用)、`src/vsock.rs`、`src/connect.rs`.
`devd`、`agent`、`connect` 和它们的依赖只在 `cfg(target_os = "linux")` 下编进去; 别的平台的构建认得这几个名字, 但只说一句「这是客户机里的角色」
(`connect`: 「vsock 要 Linux 宿主」) 并退出 2. 服务名和日志名不变: 单元仍叫 `acdevd.service` (`SyslogIdentifier=acdevd`) 和 `acdev-agent.service`,
代理写 journald 的标识仍是 `acdev-agent`, 后台程序的输出仍在 `/var/log/acdevd/`, 协议里的报错原文也不变, 所以 `acde vm logs acdevd`、时间线的来源名照旧.

## 依赖与版本

- 独立的 Cargo 工作区 (根工作区 `exclude` 掉, 有自己的 `[workspace]`; `Cargo.lock` 同别的 crate 一样不入库, 见 `runtime-build.md`).
- 所有平台: `serde_json`、`log`. 只在 Linux: libacde 的 `acde-wire` (path 依赖, feature `acompositor`)、`acde-scene` (git 依赖, `rev` 和根 `Cargo.toml` 对齐)、
  `wayland-client`、`wayland-protocols`、`png`、`rustix`. 都是纯 Rust, 没有 C 依赖.
- **不链接 libacde 主库** (#17): 只用 libacde 里两个小包. 核对: `cargo tree -e normal,build --target <目标>` 里没有 `libacde` (2026-12-07,
  aarch64-apple-darwin、x86_64-pc-windows-msvc、Linux gnu、Linux musl 四个目标都是 0 处).
- 版本号就是 acdev 的版本号: `Cargo.toml` 的 `version` 必须和根 `[workspace.package]`、`npm/package.json` 一样 (发版工作流 `release.yaml` 的
  gate 三处一起核对). 发一版时 `chore(release)` 提交改三处.

## 版本行 (`src/version.rs`、`build.rs`)

```
acdev-vm 1.3.0 (contract level 1, min level 1, protocol 1, target x86_64-unknown-linux-musl)
```

格式和 acdev-win 的一样 (`npm/src/binaries/check.ts` 的 `Binary.LINE`). 契约级别由 `build.rs` 从 `vendor/libacde-next/acde-api/api-level` 和
`min-api-level` 读 (改了会重编), 和代理在握手里发给管家的 `acde_wire::channel::API_LEVEL` / `MIN_API_LEVEL` 是同一对数 (Linux 上的单元测试核对).
`target` 是 cargo 给 `build.rs` 的 `TARGET`. 协议号 1 是 `KINDS['acdev-vm'].protocol`.

这一行同时是一个 `#[used] static`: 发布的程序里这串字恰好出现一次. 客户机构建是别的架构的 Linux 程序, 宿主跑不了它的 `--version`, acde 就从文件里
找这一行 (`GuestBuilds.stamp`, 按 latin1 读、用版本行的正则找); 发版的 `build-target.sh verify` 也用 `grep -a` 查它在、目标对.

## 构建

宿主构建 (五个宿主目标, 发版由 `scripts/release/build-target.sh` 编, 见 `release-distribution.md`):

```sh
cd crates/acdev-vm && cargo build --release        # -> crates/acdev-vm/target/release/acdev-vm, 给 acde 用: --acdev-vm <这个路径>
```

客户机构建: 静态的 musl 程序, 在任何宿主上交叉编, 不要 C 工具链:

```sh
rustup target add x86_64-unknown-linux-musl aarch64-unknown-linux-musl
cd crates/acdev-vm                                   # 要在这个目录里跑: cargo 从当前目录往上找 .cargo/config.toml
cargo build --release --target x86_64-unknown-linux-musl
# -> crates/acdev-vm/target/x86_64-unknown-linux-musl/release/acdev-vm, 给 acde 用: --guest <这个路径>
```

- 为什么能直接链接: `crates/acdev-vm/.cargo/config.toml` 给两个 musl 目标设了 `linker = "rust-lld"` 和 `-C link-self-contained=yes`.
  `rust-lld` 随 rustup 的工具链一起装 (`lib/rustlib/<宿主>/bin/rust-lld`); rustc 按名字把它认成不经 C 编译器、直接用 lld 的 GNU 风格链接器
  (rust-lang/rust `compiler/rustc_target/src/spec/mod.rs` 里 `stem == "rust-lld"` → `(Cc::No, Lld::Yes)`); musl 目标的标准库自带 crt 和
  libc (`lib/rustlib/<目标>/lib/self-contained/` 下的 `crt1.o`、`libc.a` 等), `link-self-contained=yes` 让 rustc 用它们
  (rustc 文档「Codegen options」`-C link-self-contained`). 依赖里没有 C 代码, 所以这样就够.
- 不在 `crates/acdev-vm` 里跑 (比如在仓库根用 `--manifest-path`) 时读不到这份配置, 会去找宿主的 `cc` 当链接器, 在 macOS 上链接失败.
- 在 Apple 芯片的 Mac 上验过 (2026-12-07): 两个 musl 目标都链接成功, x86_64 是 static-pie (约 1.7 MB), aarch64 是静态链接 (约 1.6 MB), `opt-level = "s"`、`strip`.

## acde 怎样找、查客户机构建 (`npm/src/binaries/guest.ts`, `GuestBuilds`)

- 找: `--guest PATH` (相对当前目录); 否则 `@dopame/acdev-vm-guest` 包 (和 acde 并排, 或在伞包 `@dopame/acdev-vm` 下面, 同 `Finder`) 的
  `bin/acdev-vm-<x86_64|aarch64>`, 按客户机架构取. 都没有: 从检出跑时修法是上面那条 `cargo build --target …-musl` 加 `--guest`, 装好的 acde 给
  `Finder.install('acdev-vm')` (装伞包, 它带上 guest 包).
- 查 (`GuestBuilds.check`), 不跑它: 是文件; 文件里有版本行; `target` 是 `<客户机架构>-unknown-linux-musl`; 协议号相同; **版本等于宿主 acdev-vm 的版本**
  (宿主那个由 `Binaries.require('acdev-vm', --acdev-vm)` 查过). 每种失败一条 `BinaryProblem`, 说哪个文件、读到什么、要什么.
- 谁查: `acde vm start` (`--wait` 不是 0 时; 在起 QEMU 之前) 和 `acde vm provision` (在暂存、推进客户机之前). 两者都先 `Binaries.require` 宿主 acdev-vm,
  把它的路径记在 `<VM 目录>/run/acdev-vm`; 之后的命令 (`run`、`shell`、`push` …) 在 Linux 上经 vsock 时用这个路径起 `acdev-vm connect`
  (`Machine.acdevVm()`: 本次给了 `--acdev-vm` 就用它, 不改记录; 否则记录的那个; 都没有再按 `Finder` 找).
- 退役的环境变量 `ACDEV_DEVD`、`ACDEV_AGENT` (`npm/src/env/retired.ts`): 还设着时 `acde vm` 提示改用 `--guest`.

## 客户机里

- 引导用的一份: `start` 经 QEMU 客户机代理 (qga) 写 `/usr/local/bin/acdev-vm` (目录不在就建) 和单元
  (`ExecStart=/usr/local/bin/acdev-vm devd`), 先比 sha256, 相同就不重写 (`Machine.installDevd`、`Machine.placeDevd`, 见 `vm.md`「设备守护进程」).
  `/etc/systemd/system` 可写时单元写成 `/etc/systemd/system/acdevd.service`; 只读时 (镜像管着 `/etc` 的系统, 如基于 NixOS 的 Dopame OS 26.11)
  改写运行时的附加配置 `/run/systemd/system/acdevd.service.d/acde.conf`, 只换掉镜像里 `acdevd.service` 的 `ExecStart`, 重启客户机后失效,
  下一次 `start` 再放. 旧客户机留着的 `/usr/local/bin/acdevd` 在装新的时删掉.
- 正式的一份: `acdev-guest-tools` 包 (`provision` 装) 放 `/usr/bin/acdev-vm`, 带 `acdevd.service` (`… devd`) 和 `acdev-agent.service` (`… agent`);
  包里有它时上面引导的那份和单元被删掉. 从旧包升级时 pacman 删掉旧包里有、新包里没有的 `/usr/bin/acdevd`、`/usr/bin/acdev-agent`.
- 装好后 acdevd 回答的版本 (`V` 请求) 必须等于这次的客户机构建的版本 (`Machine.sameVersion`): 旧的 `acdev-guest-tools` 包的 acdevd 先答时报错,
  修法是 `acde vm provision`.
- `acde push`、`acde evidence --stuck`、provision 的覆盖层清理调的是 `/usr/bin/acdev-vm agent …` (`agentCommand`, `npm/src/vm/guesttools/index.ts`);
  provision 遇到还没升级的客户机时退回旧的 `/usr/bin/acdev-agent overlay reset`.

## 测试

- `cargo test` (在 `crates/acdev-vm`): Linux 上跑守护进程、代理、版本行的测试 (2026-12-07: 47 个, 原 acdevd 20 + 原 acdev-agent 25 + 版本行 2);
  macOS、Windows 上只编进版本行格式那一个. 在 Mac 上跑 Linux 那部分: `cargo test --no-run --target aarch64-unknown-linux-musl` 交叉编出测试程序,
  在 `docker run --rm --memory 1g alpine` 里跑.
- `npm/test/binaries/binaries.test.ts`「the acdev-vm guest build」: 用夹着版本行的假文件测找、读版本行、各种拒绝;
  `npm/test/vm/qemu.test.ts`: 版本不同的客户机构建在起 QEMU 之前被拒, 宿主路径记进 `run/acdev-vm`; `npm/test/vm/guesttools.test.ts`: 包的内容和单元.
