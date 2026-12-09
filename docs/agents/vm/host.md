# 客户机: 宿主要什么、各平台的差别

起客户机要 QEMU、UEFI 固件和硬件加速; 下面按 Linux、Windows、macOS、aarch64 写各自怎么找、有什么限制.

## 要什么

- `qemu-system-x86_64`、`qemu-img` 和 UEFI 固件. 找 QEMU 的顺序 (`src/vm/host.ts` `qemuDirs`): `ACDEV_QEMU_DIR`、`PATH`, 再按平台:
  - Linux: 只看 `PATH` (Debian / Ubuntu: `qemu-system-x86 qemu-utils`; Arch: `qemu-full`, 或 `qemu-base` 加 `qemu-hw-display-virtio-vga`、`qemu-hw-display-virtio-gpu` (只有 `qemu-base` 时 `vm start` 报 `'virtio-vga' is not a valid device model name`)); 固件 OVMF (`ovmf` / `edk2-ovmf`),
    没有时用 QEMU 自带的 `share/qemu/edk2-x86_64-code.fd`;
  - Windows: 注册表 `HKLM\SOFTWARE\QEMU` 的 `Install_Dir` (QEMU 官方安装包 `qemu.nsi` 写的)、`%ProgramFiles%\qemu` (安装包的默认目录,
    `InstallDir $PROGRAMFILES64\qemu`)、MSYS2 的 `C:\msys64\ucrt64\bin`、`mingw64\bin`; 固件用安装目录下的 `share\edk2-x86_64-code.fd` 和
    `share\edk2-i386-vars.fd` (安装包把 `share` 整个拷进去; 文件名照 QEMU 源码 `pc-bios/`, 安装后的实际位置〔未核实〕). 安装: 官网列的
    Stefan Weil 的安装包 https://qemu.weilnetz.de/w64/ , 或 `winget install -e --id SoftwareFreedomConservancy.QEMU` (同一个安装包);
  - macOS: Homebrew (`/opt/homebrew/bin` Apple 芯片、`/usr/local/bin` Intel)、MacPorts (`/opt/local/bin`), 固件同 Linux 的 `share/qemu`.
  `OVMF_CODE`、`OVMF_VARS` 两个都设了就用它们.
- 硬件加速 (`src/vm/host.ts` `preferredAccel`): Linux 上 `/dev/kvm` 能读写就 KVM (`-cpu host`), 打不开就 TCG 软件模拟; Windows 上 WHPX
  (`-accel whpx -cpu max`), macOS 上 HVF (`-accel hvf -cpu host`). WHPX / HVF 起不来 (QEMU 马上退出, 输出里提到它) 时说一句原因,
  退回 TCG 重起一次; 慢得多. `start` 和 `status` 会说.
  客户机和宿主架构不同时 (Apple 芯片上的 x86_64 客户机, `--arch` 选的另一种) 没有硬件加速可用, 直接 TCG (`preferredAccel` 的
  第三个参数 `guest`, `nativeGuest`); `start` 和 `status` 说原因 (`emulatedWhy`: `an x86_64 guest on an arm64 host`). 以前 Apple 芯片上
  拒绝 x86_64 客户机, 现在照样起, 只是慢.
