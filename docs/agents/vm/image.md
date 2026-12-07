# 客户机: 目录、镜像与 provision

一台客户机的全部状态在 `$ACDEV_VM_DIR`; `fetch` 取镜像, `--fresh` 丢掉改动, `provision` 把测试用户、acdes 和桌面装进去, 可以重复跑.

## 目录与镜像

一切在 `$ACDEV_VM_DIR` (默认 `$XDG_DATA_HOME/acdev/vm`, 即 `~/.local/share/acdev/vm`; Windows 上没设 `XDG_DATA_HOME` 时是 `%LOCALAPPDATA%\acdev\vm`): `images/` (镜像和指向最新的 `latest.qcow2`)、
`disk.qcow2` (以基础镜像为底的覆盖盘) 和 `disk.base`、`vars.fd` (UEFI 变量)、`run/` (`qemu.pid`、`qmp.sock`、`qga.sock`、`share`)、
`logs/` (`serial.log` 串口、`qemu.log` QEMU 自己的输出、`qemu.cmd` 实际的命令行). 一个目录一台客户机, `start` 前看 `qemu.pid`,
已有在跑的就报错. 同一目录同时只能有一台客户机, 起之前先 `acdev vm status`.

`fetch` 取的系统 (`src/vm/image/fetch.ts`) 分两种来源:
- **默认: 钉死的 CES ISO.** x86_64 取 `ces/iso/47510311070-1/dopameos-47510311070-1-x86_64.iso`, ARM64 取
  `ces/iso/23-1/dopameos-23-1-aarch64.iso`, 前缀取 `Pkgs.BASE`. `fetch` 直接下载并装成 `images/<ISO 名>.from-iso.qcow2`.
  CES 的默认地址不读取 `iso/` 下的开发版指针. `--from-iso` 和默认一样, `--qcow2` 需要 `ACDEV_VM_DIST`.
- **`ACDEV_VM_DIST`: 自己的镜像服务器.** 设了就照旧按那里的指针取最新的: 磁盘镜像是 `latest-qcow2` 指的那个, 没有或比 `latest` 指的 ISO 旧时从
  ISO 装出来; ARM64 读 `latest-aarch64` 和 `latest-qcow2-aarch64`. `--from-iso` / `--qcow2` 强制走其中一条. 给有自己镜像服务器的人 (os CI 的产物、内网镜像), 末尾的 `/` 去掉.

两种都由 `getImage` 拿完整地址下载: 下载先写 `<文件>.part`, 连接中断后再跑会用 HTTP Range 从已写入的字节接着下. 服务器回完整文件时从头写;
返回的范围不匹配时保留已有字节并报错. 范围超出文件时, 已经下完整且校验通过就直接使用, 否则从头下载.
续传也校验整个文件的 SHA-256, 和同地址加 `.sha256` 对不上就删除分片并报错, 校验通过才改名.
ISO 已经在 `images/` 里 (上次装机失败留下的, 只有校验过的才会在) 就不再下载. 镜像是 acinstall 整盘装好的系统 (UEFI、systemd-boot、
根在 acfs、内核 `linux-ackernel`), 装了 qemu-guest-agent, 启动后 greetd 在 tty1 起 acdes 的登录页. 用户 `dopame` 的密码是
os CI 的 secret, 用不着: 所有操作经 guest agent 以 root 跑.

**从 ISO 装出镜像** (`src/vm/image/install.ts`, `image/fetch.ts`): 在一台自己的虚拟机里把 ISO 装成 `images/<ISO 名>.from-iso.qcow2`, 同一个 ISO
只装一次 (文件在就直接用), 装好后删掉 ISO. 走 `ACDEV_VM_DIST` 时先比两个指针里文件名的时间戳 (`dopameos-<YYYYMMDDTHHMMSSZ>-<架构>`, `isoIsNewer`):
镜像不比 ISO 旧就下载镜像, ISO 更新时才装 ISO; 没有 `latest-qcow2` 指针时当作没有镜像. 做法照 os 仓 `image/from-iso.sh` (那里是 CI 出云镜像用的),
收进 acdev, 运行时不依赖 os 仓、python3 或 dash:
1. 工作目录 `images/.install-<名>/` (一台独立的 `Machine`: 自己的 `run/`、`logs/`、套接字, 不碰正在用的客户机), 建 32G 的空 qcow2, 拷一份 UEFI 变量模板;
2. 用 ISO 启动 live 系统 (q35、`-vga std -display none`、光驱 `ide-cd`, 加速器照 `start` 选: KVM / WHPX / HVF, 起不来退回 TCG 并说一声), 等 guest agent (最多 600 s);
3. 经 guest agent 跑 `acinstall probe`, 取唯一一块不忙、没有分区的盘; 写安装计划 `/run/acinstaller-plan.json` (只经 agent 的文件写入, 不上命令行):
   `{where: {mode: disk, disk}, user, fullName, password (随机, 不留存; provision 另建测试用户), host, timezone, locale, sudoNoPassword: false, portable: true}`;
