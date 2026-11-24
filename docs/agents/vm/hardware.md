# 客户机: 模拟硬件

声音、U 盘、睡眠、双屏、Wi-Fi、蓝牙、电池在客户机里怎么模拟, 默认开哪些.

## 模拟硬件

原本只能真机测的硬件, 在 QEMU 里能模拟的部分. 参数在 `npm/src/vm/hardware.ts`, U 盘在 `usb.ts`, 测试在 `test/vm/qemu.test.ts`「emulated hardware」.

### 声音

`start` 总是带一块声卡: `ich9-intel-hda` 加 `hda-duplex` (一路输出、一路输入). 选 HDA 不选 `virtio-sound-pci`: 本机 QEMU 8.2.2 两者都有
(`-device help` 核对过), 但 virtio-sound 是 8.2 才加的, 客户机内核要 `CONFIG_SND_VIRTIO`; HDA 由通用的 `snd-hda-intel` 驱动, 任何发行版内核都认,
q35 本身就是 ICH9, aarch64 的 virt 上走 PCIe 也能用. 后端由 `--audio` 选 (`-audiodev ...,id=snd0`):

```sh
acdev vm start                       # 默认 --audio none: 客户机有声卡, 声音哪里也不去
acdev vm start --audio wav           # 声音写进 <vm 目录>/logs/audio.wav (QEMU 的 wav 后端), 用来核对确实有输出
```

### U 盘

`start` 总是带一个 xHCI 控制器 (`-device qemu-xhci,id=xhci`). U 盘在运行中经 QMP 插拔: `blockdev-add` (raw, 节点名 `usbN-disk`) 加
`device_add usb-storage,bus=xhci.0,drive=usbN-disk,id=usbN,removable=on`; 拔是 `device_del`, 再反复 `blockdev-del` 直到客户机放开 (最多 10 秒).
插着的记在 `<vm 目录>/run/usb.json`, `start` 时清掉.

```sh
acdev vm usb add stick.img                   # stick.img 不存在时按 --size (默认 256M) 新建并格式化成 FAT, 卷标 ACDEV
acdev vm usb add photos.img --size 2G
acdev vm usb list                            # usbN 和镜像路径
acdev vm usb remove                          # 拔最后插的; 也可以给镜像路径或 usbN
```

新建镜像要本机有 `mkfs.vfat` (dosfstools) 或 `mkfs.exfat` (exfatprogs), 依次找 PATH、`/usr/sbin`、`/sbin`; 都没有就报错并说要装哪个,
不换别的办法. 镜像整块就是一个文件系统, 没有分区表 (U 盘常见的「超级软盘」布局).

### 睡眠

x86_64 (q35) 上开 S3: `-global ICH9-LPC.disable_s3=0`. 上游 QEMU 本身默认就开 (`hw/acpi/ich9.c` 的 `ich9_pm_reset_properties` 里
`disable_s3 = 0`), 显式写上是因为 libvirt 等常把它关掉, 这里不依赖默认. 客户机挂起后 (`systemctl suspend` 或电源设置), 用 `acdev vm wake`
(QMP `system_wakeup`) 叫醒; 客户机没睡时它什么也不做. aarch64 的 virt 没有 ACPI S3, 不加这个参数.

