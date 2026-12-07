# 客户机工具包 acdev-guest-tools

`acde vm` 只往自己起的客户机里装的东西收成一个 pacman 包, 正式系统不带.

## 客户机工具包 acdev-guest-tools (`src/vm/guesttools/index.ts`)

`acde vm` 只往自己起的客户机里装的东西收成一个 pacman 包 `acdev-guest-tools`, 正式系统不装. 版本跟 acde 命令行 (`package.json` 的 `version`,
pacman 不认的字符换成 `_`, 包修订号 1). 内容:

- `/usr/bin/acdevd` 和 `acdevd.service` (同引导那份单元, 只是路径换成包里的);
- `/usr/bin/acdev-agent` 和 `acdev-agent.service` (客户机代理, 见 `docs/agents/agent.md`; 单元的正文只在 `guesttools/index.ts` 一处);
- 模拟硬件的脚本 (`/usr/lib/acdev/acdev-wifi` 等) 和单元 (`/usr/lib/systemd/system/acdev-*.service`), 三样都在, 开哪几样由 provision 定;
- gdb: 不在包里, provision 装包前先 `pacman -S --needed gdb` (装不上只警告), `.PKGINFO` 写 `optdepend`, 不写硬依赖 (没网时整个包会装不上); `acde evidence` 的 `stuck/` 靠它取用户态栈 (见 `../agent.md`「卡住时取证」);
- `/usr/lib/acdev/acdev-dev-sudo <用户>`: 写测试用的 sudo 规则 (上面那五条命令), 规则带用户和 UID, 所以由 provision 跑, 不在包里放成品.

做法: 宿主找 acdevd (`Machine.devdBinary`, 同 `start`) 和 acdev-agent (`Machine.agentBinary`: Linux 上客户机与宿主同架构时同 acdevd 的找法, 变量 `ACDEV_AGENT`,
共用产物目录 `logs/cargo-target/rust`, 都没有就 `cargo build --release`, 要子模块 `vendor/libacde-next`; 别的宿主取 `ACDEV_AGENT`, 否则
`libexec/acdev-agent-<架构>` (现在没有发版产物放在那里, 见 `docs/agents/release-distribution.md`「客户机程序」), 都没有时提示一句, 包里就不带代理), 在暂存目录的 `tools/root` 摆好文件和 `.PKGINFO`. 客户机里 provision 脚本 (建完用户之后):

1. `pacman -Q acdev-guest-tools` 报出旧版本 (和这次不同时说一句它被替换);
2. 删掉打包之前散放的文件 (`LEGACY`: `/usr/local/bin/acdevd`、`/etc/systemd/system/acdevd.service`、`/usr/local/bin/acdev-*`、`/etc/systemd/system/acdev-*.service`), 免得 `/etc` 里的单元盖过包里的;
3. 用客户机自带的 `bsdtar` 把 `tools/root` 打成不压缩的 `acdev-guest-tools.pkg.tar`, `pacman -U --overwrite '*'` 装上 (同版本也重装, 开发时同一版本号的新构建照样换进去);
4. `daemon-reload`, `enable` acdevd (不重启: provision 正经它在跑, 下次开机或 `start` 换成包里的), `enable` 并重启 acdev-agent;
5. 跑 `acdev-dev-sudo`, 再接着装模拟硬件.

打包: `scripts/release/pack.sh` 把两个架构的 acdevd 和 acdev-agent 一起放进发版的 `acdev-guest-<版本>.tar.gz` (`scripts/release/release-guard.ts` 核对这四个程序都在).
安装器不装它, 从 npm 装的 acde 旁边也没有客户机程序, 所以 Windows、macOS 上要带代理就设 `ACDEV_AGENT` 指向编好的 musl 程序 (acdevd 同样要 `ACDEV_DEVD`, 见 [host.md](host.md)).
代理没有 V8 和 blitz (依赖是 wayland-client、serde_json、png、rustix、kurbo、peniko), 静态 musl、`opt-level = "s"`、strip 后每个约 1.5 到 2.5 MB.