4. 后台跑 `acinstall install < 计划`, 每 10 s 读 `/run/acinstaller/status.json` (`{state, step, steps}`, `step` 从 0 起, `steps` 是名字或 `{name}` 的列表),
   打 `installing: step N of M (名字)`, 直到 `state` 不是 `running` (最多 3600 s); 不是 `done` 就报「the installation failed」并打出安装日志最后 30 行;
5. 挂上装好的盘 (`FIX_BOOT`, 挂在 `/run/acdev-target`: NixOS 的 live 系统没有 `/mnt`): 装好的系统有 `/etc/mkinitcpio.conf` (Arch 底的 os) 时去掉 initramfs 的 `autodetect`、内核参数加串口,
   `arch-chroot` 里 `mkinitcpio -P && sdboot-manage gen` (同 from-iso.sh); 没有时 (NixOS 底的 CES 系统, initramfs 和启动项由系统的配置生成,
   本来就不绑硬件) 原样不动, 内核参数里也就没有串口. 脚本打 `boot: mkinitcpio` 或 `boot: as installed`, 进度行说走了哪条. 关机;
6. 换新的 UEFI 变量、`-snapshot` 再启动一次, 查根是 acfs (`findmnt`), 关机;
7. `qemu-img convert -c -O qcow2 -o compression_type=zstd` 写出镜像.
全程写 `logs/install-<名>.log`. 对着的安装器格式: os `f866410` 时的 `acinstall probe` (`{disks: [{path, busy, partitions}]}`)、上面的计划、
`status.json`; CES ISO 里的 acinstaller 0.1.0 (NixOS 底, 装机由 `dopame-install` 跑 `nixos-install`) 是同样的形状, probe 多了 `source`、
`activation` 等字段 (`activation` 为假: live 系统没有 dopame-ota, 不用激活码). 回来的形状对不上时 (不是 JSON、缺字段、`acinstall` 跑不起来)
报「the installer's format changed」(`InstallerChanged`), 和装机本身失败分开, 那时要更新 acdev.
经 guest agent 跑的每条命令前面都加 `GUEST_PATH` (`/run/current-system/sw/bin` 放进 `PATH`): NixOS 上 qemu-guest-agent 服务自己的 `PATH`
只有 coreutils、findutils、grep、sed、systemd, `acinstall`、`lsblk`、`findmnt` 都不在里面; Arch 上没有这个目录, 加了也不变.
aarch64 (Apple 芯片) 没有 ISO 也没有镜像: 直接说没有本架构的 ISO, 让用 `start --image FILE` 给一个已有的镜像 (`ACDEV_VM_DIST` 上有 `latest-qcow2-aarch64` 时取它).
装机多久: Linux KVM 上 from-iso.sh 约 10 到 20 分钟; Apple 芯片的 Mac (M3 Pro, QEMU 11.1.4, 工作目录在 USB 外置盘) 上 x86_64 客户机 HVF 起不来、退回 TCG,
CES ISO 整个装出来 914 s (live 系统 41 s 后 guest agent 应答, 装机约 13 分钟, 首次启动检查约 30 s, 压缩约 80 s). 未核实: WHPX 下 live ISO 能不能起、装机多久. `start` 不改基础镜像; `--fresh` 丢掉覆盖盘和 UEFI 变量重来, 换了 `--image`
也重建覆盖盘.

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
许可证用 `--libacde DIR` 指定, 默认找 acdes 旁边的 `libacde` 或 `libacde-next`. 客户端按 PKGBUILD 用的路径暂存实际许可证;
必需的许可证缺失或为空时, 在上传前报错. `package()` 按 Bash errexit 执行, 其中的安装命令失败就清理暂存目录并退出 3,
此时还没把暂存的 acdes 文件铺到根目录, 也没重启 greetd.
acdes 装好后 (`--acdes` 和 `--pkgs` 两条路一样, `ACDES_SERVICES`), provision 启用并 (重新) 启动系统总管 `acdes-system-agent` (以系统用户 `acdes-agent` 运行)
和系统代理 `acdes-proxy`: acdes 的包把它们装好但不启用, 留给 os 打开 (PKGBUILD 的注释), 而 dopameos-20261114 镜像不打开; 不开时总管的风险审查和
`network: proxy` 的 Agent 联网都用不了. 单元文件不在 (旧的 acdes) 就跳过; 启用或启动失败记一条 warning (provision 最后退出 4).
在那之前, 正在跑的其余 `acdes-*` 系统服务 (如 `acdes-system-keeper`, 它随系统总管拉起, 重启总管并不会重启它) 一律重启一次,
免得还跑着被换掉的旧二进制.
acdevd 由 `vm start` 自己装. 不给 `--acdes` 时只做用户、greetd 和 Dopame 那几步, 这时客户机里要已经有 `/usr/bin/acdes`.
