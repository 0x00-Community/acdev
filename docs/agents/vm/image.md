# 客户机: 目录、镜像与 provision

一台客户机的全部状态在 `$ACDEV_VM_DIR`; `fetch` 取镜像, `--fresh` 丢掉改动, `provision` 把测试用户、acdes 和桌面装进去, 可以重复跑.

## 目录与镜像

一切在 `$ACDEV_VM_DIR` (默认 `$XDG_DATA_HOME/acdev/vm`, 即 `~/.local/share/acdev/vm`; Windows 上没设 `XDG_DATA_HOME` 时是 `%LOCALAPPDATA%\acdev\vm`): `images/` (镜像和指向最新的 `latest.qcow2`)、
`disk.qcow2` (以基础镜像为底的覆盖盘) 和 `disk.base`、`vars.fd` (UEFI 变量)、`run/` (`qemu.pid`、`qmp.sock`、`qga.sock`、`share`)、
`logs/` (`serial.log` 串口、`qemu.log` QEMU 自己的输出、`qemu.cmd` 实际的命令行). 一个目录一台客户机, `start` 前看 `qemu.pid`,
已有在跑的就报错. 同一目录同时只能有一台客户机, 起之前先 `acdev vm status`.

`acdev vm fetch` 比较本架构 ISO 和预装镜像的 UTC 构建时间, 同时发布时优先预装镜像.
x86_64 读 `latest` / `latest-qcow2`, ARM64 读 `latest-aarch64` / `latest-qcow2-aarch64`.
ARM64 的 ISO 指针取不到时兼容只提供 `latest` 的旧镜像站, 并核对该文件的架构.
`ACDEV_VM_DIST` 可指向本地或其他分发目录. 下载按同名 `.sha256` 验证.
`--from-iso` 和 `--qcow2` 分别强制选一种来源. `start --image FILE` 直接使用已有镜像.

**覆盖盘** (`start.rs` `prepare_disk`):

- 不给 `--image` 时用 `disk.base` 记的镜像, 没有它才用 `images/latest*`. `fetch` 了新镜像也不换底, 要换就 `start --image`.
- 留不留旧覆盖盘看它真正的底: `qemu-img info` 读 `disk.qcow2` 的 backing file, 与要用的镜像比规范路径, 不比 `disk.base` 的文字.
  底相同就沿用, 并把 `disk.base` 改成这个镜像. 底不同或 `--fresh` 时建新的覆盖盘, 打一行 `new overlay disk on …`, 说明换掉了哪个底上的覆盖盘.
  读不出底 (底被改名或删了、`qemu-img info` 失败) 又没给 `--fresh` 时不动它, 报错说出原因, 提示放回底或用 `--fresh`.
- 建之前沿镜像的 backing 链逐层走 (`qemu-img info`, 不带 `--backing-chain`). 链上有文件打不开、链绕回自己 (例如把覆盖盘拷到了它的底上)、
  或者链上有这台客户机自己的 `disk.qcow2` 时都直接报错, 说出是哪个文件. 后一种如果照建, 改名后的新覆盖盘会以自己为底.
  `qemu-img` 11.1 对绕回自己的链会崩溃 (SIGSEGV) 或一直吃内存不退出, 什么也不打印.
- `qemu-img` 失败时报错带上它的退出状态 (含信号) 和 stderr、stdout; 两样都空就写 `printed nothing`.

**从 ISO 装出镜像** (`src/cli/vm/install.rs`, `fetch.rs`):

1. 用独立的临时工作目录、空白 32 GiB qcow2 和一份 UEFI 变量启动 live 系统, 等最多 600 s 连接 guest agent.
2. 经 guest agent 识别 live 系统, 找出 `acinstall` 的绝对路径. 在 NixOS 中先查 `/run/current-system/sw/bin`.
   运行 `acinstall probe`, 只接受一块不忙且未分区的 VM 磁盘.
3. 将安装计划通过 agent 写入权限 0600 的 `/run/acinstaller-plan.json`: 整盘安装、随机密码、可移植引导.
   后台运行安装并清理计划, 每 10 s 读状态. 完成前进程退出或 3600 s 超时都会失败.