**测睡眠、唤醒要用 `--vga std`**: 默认的 virtio-gpu 过不了 S3, 唤醒后黑屏. 这是 QEMU 的已知缺陷 (QEMU issue #1860): 复位时显卡销毁了显示
资源, 客户机驱动恢复后还拿旧的资源编号提交, QEMU 报 `0x1203` (资源编号无效). `--vga std` 换成标准 VGA (x86_64 是 `-device VGA`,
aarch64 是 `bochs-display`〔aarch64 未核实〕), 客户机里由 bochs-drm 驱动; acompositor 只要 dumb buffer, 它满足.

```sh
acdev vm start --vga std                       # 标准 VGA, 1280x800
acdev vm start --vga std --resolution 1600x900
acdev vm run --detach systemctl suspend    # 后台跑, 不等它; 睡下后再 acdev vm wake
```

代价: 只有一块屏 (`--outputs` 2 以上报错); 分辨率固定在开机时给的大小 (`xres` / `yres`, 默认 1280x800), 不随窗口变 (标准 VGA 不接
窗口报来的尺寸); 没有 3D (默认的 GL 在这里自动不开). `--resolution WxH` 对 virtio 也有效, 是它开机时的首选分辨率 (之后照样跟着窗口变).
客户机内核要带 bochs 模块 (`CONFIG_DRM_BOCHS`, 模块名 `bochs`): 各轮测试的日志里查不到 `modinfo bochs` 或 `lsmod` 的记录, ackernel 的
配置脚本 (`packaging/configure.sh`) 也没有显式写它〔未核实〕; 起 `--vga std` 前在客户机里跑 `modinfo bochs` 确认. 还要注意 ackernel 的
`agentos-drivers prune` 按机器上的硬件删驱动, 在 virtio 显卡下 prune 过的客户机可能把 `bochs` 删掉 (`drivers/gpu/drm` 属于 gpu-other 组).

### 双屏

`--outputs N` 的参数链路 (`Machine.args`、`afterStart`、`switchOnOutputs`):
- `--headless --outputs N`: `-display dbus,p2p=yes`, 起来后 `acdevtool view --outputs N` 打开第 1 个以后的输出 (见 [vm.md](../vm.md)「多个显示输出」).
- 带窗口: GTK 为每个输出建标签页并报大小, 都连上. SDL 不行: 它只在用户拉动窗口时报大小, 第 1 个以后的输出没有窗口可拉, 客户机一直看到
  disconnected. 所以默认窗口在 `--outputs` 2 以上时改用 GTK (说一句), 明说 `--sdl --outputs N` 报错.
- `--vnc`、`--viewer` 只显示第一个输出, 和 `--outputs` 2 以上一起用时报错 (不变).

### Wi-Fi、蓝牙、电池共同的做法 (客户机里, `src/vm/guesthw.ts`)

QEMU 没有无线网卡、蓝牙和电池, 这三样在客户机里用内核的模拟模块造, 默认都带 (用户定): `acdev vm provision` 把要的包
(`hw/packages`)、要开的单元 (`hw/on`) 和要关的单元 (`hw/off`) 写进暂存目录; 脚本 (`acdev-wifi`、`acdev-bt`、`acdev-battery`、`acdev-btvirt-build`, 在 `/usr/lib/acdev`)
和 systemd 单元 (`acdev-wifi.service`、`acdev-bt.service`、`acdev-battery.service`, 在 `/usr/lib/systemd/system`) 三样都随 acdev-guest-tools 装进去. provision 脚本装包
(装不上打一行 warning, provision 最后退出 4), `daemon-reload` 后对 `hw/on` 里的单元 `enable` 并立即 `restart` 一次, 再把单元日志里脚本自己的那两行 (`acdev-…: …`) 转到 provision 的输出. 以后每次开机由单元启用.

- 关掉: `--no-wifi` / `--no-bluetooth` / `--no-battery`. 关掉的那项不装包、不开单元; 已开的单元 `disable --now`
  (`hw/off` 列出它们), 单元和脚本仍在包里, 照样能手动跑. 旧的 `--wifi` / `--bluetooth` / `--battery` 已过时, 仍认, 什么也不改变.
- 单元: `Type=oneshot` + `RemainAfterExit=yes`, `ExecStart` 调脚本的 `up` (电池是 `100 charging`), `ExecStop` 调 `down` (电池 `off`),
  `Wants=` + `After=` 各自的守护进程 (NetworkManager、bluetooth、upower; 脚本里的 `systemctl start` 因此不会和开机顺序互等),
  `WantedBy=multi-user.target`.
- 缺内核模块、缺包或缺 `btvirt` 时脚本以 4 退出并说缺的是什么; 单元写了 `SuccessExitStatus=4`, 所以开机时这算成功 (单元是 active,
  开机不会被标成 degraded), 只在 journal (`journalctl -u acdev-wifi`) 和 provision 输出里留一条说明. 注意 hostapd、btvirt 自己起不来
  也是 4, 同样只留日志. 手动跑脚本时退出码照旧是 4.
- 手动起停: `acdev vm run -- systemctl stop|start acdev-wifi` (单元), 或直接 `acdev vm run -- acdev-wifi up|down` (脚本要 root, acdevd 是 root).
- 被 `agentos-drivers prune` 卸掉的模块: `mac80211_hwsim` 只有 virtio 的设备别名, 而 virtio 是固定总线,
  按 ackernel 的拆包规则 (`packaging/arch/split.awk`、`module-groups`) 它进了组包 `linux-ackernel-wifi-other`; 装机时 os 仓的
  `agentos-drivers prune` 把这台机器用不上的组包整个卸掉, 客户机里就没有它了. `bochs` (`--vga std` 用) 在 `linux-ackernel-gpu-other`
  里, 一般因为 virtio-gpu 也在这个组包而被留下, 但同样可能被卸. 所以 provision 装完基本的包后先查 `modinfo bochs`, 不在就
  `pacman -S --needed --noconfirm linux-ackernel-gpu-other` (总是查, 和 `--vga` 无关); 模拟硬件一节开头再查: Wi-Fi 那一项开着 (没有 `--no-wifi`) 且
  `modinfo mac80211_hwsim` 不在就装回 `linux-ackernel-wifi-other` (`PRUNED`, `src/vm/provision.ts`). 装上后不用重启, 下次 `modprobe`
  就能载入: 模块依赖表由装包时的 depmod 钩子更新〔推断: kmod 的 pacman 钩子〕, 装完仍查不到模块时 provision 再跑一次 `depmod -a`.
  装不上 (拿不到包、找不到包名) 只打一行 warning, provision 照常往下走, Wi-Fi 一项照旧按缺模块只记日志.
  之后如果在模块没载入时 (例如关掉了 `acdev-wifi.service`) 再跑 prune, 又会把组包卸掉; 重新 `acdev vm provision` 就能装回.
  组包从哪来: 没有能给客户机配的仓库. ackernel 的 CI (`.gitea/workflows/cicd.yaml` 的 publish 步骤) 只把每次构建的产物
  rsync 到内网构建产物目录的 `stable/<编号>/` (另有指向最新一批的 `stable/latest`), 不是 pacman 仓库; os 的说法是模块组包和元包
  `linux-ackernel-drivers`「不是组件」, 只经 `AGENTOS_ACKERNEL_MODULE_PACKAGES` 进 live ISO 的本地仓库, 不进 `/opt/agentos`, 所以装好的
  系统里没有它们的来源; acinstaller 也写 `linux-ackernel` 不在 pacman 仓库里. os 的 `agentos` 仓库有没有组包没核实, 客户机也没配这个源.
  所以不给下面的参数时, `pacman -S linux-ackernel-wifi-other` 在客户机里报「未找到目标」, provision 只打 warning.
- `--kernel-pkgs <宿主目录>` (`src/vm/kernelpkgs.ts`): 从 ackernel CI 的产物目录里取**和客户机 `linux-ackernel` 同版本**的那一批
  (`stable/<编号>/`, 看客户机 `pacman -Q linux-ackernel` 的 pkgver-pkgrel 找对应的编号), 把整批或其中的组包放进一个宿主目录, provision
  不联网去取. 宿主上: 只认 `linux-ackernel-<组>-<pkgver>-<pkgrel>-<arch>.pkg.tar.zst` (主包 `linux-ackernel`、`-headers`、元包 `-drivers`
  和其他文件忽略), 一个都没有或版本不止一个就报错退出; 组包和它们的版本放进暂存目录 `kernel/`, 随 provision 推进客户机. 客户机里
  (装完基本的包、查 `bochs` 之前): `pacman -Q linux-ackernel` 的版本和这批不同就退出 3, 说出两边的版本和该取哪一批; 相同就按
  `pacman -Qqp` 取包名, 只 `pacman -U --needed --noconfirm` 客户机还没有的组包 (已装的组包和主包不动), 装不上也退出 3. 之后照常查
  `bochs` 和 `mac80211_hwsim`, 这时它们已经在了.
- 客户机内核带 `test_power` 和 `hci_vhci`.

### Wi-Fi

`acdev-wifi up|down`. `up`: `modprobe mac80211_hwsim radios=2`, 第一个口交给 hostapd,
一个 hostapd 在 6 信道起两个接入点 (第二个用 `bss=<口>_1`, BSSID 是第一个口的 MAC 末字节加 1).
起 hostapd 之前先写 `/run/NetworkManager/conf.d/90-acdev-wifi.conf` (`[keyfile] unmanaged-devices` 列出 `<口>` 和 `<口>_1`) 并让 NetworkManager 重读配置:
只对第一个口 `managed no` 不够, hostapd 新建的 `<口>_1` 会被 NetworkManager 接管成普通网卡 (随机 MAC、类型 managed), `acdev-wpa2` 就没了,
它在同一块无线电上扫描还会搅乱 `acdev-open`. NetworkManager 放手是异步的, 放手时会把口改回 station: 脚本等它报 unmanaged 再起 hostapd,
起完核对两个口都是 AP, 有一个退回 station 就重起一次 hostapd, 还不行就报出 hostapd 日志 (重跑时 `<口>` 就这样掉回了 managed).
两个口各配一个地址, dnsmasq 在上面发 DHCP (不给网关, 不抢有线的默认路由), 连上就能拿到地址:

| SSID | 安全 | 密码 | 地址段 |
| --- | --- | --- | --- |
| `acdev-open` | 开放 | 无 | 192.168.240.0/24 |
| `acdev-wpa2` | WPA2-PSK (CCMP) | `acdev-wifi-pass` | 192.168.241.0/24 |

第二个口交给 NetworkManager (`managed yes`, 再 `rescan`), 设置和控制中心能扫到这两个网络, 连 `acdev-wpa2` 时页面要密码.
NetworkManager 不会自己连上它们, 包括开放的那个: NetworkManager 只自动连已有的连接配置 (connection profile), 不为扫到的陌生网络
新建配置, 而脚本只扫描、不建配置. 测试里在设置中连过一次后, NetworkManager 会存下配置 (默认 `autoconnect=yes`), 之后开机会自己连;
要回到没连过的状态, `acdev vm run -- nmcli connection delete acdev-open` (或 `acdev-wpa2`).
配置和日志在 `/run/acdev-wifi/`. `down` 停 dnsmasq 和 hostapd、删掉那份 NetworkManager 配置、卸掉模块. 包: `hostapd`、`iw`、`dnsmasq` (NetworkManager 镜像里已有).

### 蓝牙

`acdev-bt up|down`. `up`: `modprobe hci_vhci`, 用 BlueZ 测试工具 `btvirt -C 5.2 -l2` 造两个虚拟控制器 (经 `/dev/vhci`, 它们之间能互相看见),
起 `bluetoothd`; 编号最大的那个当“对面的设备”: `btmgmt` 开电、改名 `acdev-peer`、可连接、可被发现, 在另一个上扫描就能找到它.
`bluetoothd` 两个控制器都管, 设置里会出现两个适配器 (没有办法只让它管一个). `down` 停 btvirt、卸掉模块.
- 按路径找 btvirt (`/usr/local/bin`、`/usr/lib/bluez`、`/usr/libexec/bluetooth`、`/usr/bin`, 最后 `type -P`): 脚本的函数曾经也叫
  `btvirt`, `command -v btvirt` 返回的是函数名, 装好的 `/usr/local/bin/btvirt` 也被当成没有; 函数已改名 `find_btvirt`.
- `-C 5.2`: btvirt 默认造 Core 6.2 的双模控制器 (bluez 5.88 `emulator/main.c` 的 `BTDEV_TYPE_BREDRLE62`), 它在 LE
  特性里报 Shorter Connection Intervals (`emulator/btdev.c` 的 `le_features[9]`), 内核 (客户机 7.3) 于是在初始化时发 LE Read Connection
  Interval (0x20a3); btdev 回一组区间, 内核报 `Invalid response length for 0x20a3`、`Opcode 0x20a3 failed: -38`, 控制器初始化失败,
  不报给管理接口, `btmgmt info` 是 0 个、设置里“蓝牙不可用”. `-C 5.2` 的控制器不报这个特性, 也没有 6.x 的 LE 命令, 内核就不发它
  〔推断: 内核只在控制器报了这个特性时才发 0x20a3, 没对照 7.3 的 `hci_sync.c` 逐行看; 要等客户机里验证〕. `-C 6.0` 也不带 6.2 的特性,
  选 5.2 是为了连 6.0 的 Channel Sounding 一起避开. 不用 `-B` (只有 BR/EDR): 双模更像真机, 设置页的 LE 部分也能看到.
  btvirt 走的就是 `/dev/vhci` (`-l` 每个控制器 `vhci_open` 一次), 不是它的 server 模式.
- `up` 起 bluetoothd 后等最多 6 秒, 要管理接口 (`btmgmt info`) 看到两个控制器才算起来; 看不到时以 4 退出, 并带上 dmesg 里最后两行
  `Bluetooth: hci…`, 下次一眼就能看出是哪条命令卡住.
`btvirt` 从哪来 (2026-11-19 查): Arch 官方仓库里没有它, 已核实 `bluez-utils` 和 `bluez-deprecated-tools` 的文件列表 (archlinux.org
的包页面) 都没有; 客户机里也找不到. 它是 BlueZ 源码 `emulator/btvirt`, 只在 `--enable-testing` 时编. AUR 有没有现成的包没查到
(网页被拦), 也不想让 provision 依赖 AUR 助手. 所以 provision 按顺序:
1. 给了 `acdev vm provision --btvirt FILE` (在别处编好的 btvirt) 就装到 `/usr/local/bin/btvirt`;
2. 客户机里已有 `btvirt` 就用它;
3. 否则跑 `acdev-btvirt-build` (`/usr/lib/acdev`, 也能手动跑): 取已装 `bluez` 的版本 (`pacman -Q bluez`, 去掉包修订号),
   装 `base-devel glib2 dbus curl xz`, 下载 `https://www.kernel.org/pub/linux/bluetooth/bluez-<版本>.tar.xz`,
   `./configure --enable-testing` 并关掉用不到、要额外依赖的部分 (`--disable-manpages --disable-obex --disable-cups --disable-client
   --disable-mesh --disable-midi --disable-udev --disable-systemd --disable-hid2hci`), 只 `make emulator/btvirt`, 装到 `/usr/local/bin/btvirt`.
   失败 (没网、缺依赖、编不过, 包括包数据库比镜像站旧时 gcc 404) 只打一行 note, 不算 provision 的 warning, 蓝牙那一项照旧以 4 记日志.
没选自己写 `/dev/vhci` 的小程序: 要让 bluetoothd 认出适配器, 得回答内核初始化时的整套 HCI 命令 (复位、读特性、版本、地址、缓冲区…),
还要能扫到对面设备, 等于重写 btvirt 背后的 `emulator/btdev.c`; 用和已装 bluez 同版本的源码编 btvirt 最省事也最贴近真实.
〔未核实〕: 这组 configure 选项在客户机的 bluez 版本上能不能过、`make emulator/btvirt` 需不需要别的依赖, 要等客户机里跑一次.
包: `bluez`、`bluez-utils` (镜像里已有).

### 电池

libacde 读电池走 UPower 的 D-Bus (`src/runtime/power/bus.rs`: `EnumerateDevices`、每个设备的 `Percentage` / `State` / `TimeToEmpty`、
`OnBattery`, 再加 `/sys/class/power_supply/<NativePath>` 的充电上限), 所以假电池要让 UPower 自己看到: 用内核的 `test_power` 模块
(`/sys/class/power_supply/test_battery`、`test_ac`, 改模块参数时发 uevent, UPower 跟着更新), 不用 umockdev (它要把 upowerd 换成
`umockdev-run` 下的一份, 改电量还要另外通知).
默认 (单元 `acdev-battery.service`): 接着电源、100%、充电中, 一开机不会碰到低电量的处理. 手动切电量:
`acdev vm run -- acdev-battery <百分比> [charging|discharging]` (不给状态时是 discharging), 回到默认用 `acdev-battery 100 charging`
或 `systemctl restart acdev-battery`. 脚本载入模块, 写 `battery_capacity`、`battery_status` 和两路电源: 充电时 `ac_online=on`、`usb_online=off`, 放电时两路都 off
(`test_power` 的 `usb_online` 默认是 on, 不关掉的话 UPower 认为接着电源 (`OnBattery` 为 false), 放电到 5% 也不触发严重电量倒计时);
有 `battery_current` 参数时一并写成充电 +1600、放电 -1600 (默认 -1600, 内核报 Charging、UPower 却判成放电). 再起 `upower`.
`acdev-battery off` 把两路电源恢复成模块的默认值 (都 on) 再卸掉模块. 放电且百分比不高于 UPower 的 `PercentageAction` (`/etc/UPower/UPower.conf`,
默认 2) 时拒绝: UPower 到这条线会执行 `CriticalPowerAction` (关机或休眠), 客户机就没了; 要试“严重线”倒计时, 用比它高的值 (Dopame
的严重线在它上面). 包: `upower` (镜像里没有).