- WHPX 下客户机重启 (`systemctl reboot`、QMP `system_reset`) 会让 QEMU 卡住: 串口停在 `reboot: Restarting system`, QEMU 还在但不再占
  CPU (Windows 实测, #13). 上游修复 ("target/i386/whpx: handle processor reset") 2026-08 发到 qemu-devel, 还没合入, 而且要用
  Windows 10 没有的 `WHvResetPartition`, 所以不等新版 QEMU: WHPX 的参数多一个 `-action reboot=shutdown` (`accelArgs`), 重启时 QEMU
  干净地退出 (实测重启命令后 22 s 退出), 再由看守进程用同一条命令行重新起 QEMU, 见 [../vm.md](../vm.md) 看守进程一条.
  KVM、HVF 原地重置, 不加这些.
- QEMU 进程用分离的子进程起 (Node 的 `detached`: POSIX 上是新会话, Windows 上不挂在当前控制台), 不随 `acde` 退出, 不再要 `setsid`.
  Windows 上 `windowsHide` 只在没有窗口时打开 (`--headless`、`--vnc`、`--viewer`, `windowed`): 它让 libuv 在 `STARTUPINFO` 里写
  `SW_HIDE`, 而一个进程第一次 `ShowWindow` 时 Windows 用的是这个值, 不管程序自己要什么, 所以一直开着它的话 QEMU 的 gtk 窗口一建出来就是隐藏的
  (qemu 在交互会话里, 可 `MainWindowHandle` 是 0, 桌面上找不到窗口). 不加它也不会多出
  控制台窗口: `detached` 在 Windows 上是 `DETACHED_PROCESS`, 控制台程序 `qemu-system-x86_64.exe` 不分配控制台. 不论从 PowerShell、
  cmd 还是 WSL 里的 `powershell.exe` 起, 窗口都在用户桌面上〔修复后未在 Windows 上复测〕.
- 窗口: Linux 上默认用 QEMU 的 SDL 窗口 (`-display sdl`; 默认带 3D, 即 `sdl,gl=on`, 见 [vm.md](../vm.md)「3D」), `--gtk` 换成 gtk 窗口; macOS 是 cocoa; Windows 是 gtk, 带 3D 时是 `sdl,gl=es` (见下面 Windows 宿主上的 3D).
  理由见下面两条: gtk 开窗就拿窗口尺寸盖掉客户机的首选分辨率, SDL 不会, 客户机直接以 1280×800 起来, 之后照样跟着拉动的窗口变 (round21 后实测,
  WSLg 上 X11 窗口). QEMU 没编 SDL 时 (`qemuListed(…, '-display')` 看 `qemu-system -display help` 的列表) 默认退回 gtk 并提示一句; 明说 `--sdl` 而没有 SDL 时报错.
  `--viewer` 时是 acdev 自己的窗口 (`acdevtool view`, 取 `ACDEVTOOL`, 否则检出里 `crates/acdevtool` 编出的,
  目前只有 Linux); 没有图形环境时用 `--headless` (截图照样能取) 或 `--vnc`.
- gtk 窗口 (`--gtk`) 下客户机的分辨率跟着窗口大小走: QEMU 的 gtk 前端每次窗口大小变化都把窗口尺寸经 `dpy_set_ui_info` 报给显卡, 显卡改了首选分辨率再告诉客户机
  (`ui/gtk.c` `gd_configure` → `gd_set_ui_size`; virtio 显卡时 `zoom-to-fit` 自动打开, 窗口不再按画面调). 窗口初始大小由 GTK 按开机时的小画面定,
  所以客户机常常一上来是 640×480, 把窗口拉大就行; 显卡的 `xres` / `yres` (默认就是 1280×800) 会被窗口尺寸盖掉, 设了也没用.
  Windows 上的 gtk 窗口 (带 3D 时窗口里是 GtkGLArea, 大小变化走 `gd_resize_event` → `gd_set_ui_size`) 开机后不报当前窗口大小, 要等窗口真的变了才报,
  客户机一直停在 640×480、被 GTK 放大显示 (拉窗口后立即跟上). QEMU 没有经 QMP 设 ui-info 的命令
  (`qapi/ui.json` 里没有), 能让 gtk 前端重报的只有窗口大小变化, 所以 `start` 在客户机就绪后跑 `acdevtool fit PID WxH` (`vm/command.ts` `fitWindow`,
  `crates/acdevtool/src/fit.rs`): 找 QEMU 进程可见的顶层窗口, 客户区仍小于 `--resolution` (默认 1280×800) 时改成它, 否则按当前大小,
  先宽 1 像素再改回 (两次 `SetWindowPos`), 让 gtk 前端报出最终的大小. 失败只打一行, 拉一下窗口照样能跟上. `zoom-to-fit` 保持 QEMU 的默认 (virtio 显卡时开):
  关掉后窗口改按客户机画面定大小, 开机时的 640×480 会把窗口也缩成 640×480.
  测试和要固定分辨率时用 `--headless` (1280×800) 或 `--viewer` (`acdevtool view` 主动报 1280×800, 之后跟着窗口变).
- QEMU 没给 `-parallel` 时会给图形显示配一个默认并口, 接到一个文字控制台 (`system/vl.c` 的 `qemu_create_default_devices`: 图形显示时
  `add_device_config(DEV_PARALLEL, vc)`); gtk 把它放进标签页, SDL 给每个控制台开一个窗口, 就多出一个 640×384 的 `QEMU (acdev-1)`. 所以总是加
  `-parallel none`. 默认监视器不会出来: 给了 `-qmp` 就不再配 (`default_monitor = 0`); 串口已经接到 `serial.log`.
- 转发方式 `--3d auto|venus|virgl|off` (`src/vm/devices/gl.ts` 的 `chooseGraphics`), 默认 `auto`:
  - `auto`: 有窗口时开 3D, `--headless` 不开 (原因见下面截图一条): 宿主能开 venus 就开 venus (连同 virgl), 不能就只开 virgl, `3D: …` 一行写明原因
    (acdes 在 venus 上要 221e3ea 及以后). 下面列的宿主或显示不行时说一句并不开 3D; 起了以后 QEMU 报 GL 错时不带 3D 再起一次,
    venus 不另有“起不来再退回 virgl”: 是否开 venus 只看起机前的探测.
  - `venus`、`virgl`: 指定什么开什么, `--headless` 也开 (用 `egl-headless`, 起的时候说一句截图用不了). 宿主或显示不支持时报错退出并写明原因,
    不悄悄降级; 起了以后 QEMU 失败也不再换方式重起, 直接报 QEMU 的日志. `--vga std` 加 `venus` / `virgl` 报错. `off` 不开.
- 3D (virgl): 用带 GL 的 virtio 显卡 (`virtio-vga-gl`, aarch64 是 `virtio-gpu-gl-pci`),
  窗口是 `sdl,gl=on` / `gtk,gl=on`, `--headless` 是 `egl-headless`
  (在宿主的渲染节点上离屏画). 先判断宿主行不行, 不行时 `auto` 说一句并不开, 指定方式时报错: 不是 Linux 宿主
  (acde 只在 Linux 上接了 GL; 不是 QEMU 做不到, 见下一条); `--vnc`; `--viewer` 和 `--headless --outputs N` (N ≥ 2): 这两种用 D-Bus 显示 (acdevtool view
  只收共享内存的画面, 而 `egl-headless` 不报大小, 见 [vm.md](../vm.md)「多个显示输出」), 先不带 GL; `-device help` 里没有 `virtio-vga-gl`; 宿主没有
  `/dev/dri/renderD*` (WSL2 有, 经 `/dev/dxg` 走 mesa 的 d3d12). `--vga std` 本来就没有 3D, `auto` 静默不开. 起了以后 QEMU 才失败、日志里提到
  EGL / OpenGL / virgl / 渲染节点 / gbm / epoxy 的, `auto` 说一句后不带 GL 再起一次 (`lesserGraphics`). 核对 (本机 QEMU 8.2.2, 只查没起): `-display help` 有
  `egl-headless`、`dbus`、`sdl`、`gtk`; `-device help` 有 `virtio-vga-gl`、`virtio-gpu-gl-pci`; Ubuntu 的包里 `-device virtio-vga-gl,help`
  单独跑会因为 GL 模块的符号 (`qemu_egl_display`) 没载入而报错, 所以只看 `-device help` 的列表.
  WSL2 的 `renderD128` 挂在 `faux_driver` 上, 不是能开 GBM 的真显卡节点: `--headless --3d virgl` 的 `egl-headless` 起不来 (QEMU 报
  `egl: no drm render node available`), `auto` 下退回不带 3D. WSL 里的 3D 只有经 WSLg 的窗口 (`sdl,gl=on`).
- venus (客户机里的 Vulkan, 也在 `src/vm/devices/gl.ts`): `--3d venus` 和 `auto` 时判断宿主能不能同时开 venus, 能就给 GL 显卡加 `blob=true,hostmem=4G,venus=true`,
  不能就报错写明原因; `auto` 能开就开, 不能就只开 virgl. acdes 的合成器和网页光栅只用 Vulkan (`wgpu:vulkan`), 只有 virgl 时客户机里没有 Vulkan 设备, acdes 退回 CPU.
  - 判断 (QEMU 文档《VirtIO GPU》的宿主要求, https://www.qemu.org/docs/master/system/devices/virtio/virtio-gpu.html ), 按顺序, 第一个不满足的写进说明:
    QEMU 9.2 或更新 (`qemu-system --version`; venus 属性从 9.2 起有); 宿主内核 6.13 或更新 (`os.release()`; KVM 要它才能把显卡内存映射进客户机);
    virglrenderer 编进了 venus 且装了它的渲染服务进程 (render server).
  - 渲染服务的路径编译时写死在 libvirglrenderer 里 (`RENDER_SERVER_EXEC_PATH`, 环境变量同名可改): 先 `ldd` QEMU 找库, 找不到 (Ubuntu 等把
    GL 显卡做成模块的) 再 `ldconfig -p`, 然后在库文件里找以 `/virgl_render_server` 结尾的路径, 看文件在不在. 没有这个路径就是没编进 venus.
    Ubuntu 24.04 的 virglrenderer 1.0.0 编进了 venus, 路径是 `/usr/libexec/virgl_render_server`, 但没有包装这个文件; 它的 QEMU 是 8.2.2, 本来就不够.
  - 不判断宿主有没有 Vulkan 驱动: 没有时客户机能看到 venus 的能力集, 但开不出 Vulkan 设备, acdes 照旧退回 CPU. 宿主只有 lavapipe 时 (如 WSL),
    客户机的 venus 设备类型是 CPU, acdes 不把它当 GPU 用.
  - QEMU 11.0 起 x86 的 KVM 加 `honor-guest-pat=auto` (`accelArgs`): Mesa 的 venus 文档要求 Intel CPU 带独立显卡、NVIDIA 或 xe 驱动时开它
    (宿主内核 6.16 起才生效; `auto` 在内核不支持时不开, 不报错). 出处 https://docs.mesa3d.org/drivers/venus.html .
  - QEMU 链的 virglrenderer 早于 1.0 时探测看不出来, QEMU 起机报 `old virglrenderer, venus unsupported` 后退出: `--3d venus` 报错退出, `auto` 按 GL 错不带 3D 再起.
  - 起的时候打一行 `3D: …` 说走了哪条路和原因, 同一行写进 `run/gl` 的第二行, `acde vm status` 原样打出来; 第一行是 `off`、`virgl` 或 `venus`.
  - 客户机一侧: Mesa 的 venus 驱动 (Arch 的 `vulkan-virtio`) 已在镜像里, 客户机内核要 5.16 以上, Mesa 24.2 以上. `vulkaninfo --summary` 里
    看到 `Virtio-GPU Venus (…)` 就是开了; acdes 日志里 `render: wgpu vulkan on /dev/dri/renderD128` 是选中了它.
- Windows 宿主上的 3D (virgl, Akira-TL/acdev-next#37): QEMU 的 Windows 安装包 (Stefan Weil, 11.1.0 起查过) 带着 `virtio-vga-gl`、
  `-display sdl,gl=on|core|es`、`gtk,gl=on`、virglrenderer 和 ANGLE 的 `libEGL.dll` / `libGLESv2.dll`. acde 在 Windows 上有窗口时用显卡
  `virtio-vga-gl`、窗口 `gtk,gl=on` (和不带 3D 时一样是 gtk 窗口, 只多了 GL).
  - 实测 (Windows, QEMU 11.1.0 weilnetz 20260811, WHPX, RTX 2080 Ti): `gtk,gl=on` 下客户机是 `+virgl`, acdes 的合成器和
    网页光栅都走 OpenGL ES (virgl), 画面正常 (窗口一开始 640×480, 同 Linux 的 gtk), 起机和 `acde vm stop` 5/5 正常 (关机 18 到 19 秒).
  - 不用 SDL 窗口: `sdl,gl=es` (经 ANGLE) 起机即崩 (0xc0000005, 空函数指针), 设 `SDL_OPENGL_ES_DRIVER` 等变量也一样; `sdl,gl=core` 和
    `sdl,gl=on` 能起、客户机也是 `+virgl`, 但 `vm stop` 10/10 关不了机 (客户机关了, QEMU 不退, acde 等满超时后 SIGTERM), 另见过 2 次起机卡在
    UEFI 引导菜单. 不开 3D 时 SDL 没有这些问题 (Akira-TL/acdev-next#41).
  - `auto` 开、`virgl` 指定开; 不行时 `auto` 说一句不开, `virgl` 报错: `--headless` (`egl-headless` 要 Linux 的渲染节点, Windows 上没有);
    `-display help` 里没有 `gtk`; `-device help` 里没有 `virtio-vga-gl`. `--outputs` 大于 1 (在 Windows 上, QEMU 的 GTK GL 窗口只接上第一个输出: 实测带 3D 时客户机里第二个输出 `Virtual-2 disconnected`, 不带 3D 时两个都正常). 不查渲染节点.
  - 只有 OpenGL / OpenGL ES: 客户机里的 Vulkan 要 venus, 它要宿主的 blob 内存共享, QEMU 文档只列了 Linux 宿主的条件, 所以 `--3d venus` 在
    Windows 上报错, `auto` 不探测 venus. 页面的 WebGPU 只用 Vulkan, Windows 上的 virgl 帮不上它; acdes 要在 OpenGL ES 上合成和光栅才用得上.
  macOS 的 cocoa 显示能不能接 GL 没查.
- 带 3D 时 `acde vm screenshot` 截不出图, 窗口和 `egl-headless` 都一样: QMP `screendump` 读的是控制台的显示表面 (`ui/ui-qmp-cmds.c` 的
  `qmp_screendump` → `ui/console.c` 的 `qemu_console_surface`), 而 `qemu_console_surface` 在扫描输出是 GL 纹理 (virgl) 时返回空, 只在
  `SCANOUT_SURFACE` 时才有表面. `egl-headless` 把 GL 画面读回到它自己的表面 (`ui/egl-headless.c` 的 `egl_fb_read` 写进 `edpy->ds`,
  再 `dpy_gfx_update`), 不是控制台的, `screendump` 读不到. 实测 (证据): `--headless`
  带 `egl-headless` 时第一次截出近乎全黑的图 (客户机还在用帧缓冲时的旧表面), 客户机切到 virgl 之后报 `no surface`. QEMU 里没有能让
  `screendump` 读 GL 扫描输出的开关, 所以 `--headless` 默认不带 3D, 保住截图. 带 3D 时 `vm screenshot` 直接报错并指路: 登录着的会话里用
  `acde screen --session vm -o FILE.png` (管家经 acompositor 截, 和 GL 无关), 或者 `--3d off` / `auto` 的 `--headless` 起.
  `run/gl` 第一行不是 `off` 就是“带 3D、截不出图”(`virgl` 或 `venus`).
- SDL 窗口 (`ui/sdl2.c`、`sdl2-2d.c`): 窗口按客户机画面的大小开, 画面变了就跟着改窗口; 只在用户拉动窗口 (`SDL_WINDOWEVENT_RESIZED`) 时
  才把窗口尺寸报给显卡, 开窗时不报, 所以显卡的首选分辨率 1280×800 留着, 客户机直接用它. `--sdl`、`--gtk`、`--headless`、`--vnc`、`--viewer` 只能给一个.
- 先开"Windows 虚拟机监控程序平台": `DISM /online /Enable-Feature /FeatureName:HypervisorPlatform /All` (管理员), 再重启;
  x86_64 宿主要 Windows 10 2004 以上 (QEMU 文档 `docs/system/whpx.rst`).
- 调试通道走 `127.0.0.1` 上的 TCP 端口转发加密钥 (见 [vm.md](../vm.md)「调试通道」).
- 套接字路径的长度 (所有平台): AF_UNIX 的路径上限是 107 字节 (macOS 103), `run/` 下的 `devd.sock` 超过 100 字节时 (目录放得深, 如 `vm fetch` 装 ISO 用的
  `images/.install-<ISO 名>/`, 在默认目录下正好 108 字节, QEMU 起不来), 套接字改放 `$XDG_RUNTIME_DIR` (没有就是系统临时目录) 下的
  `acdev-<目录哈希 12 位>/` (`Machine.sockets`, `SOCKET_PATH_MOST`).
- QMP 和 guest agent 在 Windows 上是 QEMU 开在 `127.0.0.1` 上的 TCP 端口, 带双向验证的 TLS (#17 去掉 `acdevtool relay` 之后 acde 直接连):
  `-object tls-creds-x509,id=acde-tls,endpoint=server,dir=run\tls,verify-peer=on`, `-qmp tcp:127.0.0.1:N,server=on,wait=off,tls-creds=acde-tls`,
  `-chardev socket,host=127.0.0.1,port=N,tls-creds=acde-tls,…` (`host.ts` `qmpServer`、`chardevServer`、`tlsArgs`). 每次 `start` (和 ISO 安装机)
  在 `run\tls\` 现做一套证书 (`npm/src/vm/tls.ts` `makeCredentials`, `node:crypto` 生成 P-256 密钥, 证书的 DER 自己拼): 一个这台客户机专用的 CA,
  它签的服务端证书 (SAN `IP:127.0.0.1`, serverAuth) 和客户端证书 (clientAuth); CA 的私钥不落盘, 签完就丢, 所以谁也签不出新的证书.
  QEMU 只认这个 CA 签的客户端证书, acde 只认这个 CA 签的服务端证书 (`Channel.open` 的 `tls.connect` 带 `ca`、`cert`、`key`).
  - 为什么这样: 不带验证的 loopback 端口, 本机任何进程 (包括别的用户的, 以及能往 127.0.0.1 发请求的网页) 都能连, 而 QMP 能关机、截屏、注入按键,
    guest agent 能以 root 在客户机里跑任何命令 (`guest-exec`). 现在没有 `run\tls` 里客户端私钥的进程连不上.
  - 私钥只给这个用户: 写密钥之前 `icacls run\tls /inheritance:r /grant:r *<SID>:(OI)(CI)F` (`userOnly`, SID 来自 `whoami /user`), 去掉继承的
    权限, 只留当前用户; `--vm-dir` 放在别人能读的地方也一样. 管理员和 SYSTEM 本来就能拿到任何文件, 挡不住也不必挡.
  - 抢端口: 端口是 acde 先探一个空闲的再交给 QEMU, 中间别的程序可能先占上. 占了冒充不了 QEMU (它拿不出这个 CA 签的服务端证书, acde 马上报
    `NotThisVm`「… is not this VM's QEMU: it did not prove the key acde made for it」, `GuestAgent.ping` 不再等到超时); QEMU 自己则监听失败退出,
    `#boot` 看到 `Failed to find an available port` / `Address already in use` 就换一组端口重来 (`portTaken`, 最多 3 次). 没让 QEMU 自己挑端口
    (`port=0`) 再读回来: JS 在 Windows 上没有别的通道问 QEMU 它挑了哪个 (QMP 本身就在这些端口上).
  - 剩下的: QEMU 的 socket chardev 一次只服务一个客户端, 别的进程连上不说话 (TLS 握手前) 就一直占着, 后来的连接排队: 能让 acde 连不上 (拒绝服务),
    但拿不到 QMP. unix 上的套接字也是一样, 只是那边有文件权限挡着别的用户. 看守进程重起 QEMU 时用同一条命令行、同样的端口: 旧 QEMU 退出到
    新 QEMU 监听之间别的程序占了端口, 新 QEMU 监听失败退出, 看守进程报「qemu did not start again」, 虚拟机就此结束 (同样冒充不了, 只是拒绝服务).
  - 看守进程的 QMP 不走 TCP: QEMU 在 Windows 上也能开 AF_UNIX 套接字 (`util/qemu-sockets.c` 的 `unix_listen_saddr` 不分平台, `os-win32.h` 带
    `sockaddr_un`; Windows 10 1803 起系统支持), 看守进程是 Rust, 用 `uds_windows` 连. 套接字放在 `%TEMP%\acdev-<哈希>\keeper.sock`
    (`Machine.sockets`; 放 `%LOCALAPPDATA%` 下 connect 报 10022 WSAEINVAL); `%TEMP%` 本来只有这个用户能进, 但它只是个环境变量,
    所以这个目录也照 `run\tls` 一样用 `icacls` 只留当前用户 (连 AF_UNIX 套接字要对套接字文件有写权限, 文件继承目录的权限). Node 在 Windows 上把 `connect(path)`
    当命名管道, 连不了 AF_UNIX, 所以 JS 用的两个端点只能是 TCP.
  - 没选的两条路: QEMU 的命名管道 (`-chardev pipe`): `chardev/char-pipe.c` 的 `win_chr_pipe_init` 用 `CreateNamedPipe(…, MAXCONNECT=1, …, NULL)`
    只开一个实例、不设访问控制, 初始化时 `GetOverlappedResult(…, TRUE)` 阻塞到第一个客户端连上才往下走, 断开后不再 `ConnectNamedPipe`,
    acde 每条命令都要新连一次, 用不了. TLS 预共享密钥 (`tls-creds-psk`): Node 能连, 但 Bun 1.4.4 的 `tls.connect` 不认 `pskCallback`
    (TLS 1.2 报 `NO_CIPHERS_AVAILABLE`), 而 acde 也跑在 Bun 上. 客户端证书两边都支持 (实测 Node 26、Bun 1.4.4 对 QEMU 11.1.4).
  - QEMU 要带 GnuTLS: Windows 上 `start` 先看 `qemu-system -object help` 里有没有 `tls-creds-x509`, 没有就说明原因退出.
  - 〔未核实〕Windows 上的 QEMU 构建 (weilnetz、MSYS2) 是否都带 GnuTLS; `icacls` / `whoami` 的实际输出; 看守进程重起 QEMU 时同一端口能否马上
    再监听 (QEMU 在 Windows 上不设 `SO_REUSEADDR`, 端口有 `TIME_WAIT` 连接时); `uds_windows` 连 QEMU 的 AF_UNIX 套接字.
- 装进客户机的 acdevd 是 acdev-vm 的客户机构建 (静态 musl), 任何宿主都能交叉编出、但跑不了它; acde 从文件里读它的版本行核对 (和宿主 acdev-vm
  同版本), 装进客户机后再问一次 acdevd 的版本 (所有平台), 见 `docs/agents/acdev-vm.md`.
- `push` 的权限位: 别的平台按宿主文件有没有执行位定 755 或 644; Windows 的文件没有执行位 (Node 22.20 在 Windows 上 `stat` 出的 `mode` 连 `.exe` 都是 666),
  照它推进去的一律是 644, Linux 程序跑不起来. 所以 Windows 上看内容: 开头是 ELF 魔数 (`\x7fELF`) 或 `#!` 的给 755, 其余 644
  (`Devd.runnable`, `src/vm/devd.ts`).
- 没有 9p: `--share` 直接报错, 用 `acde vm push`. 没有 acdevtool view: `--viewer`、`--headless --outputs N` 报错.
- `fetch` 不建 `latest.qcow2` 符号链接 (Windows 上要管理员或开发者模式), 最新镜像的名字写在 `images/latest` (所有平台都写).

### CPU 特性

客户机内核按 x86-64-v3 编 (默认 `v3`: AVX2、BMI2 等). `start` 在客户机就绪后读 `/proc/cpuinfo`, 缺
`avx avx2 bmi1 bmi2 f16c fma abm movbe xsave` 中任何一个就报错. WHPX 的情况 (读 QEMU 8.2.2 `target/i386/whpx/whpx-all.c`):
- QEMU 的 `host` CPU 型号只在 KVM、HVF 下注册, WHPX 用不了 `-cpu host`, 所以用 `-cpu max`;
- WHPX 只把 CPUID 的少数几个叶子 (1、0x80000001 和 VMware 的两个) 交给 QEMU 按它的 CPU 型号回答, 其余 (含 AVX2、BMI 所在的叶子 7)
  由 Hyper-V 按宿主 CPU 回答 (那里的注释: "WHPX doesn't support setting CPUID values in the hypervisor once the partition has been setup").
  所以 AVX2 等取决于宿主 CPU 和 Hyper-V; `-cpu max` 保证叶子 1 里的 AVX、FMA、F16C、MOVBE、XSAVE 报上去. 实际够不够〔未核实〕, 要在
  Windows 上跑一次看 `start` 的检查.
- 内核在特性不够时可能根本起不来 (还没到能读 `/proc/cpuinfo`), 那时 `start` 只会等到超时; 看 `logs/serial.log` (先 `acde vm console`).

### 过渡: WSL2 里用 KVM

Windows 11 上 WSL2 默认开嵌套虚拟化 (`.wslconfig` 的 `nestedVirtualization`, 默认 `true`, 只在 Windows 11: 微软
https://learn.microsoft.com/en-us/windows/wsl/wsl-config ). 在 WSL2 的 Linux 发行版里装 Linux 上的 acde 和 QEMU, 就是 Linux 路径
(KVM、vsock、9p 都有); 窗口经 WSLg 显示. 只是要装 WSL, Windows 10 上没有嵌套虚拟化.

WSLg 上的窗口: 带 3D 的 GTK 窗口 (`gtk,gl=on`) 在 Wayland 上走 GtkGLArea, WSLg 的 EGL (d3d12) 没有 DMABUF,
QEMU 日志里是 `GtkGLArea console lacks DMABUF support`, 画面交不出去, 窗口在 WSLg 上根本不出现. 改走 X11 (gtk-egl) 后窗口出来了,
可拉大窗口后多出来的那块一直是黑的: 客户机已经按新尺寸画好 (客户机里截图完整), 是 gtk-egl 没把新尺寸的画面画上去 (不带 3D 加 X11 就不黑). 所以在 WSL 里 (有 `WSL_DISTRO_NAME` 和 `DISPLAY`): GTK 窗口默认不带 3D (`glChoice` 说一句; 明说 `--3d virgl` 仍然开, 自己承担发黑),
并且 GTK 窗口不论带不带 3D 都给 QEMU 设 `GDK_BACKEND=x11` (在 Wayland 上不带 3D 的窗口 xdotool 找不到, 也拉不动); 已经设了 `GDK_BACKEND` 时照用户的.
单屏的默认窗口是 SDL, 带 3D, 不受影响.
让人亲眼看到客户机窗口的起法: 在 WSL 的终端里 (要有 `DISPLAY`, `echo $DISPLAY` 应为 `:0`): 单屏 `acde vm start` (SDL 加 3D);
两个显示器 `acde vm start --gtk --outputs 2` (GTK, 不带 3D), 窗口里每个显示器一个标签页.

## macOS (HVF)

Intel Mac 跑 x86_64 客户机 (和 Linux、Windows 同一份镜像); Apple 芯片只能跑 aarch64 客户机, 见下面
「aarch64 客户机」.

- QEMU: `brew install qemu` (Homebrew 在 Apple 芯片上装到 `/opt/homebrew`, 在 Intel 上装到 `/usr/local`, `qemuDirs` 两处都找), 或 MacPorts.
  Homebrew 的配方 (`Formula/q/qemu.rb`) 开了 `--enable-cocoa`、`--enable-virtfs`, 关了 GTK 和 SDL; Apple 芯片上的 HVF 要 macOS 15 的 SDK
  (`--disable-hvf if … MacOS.version <= :sonoma`), 和 Intel 无关. QEMU 自己只支持最新的 macOS 和上一版两年 (https://www.qemu.org/download/ ).
- 加速: `-accel hvf -cpu host` (QEMU 的 `host` 型号在 HVF 下注册). 起不来 (比如 `sysctl kern.hv_support` 是 0) 时说原因、退回 TCG.
  QEMU 要带 `com.apple.security.hypervisor` 权利 (苹果 Hypervisor 文档); Homebrew 的 QEMU 编的时候 QEMU 的构建会签上〔未核实〕.
- 窗口: Homebrew 的 QEMU 没有 GTK, 所以 macOS 上 QEMU 自己的窗口是 `-display cocoa`; 3D (virgl) 只在 Linux 上有, macOS 上自动不开.
  `--viewer` 和 `--headless --outputs N` 要 acdevtool view, 目前只有 Linux.
- 调试通道默认走 `127.0.0.1` 的 TCP 端口转发加密钥 (`hostfwd=unix` 要较新的 QEMU, 见「调试通道」); QMP 和 guest agent 照旧是 `run/` 下的
  Unix 套接字 (macOS 的 Unix 套接字路径上限 104 字节, `--vm-dir` 别放太深〔推论〕). 9p `--share` 可用.
- QEMU 用分离的子进程起 (macOS 没有 `setsid` 命令, 用 Node 的 `detached`).
- acdevd 同 Windows: `--guest` 给客户机构建, 或装好的 `@dopame/acdev-vm-guest`.

## aarch64 客户机

宿主是 arm64 (Apple 芯片的 Mac、arm64 的 Linux 或 Windows) 时客户机是 aarch64, 也可以用 `start` / `fetch` 的 `--arch x86_64|aarch64` 指定
(比如在 x86 Linux 上用 TCG 慢速跑 aarch64 镜像来验证镜像本身). `start` 把用的架构写进虚拟机目录的 `arch` 文件 (不在 `run/`, 停了也留着):
一个目录装一个客户机, 覆盖盘和 UEFI 变量都是那个架构的, 所以之后的命令 (`status`、`provision` 选客户机构建、`fetch`) 和不带 `--arch` 的
`start` 都按它; 不这样的话, 在 Apple 芯片上 `start --arch x86_64` 之后再光 `start` 会换成 aarch64 镜像, 而覆盖盘的底盘一变就重建, 客户机里的改动
全没了. `Machine.guest` 依次取 `--arch`、`arch` 文件、宿主自己的 (`nativeGuest`), `archFrom` / `archLine` 让 `status` 说是哪一个.
和 x86_64 的差别都在 `src/vm/host.ts` (`guestOf`、`guestDevices`、
`SYSTEM_FIRMWARE`):

- QEMU 是 `qemu-system-aarch64`; 机器 `-machine virt,gic-version=…`: KVM 下 `host`, 其余 `max` (os 仓 `image/from-iso.sh` 装 aarch64 盘时用
  `virt,gic-version=max`); CPU: KVM、HVF 用 `host`, WHPX 也用 `host` (QEMU 文档 `whpx.rst` 的 arm64 例子), TCG 用 `max`.
- 固件: Debian / Ubuntu 的 `qemu-efi-aarch64` (`/usr/share/AAVMF/AAVMF_CODE.fd`、`AAVMF_VARS.fd`)、Arch 的 `edk2-aarch64`
  (`/usr/share/edk2/aarch64/QEMU_CODE.fd`、`QEMU_VARS.fd`)、Fedora 的 `QEMU_EFI-pflash.raw`, 再退到 QEMU 自带的 `edk2-aarch64-code.fd` 加
  `edk2-arm-vars.fd` (Homebrew 在 `share/qemu` 下). 两块 pflash 的写法和 x86_64 一样〔Debian、Arch 的文件名照各自的包, 未逐一核实〕.
- 显卡: virt 上没有 VGA, 用 `virtio-gpu-pci` (带 3D 时, 也就是默认, `virtio-gpu-gl-pci`), 同样带 `id=gpu0` 和 `max_outputs=N`; QEMU 文档 `whpx.rst`:
  对非 Windows 客户机, `virtio-gpu-pci` 比 `ramfb` 能做得多.
- 串口是 PL011, 客户机里叫 `ttyAMA0`: `acde vm console` 写 `console=ttyAMA0,115200`.
- 其余设备 (virtio 盘、网卡、键盘、平板、virtio-serial 的 guest agent、两个 PCIe 根端口、`-fw_cfg` 的密钥、Linux 宿主上的
  `vhost-vsock-pci`) 写法不变: virt 也有 `pcie.0`; fw_cfg 在 virt 上走 MMIO, 客户机的 `qemu_fw_cfg` 驱动从设备树或 ACPI 找到它,
  `/sys/firmware/qemu_fw_cfg/by_name/…` 路径一样〔推论, 未在 aarch64 客户机上看过〕.
- CPU 特性检查只对 x86_64 做.
- acdevd 要 aarch64 的: 客户机构建按客户机架构取 (`@dopame/acdev-vm-guest` 的 `bin/acdev-vm-aarch64`, 或 `--guest` 给
  `--target aarch64-unknown-linux-musl` 编出的), 目标不对 acde 在起 QEMU 之前就拒绝.
- 镜像: `fetch` 读 `--dist` (缺省 `Machine.DIST`) 下的 `latest-qcow2-aarch64` (x86_64 照旧是 `latest-qcow2`), 名字里要有 `aarch64`; 最新的名字记在
  `images/latest-aarch64`, 不建 `latest.qcow2`. `latest-qcow2-aarch64` 这个文件名是我们定的, 要和 os 维护者对齐〔os 仓还没有 aarch64 镜像〕.
- Apple 芯片上的 HVF 要 macOS 15 以上编的 QEMU (Homebrew 配方在 Sonoma 及更早关掉 arm64 的 HVF). 客户机内存超过 IPA 范围时的布局 (`highmem`)
  在 Apple 芯片上的行为〔未核实〕, 内存先用默认的 8G, 不行就 `start --memory 4G`.