4. Arch 客体沿用 `mkinitcpio -P` 和 `sdboot-manage gen` 的启动修正. NixOS 使用安装器写好的引导.
5. 关掉 live 系统, 换一份 UEFI 变量且不挂 ISO 冷启动安装盘. 只有 `findmnt` 确认根文件系统为 acfs 时才关机并压缩输出 qcow2.

`logs/install-<名>.log` 记录安装日志和冷启动证据. 成功后更新本架构的本地镜像指针, 同名 ISO 的安装盘可重复使用.

**`--fresh` 清掉什么, 之后要做什么**: 客户机里装的、配的东西都在覆盖盘 (`disk.qcow2`) 上, `--fresh` 连它和 UEFI 变量一起丢, 回到基础镜像:
没有测试用户 `tester`, greetd 还是镜像里的旧登录命令, acdes / Dopame 是镜像构建时的旧包, `/opt/acdev` 和 pacman 的同步数据库也没有.
覆盖盘没有备份, 所以 `--fresh` 之后先跑一遍 `acdev vm provision` (可以重复跑, 每次结果一样):

```sh
acdev vm provision \
  --acdes ~/ACDE/acdes --acdes-bins <acdes guest 构建的全部程序所在目录> --libacde ~/ACDE/libacde \
  --pkgs <放 dopame 包 .pkg.tar.zst 的目录> --harness <dopame-harness 的构建>
```

