# 客户机工具包 acdev-guest-tools

`acde vm` 只往自己起的客户机里装的东西收成一个 pacman 包, 正式系统不带.

## 客户机工具包 acdev-guest-tools (`src/vm/guesttools/index.ts`)

`acde vm` 只往自己起的客户机里装的东西收成一个 pacman 包 `acdev-guest-tools`, 正式系统不装. 版本跟 acde 命令行 (`package.json` 的 `version`,
pacman 不认的字符换成 `_`, 包修订号 1). 内容:

- `/usr/bin/acdev-vm` (acdev-vm 的客户机构建, 见 `docs/agents/acdev-vm.md`), 由两个单元跑: `acdevd.service` (`ExecStart=/usr/bin/acdev-vm devd`,
  同引导那份单元, 只是路径换成包里的) 和 `acdev-agent.service` (`ExecStart=/usr/bin/acdev-vm agent`, 客户机代理, 见 `docs/agents/agent.md`;
  单元的正文只在 `guesttools/index.ts` 一处);
- 模拟硬件的脚本 (`/usr/lib/acdev/acdev-wifi` 等) 和单元 (`/usr/lib/systemd/system/acdev-*.service`), 三样都在, 开哪几样由 provision 定;
- gdb: 不在包里, provision 装包前先 `pacman -S --needed gdb` (装不上只警告), `.PKGINFO` 写 `optdepend`, 不写硬依赖 (没网时整个包会装不上); `acde evidence` 的 `stuck/` 靠它取用户态栈 (见 `../agent.md`「卡住时取证」);
- `/usr/lib/acdev/acdev-dev-sudo <用户>`: 写测试用的 sudo 规则 (上面那五条命令), 规则带用户和 UID, 所以由 provision 跑, 不在包里放成品.

做法: 宿主先查宿主 acdev-vm 和同版本的客户机构建 (`--acdev-vm`、`--guest`, 同 `start`, 见 `docs/agents/acdev-vm.md`), 不对就在推任何东西进客户机之前报错;
在暂存目录的 `tools/root` 摆好文件和 `.PKGINFO`. 客户机里 provision 脚本 (建完用户之后):

1. `pacman -Q acdev-guest-tools` 报出旧版本 (和这次不同时说一句它被替换);
2. 删掉打包之前散放的文件 (`LEGACY`: 引导用的 `/usr/local/bin/acdev-vm`、更早的 `/usr/local/bin/acdevd`、`/etc/systemd/system/acdevd.service`、`/usr/local/bin/acdev-*`、`/etc/systemd/system/acdev-*.service`), 免得 `/etc` 里的单元盖过包里的;
3. 用客户机自带的 `bsdtar` 把 `tools/root` 打成不压缩的 `acdev-guest-tools.pkg.tar`, `pacman -U --overwrite '*'` 装上 (同版本也重装, 开发时同一版本号的新构建照样换进去);
   从合并之前的包升级时, pacman 删掉旧包里的 `/usr/bin/acdevd`、`/usr/bin/acdev-agent` (正跑着的 acdevd 进程不受影响, 下次起时跑新的);
4. `daemon-reload`, `enable` acdevd (不重启: provision 正经它在跑, 下次开机或 `start` 换成包里的), `enable` 并重启 acdev-agent;
5. 跑 `acdev-dev-sudo`, 再接着装模拟硬件.

发布: 两个架构的客户机构建是 npm 包 `@dopame/acdev-vm-guest` 的 `bin/acdev-vm-<x86_64|aarch64>` (伞包 `@dopame/acdev-vm` 带上它), 也放进
`acdev-guest-<版本>.tar.gz` (`scripts/release/release-guard.ts` 核对这两个程序都在). 没有 V8 和 blitz, 不链接 libacde 主库, 静态 musl、`opt-level = "s"`、
strip 后每个约 1.6 到 1.8 MB.