它把这些推到 `/opt/acdev/provision`, 以 root 跑 `provision.sh`: `pacman -Sy` 补回同步数据库 (失败重试 3 次), 补装 greetd、xdg-user-dirs 和 acdes 依赖里的 fcitx5、fcitx5-rime、rime-pinyin-simp、foot、xdg-desktop-portal-gtk, 以及 dopame 的 check:grants 要用的 git (装不上的只提示, greetd 必须有);
acdes (合成器 acompositor 在 acdes 里) 按 acdes 仓自己的 `packaging/arch/PKGBUILD` 的 `package()` 装到根; 因为不走 pacman, 先用 `pacman -T` 查出 PKGBUILD 的
`depends` 里还没满足的 (认 provides 和版本, 如 `vulkan-driver`), 只装这些, 装不上只提示 (二进制在 `/usr/lib/acdes`, `/usr/bin/acdes` 包装脚本、
`/etc/pam.d/acdes`、登录页和锁屏页、tmpfiles 等, 与正式包同一份布局), `package()` 照 makepkg 的做法装进一个空的暂存目录 (`pkgdir`, `/var/tmp/acdev-acdes.*`), 再用 tar 铺到 `/` 上 (`--no-overwrite-dir`: 已有目录的属性不动, 已有的文件和链接换掉): 客户机里已经装着 acdes 包时 PKGBUILD 的 `ln -s` 也不会因为链接已在而失败 (含 `/usr/bin/acdert`), `package()` 或铺开失败时退出 3; 绕开 pacman 所以手动跑一次 `systemd-sysusers` (包里的 sysusers.d 把 greeter 加进 input、video 组, 建系统总管的 `acdes-agent` 用户)、对包装进来的每个 `/usr/lib/tmpfiles.d/acde*.conf` 跑 `systemd-tmpfiles --create` (如系统总管的 `/var/lib/acdes/system-agent`、`/run/acdes-system-agent`, 在启动它之前) 和 `glib-compile-schemas`; `daemon-reload` 之后把这次 `package()` 摆出的每个 `.socket` (如登录页的 `acdes-greeter-look.socket`, 包里用 `sockets.target.wants` 链接默认开) 都 `enable` 并 `restart`, 再查它在监听, 不在就记警告 (退出码 4): 链接只在开机时生效, 不重启它第二次 provision 后要等重启客户机才监听; 所以同一台客户机可以反复 provision, 每次都从空目录装起, 和正式 makepkg 一致; `--harness` 给的 `dopame-harness` 装到 `/usr/lib/dopame/dopame-harness`. Dopame 不由 provision 摆放 (只摆一部分会漏掉壁纸包、光标、声音、图标主题、pi 和登录项): dopame 用它自己完整的 `package()` 出包, 经下面的 `--pkgs` 装进客户机. `--dopame` 参数还认, 但一给就报错退出 (退出码 1, 在碰客户机之前), 提示改用 `acdev vm provision --pkgs DIR`, 不会悄悄失效. 建用户 `tester`
(`--user` 可换; 有 wheel、video、input、audio、render、seat 组时加进去), 密码 `ACDEV_VM_PASSWORD` (默认 `dopame-dev`), 重置 faillock, 建 XDG 用户目录 (固定用英文名 `Desktop`、`Documents`、`Videos` 等, 不随客户机语言变成中文名, 免得测试脚本依赖的目录名对不上);
装好 acdev-guest-tools (见 [guest-tools.md](guest-tools.md)「客户机工具包 acdev-guest-tools」) 后, 用包里的 `/usr/lib/acdev/acdev-dev-sudo <用户>` 给这个用户写 `/etc/sudoers.d/acdev-dev` (root:root, 0440, `DEV_SUDOERS`, `src/vm/guesttools/index.ts`): dopame 的客户机检查要临时替换桌面后台服务单元 (`acdes-session-agent@<UID>.service`) 的环境,
所以只放行五条命令, `<UID>` 是这个用户的实际 UID, 不给别的 root 权限: `install -D -m 644 * <目录>/zz-dopame-check.conf`、`rm -f` 这个文件、`rmdir --ignore-fail-on-non-empty <目录>`
(目录是 `/run/systemd/system/acdes-session-agent@<UID>.service.d`)、`systemctl daemon-reload`、`systemctl restart acdes-session-agent@<UID>.service`, 都是 NOPASSWD
(acdev 与 dopame 商定). 先写成 `acdev-dev.tmp` (名字带 `.`, sudo 不读), `visudo -cf` 过了才改名, 不过就删掉并记一条 warning;
客户机里没有 sudo (`/etc/sudoers.d`、`visudo`) 时也只记 warning. 只有 acdev 起、provision 过的开发客户机有这个文件, 正式系统没有;
把 `greeter` 用户加进 video、input 组 (登录页的合成器直接开 `/dev/input/event*`), `/var/lib/acde/greeter` 整个归 `greeter`; 写 `/etc/greetd/config.toml` 让 greetd 在 tty1 以 `greeter` 用户跑 `/usr/bin/acdes --greeter`, 最后重启 greetd (`--no-restart` 不重启).
`--pkgs <宿主目录>` (`stagePkgs`/`PKGS_SCRIPT`, `src/vm/kernelpkgs.ts`): 目录里所有 `*.pkg.tar.zst` (制品站的 acdes、dopame 包) 暂存进 `pkgs/`, 客户机里在 `pacman -Sy` 之后先 `pacman -Rdd`
掉旧包 `acdebin-system`、`acde-dopame` (`LEGACY_PACKAGES`, 文件和新包冲突; 只在 `pacman -Qq` 回的正是这个名字时才卸: 新的 acdes、dopame 包 `provides` 了旧名, `pacman -Q acdebin-system` 在装过新包后也成功, 回的却是 `acdes`, 照样去卸的话 pacman 报找不到目标、provision 不能重复跑), 再装 (这套处理只针对 acdev 起的开发客户机): 先从每个包的 `.PKGINFO` 读出 `depend`, 用 `pacman -T` 挑出还没满足的, 去掉版本条件, 去掉 `acdes` 开头的 (provision 按 PKGBUILD 摆放的 acdes 不归 pacman 管, 不去软件源找) 和这批包自己, 剩下的 `pacman -S --needed` 补装 (装不上只记 warning); 再一次 `pacman -U --nodeps --nodeps --overwrite '*'` (不因 acdes 不在 pacman 数据库里判依赖缺失, 覆盖早先摆放留下的文件); 失败退出 3, pacman 自己的报错照常输出. 也走这里, 客户机里装包的逻辑只有这一份. 镜像 dopameos-20261114 里还是旧包, 测新包走这条.
provision 里没停下的失败 (装不上包、单元起不来、`pacman -Sy` 一直失败) 都经 `warn` 打 `acdev provision: warning: …` 并记进暂存目录的 `warnings`, 最后有一条就列出来、退出 4. 例外是 btvirt 编不过: 经 `note` 打一行 `acdev provision: note: btvirt could not be built …`, 说明模拟蓝牙关着、可以用 `--btvirt FILE` 给编好的, 不计入 `warnings`, 不让 provision 退出 4. 起因是基底镜像 dopameos-20261114 的包数据库比镜像站旧, 装 `base-devel` 时 gcc 下载 404; provision 不为它做 `pacman -Syu` 那样的部分升级.
`push` 一个文件时, 目标以 `/` 结尾或在客户机里是目录 (经 acdevd 跑 `test -d`) 就放进去 (`<目标>/<文件名>`), 和 `cp` 一样.
acdes 的源码只暂存 `packaging/` 和 PKGBUILD 里用 `${srcdir}/acdes/<路径>` 点到的文件或目录 (带 `*` 的取它所在的目录; 点到的不存在时在宿主上报错), acdes 以后在 `package()` 里多装文件也不用改 provision.
acdes 的 PKGBUILD 也装 `system-agent` (`cargo build --release --locked -p acde-system-agent`) 时要给 `--system-agent-bin FILE`, 它和 acdes 一起放进 `src/target/release/`; PKGBUILD 用到它而没给时 provision 先报错 (不让 `package()` 失败在客户机里). PKGBUILD 里没有它时照旧. 同样的规矩用于管家的 Node-API 模块: acdes 的 PKGBUILD 装
`libacde_manager_node.so` (到 `/usr/lib/acdes/manager.node`, 桌面后台服务经它连管家) 时要给
`--manager-node FILE` (`cargo build -p acde-manager-node` 的产物), 放进 `src/target/release/libacde_manager_node.so`, 没给时 provision 先报错.
系统代理同样: acdes 的 PKGBUILD 装 `release/proxy` (到 `/usr/lib/acdes/proxy`, acdes-proxy) 时要给 `--proxy-bin FILE`
(`cargo build -p acde-proxy` 的产物). 这三项在 `src/vm/provision.ts` 的 `ACDES_BUILDS` 里列着, acdes 再多一个这样的产物只加一行.
现在一般给 `--acdes-bins DIR`: 目录里的全部程序原样放进 `src/target/release/`, 再按 PKGBUILD 里出现的
`$(_target)/release/<名字>` (`pkgbuildReleases`) 逐个核对, 缺哪个就在宿主上报错, 列出名字. acdes 以后再加程序, acdev 不用改, 只要构建方把它放进那个目录.
`--acdes-bin` 和上面三个单项选项仍然认 (给了就盖掉目录里的同名文件), 留给旧的调用方.
这些选项只配 `--acdes` (按检出里的 PKGBUILD 摆放) 用; 用 `--pkgs` 装制品站的 acdes 包时, 包里已经有这些文件, 不用给.
acdes 装好后 (`--acdes` 和 `--pkgs` 两条路一样, `ACDES_SERVICES`), provision 启用并 (重新) 启动系统总管 `acdes-system-agent` (以系统用户 `acdes-agent` 运行)
和系统代理 `acdes-proxy`: acdes 的包把它们装好但不启用, 留给 os 打开 (PKGBUILD 的注释), 而 dopameos-20261114 镜像不打开; 不开时总管的风险审查和
`network: proxy` 的 Agent 联网都用不了. 单元文件不在 (旧的 acdes) 就跳过; 启用或启动失败记一条 warning (provision 最后退出 4).
在那之前, 正在跑的其余 `acdes-*` 系统服务 (如 `acdes-system-keeper`, 它随系统总管拉起, 重启总管并不会重启它) 一律重启一次,
免得还跑着被换掉的旧二进制.
acdevd 由 `vm start` 自己装. 不给 `--acdes` 时只做用户、greetd 和 Dopame 那几步, 这时客户机里要已经有 `/usr/bin/acdes`.
