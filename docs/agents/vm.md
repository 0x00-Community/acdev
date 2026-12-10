# 客户机: QEMU 里跑 Dopame OS (`acde vm`)

> 命令行的路径相对 `npm/`, 其余相对仓库根。

`acde vm` 在 QEMU 里起一台 Dopame OS 客户机 (Linux 上用 KVM, Windows 上 WHPX, macOS 上 HVF, 都没有时退回 TCP), 把宿主上编好的程序送进去跑, 截图、读日志、
经客户机守护进程 acdevd 执行命令. 实现在命令行 `src/vm/`: `machine.ts` (目录、镜像、覆盖盘、起停; 对外的入口 `Machine`)、`qemu/` (`args.ts` 拼 QEMU 命令行、`display.ts` 选窗口、`stop.ts` 关机的四级、`viewer.ts` 开关 acdevtool view)、`devices/` (模拟硬件、3D、U 盘)、`guesttools/devd.ts` (把 acdevd 装进客户机)、`channel.ts`
(QMP 和 QEMU guest agent 的按行 JSON 协议)、`command.ts` (`acde vm` 的子命令). 仓库根的 `scripts/vm.sh` 只是从检出跑 `acde vm` 的入口
(`scripts/vm.sh logs` 跟着看串口日志; 目录默认是仓库里的 `.vm/`). acdevd 见 [devd.md](devd.md).

## 分篇

| 文件 | 内容 |
| --- | --- |
| [vm/host.md](vm/host.md) | 客户机: 宿主要什么、各平台的差别 |
| [vm/image.md](vm/image.md) | 客户机: 目录、镜像与 provision |
| [vm/guest-tools.md](vm/guest-tools.md) | 客户机工具包 acdev-guest-tools |
| [vm/hardware.md](vm/hardware.md) | 客户机: 模拟硬件 |
| [vm/compositor.md](vm/compositor.md) | 客户机: 把合成器和测试客户端放进去跑 |

## 命令

```sh
acde vm fetch                                  # 下载并校验最新镜像
acde vm start                                  # 后台起客户机, 开一个窗口, 等到 guest agent 和 acdevd 应答 (--wait 秒, 默认 300; 0 不等)
acde vm start --headless --share ~/acompositor/target/release
acde vm start --viewer                         # 画面在 acdev 自己的窗口 (acdevtool view, QEMU 的 D-Bus 显示, 见 docs/agents/viewer.md)
acde vm start --gtk                            # Linux 上换成 QEMU 的 gtk 窗口 (默认是 SDL); 客户机先按开窗时的小窗口起
acde vm view                                   # 关掉之后再开一个 acdevtool view; acde vm view --close 关掉它, 客户机照跑
acde vm keep                                   # 再开看守进程 (start 已开; 被杀或关掉之后); acde vm keep --close 关掉 (WHPX 下拒绝)
acde vm start --outputs 2                      # 两个显示输出 (多屏验收), QEMU 窗口里每个输出一个标签页
acde vm screenshot second.png --output 1       # 取第二个输出
acde vm status                                 # 目录、镜像、架构 (和它从哪来)、KVM、客户机在跑 / 重启中 / 没在跑、是否就绪、看守进程和 viewer 开没开、3D 走哪条路和原因
acde vm run -- 'uname -a; systemctl is-active greetd'   # 退出码就是客户机里命令的退出码
acde vm shell                                  # 交互终端 (root 的登录 shell); acde vm shell -- htop 只开一个程序
acde vm logs 1234 --follow --grep error         # 跟着看 run --detach 那个进程组的输出, 只留含 error 的行
acde vm push target/release/acompositor             # 拷进客户机 /opt/acdev/acompositor (目录也行: 打 tar 过去再解开); 可执行 755, 其余 644 (Windows 上按内容: ELF 和 #! 脚本是 755)
acde vm pull /tmp/shots ./shots               # 从客户机拉回文件或目录 (只留读写执行位); LOCAL 是已有目录时放进 LOCAL/<名字>
acde vm mount                                  # 把 --share 的目录经 9p 挂到客户机 /mnt/acdev
acde vm screenshot shot.png                    # QMP screendump, 无窗口也行; 带 3D (窗口里默认) 时截不出, 用 acde screen --session vm -o shot.png 或 --3d auto (默认) 的 --headless
acde vm console                                # 客户机内核日志从下次启动起进串口
acde vm login                                  # 在登录页登录 tester (密码 --password, 缺省 dopame-dev); acde vm login qa 换用户
acde vm smoke                                  # 冒烟: 登录页回答 → 登录 → 桌面就绪 → 每个页面都回答, 失败留证
acde vm stop                                   # 让客户机自己关机 (acdevd → guest agent → ACPI), 都不行才杀掉 QEMU
```

- `login [USER]` (`src/vm/guest.ts` `loginGuest`): 不按键登录. 密码 (`--password`, 缺省 `dopame-dev`) 经 acdevd 推成 `/run/acdev-login-<随机>`
  (0600, 不上命令行), 以 root 跑 `faillock --user USER --reset` 和 `acdes greeter login USER < 文件`, 再删文件. acdes 那条命令只在 `acde vm` 起的客户机里可用,
  交给正等着的登录页 (失败时再跑一次 `faillock --user USER --reset`, 不让自动登录的失败把账户锁住; greetd 的 PAM 一次错密码可能记不止一条), 最多等 30 s 到 logind 里有这个用户的会话 (acdes `docs/agents/packaging.md`「开发登录」). 退出码: 0 已登录 (本来就登录着也是 0), 1 密码错或没等到会话,
  2 用法错或不是开发客户机 (旧 acdes 没有这条命令也落在 2 或 127), 3 没有正等着的登录页; acde 把它们换成一句说明. `acde test --vm` 开头先登录一次: 1 照旧报错,
  2、3、127 只说一句、接着照常找会话.
- `smoke` (`src/vm/smoke/index.ts`): 几分钟内的冒烟检查, 依次: acdevd 回答 (最多 60 s) → 登录页 `greeter` 在 `webs` 里且 `eval 1` 回答 (最多 45 s) →
  `login` 登录 tester (回 1 时等 3 s 再试一次, 第二次成功算通过并注明是「客户机重启后第一次登录被拒」这个已知问题; 两次都被拒才失败) → 桌面页 `desktop` 不是 not answering 且
  `document.readyState` 为 `complete` (最多 60 s) → `webs` 里每个页面都不是 not answering, 并且 5 s 内回答 `eval 1`. 已经有人登录 (没有 `greeter`、有 `desktop`) 时登录页和登录两步记 skip,
  照常查桌面和页面. 查页面之前先等页面列表稳定 (同一组页面保持 3 s, 至多 20 s), 让登录后才起来的壁纸后台等页面也算进去. 每步一行 `ok|FAIL|skip 步骤 (秒): 说明` 打到标准输出
  (跳过的两步各一行), 最后一行是 `smoke passed in N s` 或 `smoke failed after N s`; 失败的那步之后不再往下, 自动留一份证 (`.acde/evidence`, 标签 `smoke-<步骤>`,
  带客户机日志、时间线和不回答页面的 `stuck/`), 留证目录打到标准错误, 退出 1; 全通过退出 0. 登录失败会计入 pam_faillock, `login` 每次失败后都把计数清掉 (见上), 所以 smoke 跑完不会把 tester 锁住.
- 登录页和锁屏页也能调试 : `--session vm` 连的是客户机屏幕上正显示的那个会话 (seat0 的活动会话, 规则见 `docs/agents/devd.md` 的隧道),
  没人登录时就是 greetd 起的登录页会话 (用户 greeter). acdes 在开发客户机的登录页会话里也开调试通道, 登录页的页面名是 `greeter` (也认 `desktop`),
  所以登录之前 `acde webs / inspect / act / screen --session vm` 照常可用: `act` 点账户、给密码框 `settext`、按 Enter 就登录了, 那一步回
  `key on w0.N: the page closed` (登录页会话随即结束, acdes 把还在等的 act 当作页面已关回答), 之后的命令自动连到新登录的用户会话.
  锁屏页在用户会话里, 页面名 `lock`: 锁着时不带 `--window` 的 `inspect` 看的就是锁屏页 (acdes 修好之前打出 `[native] (empty)`), 在密码框 `settext` 再按 Enter 解锁.
  不按键、直接登录照旧用 `acde vm login`. 要连的会话不在屏幕上时 (例如切换用户后留在后台的会话) 先把它切到前台 (`loginctl activate`), 没有另给选择会话的参数.
- `acde vm stop` (`Machine.stop` / `shutdown` (`qemu/stop.ts`)) 按四级依次退, 输出写明是哪一级关掉的, 一眼看出是不是退到了强杀:
  1. acdevd 在场 (先 `version` 探一下) 时经它以 root 跑 `systemctl poweroff --check-inhibitors=no`: 不让会话里的抑制锁拦住, 也不经桌面
     (Dopame 的电源键默认是「问我要做什么」, 只按 ACPI 电源键时客户机只弹出询问, 要等满 60 s 再杀). 关机会把 acdevd 自己停掉,
     所以连接断开、拿不到退出码都算已发出; 退出码不是 0 才算失败. 之后等 QEMU 进程退出, 最多 30 s.
     30 s 到了还没关掉 (多半是某个单元停不下来, systemd 默认会等它 90 s) 就先留诊断再退下一级: 经 guest agent 跑
     `systemctl list-jobs --no-pager` 和 `journalctl -b -n 80 --no-pager -o short-monotonic`, 输出打到 stderr 并写进
     `<vm 目录>/logs/stop-<时间>.log`, 路径另起一行说出来; guest agent 不回应时说一句就跳过.
  2. acdevd 不在场或跑失败时, guest agent 的 `guest-shutdown` (`mode: powerdown`; 成功时它不回答, 发完就关连接), 同样最多等 30 s.
  3. 再不行发 QMP `system_powerdown` (ACPI 电源键), 等 10 s.
  4. 最后给 QEMU 发 SIGTERM, 5 s 后还在就 SIGKILL (Windows 上都是 TerminateProcess).

  每一级的「发出」本身最多等 15 s (`Machine.ASK_SECONDS`): 客户机卡住时 (如重启卡在关机或固件里) acdevd 或 guest agent 的连接可能永远不回, 等不到就当这一级没发出, 退下一级, 所以 `vm stop` 总能在约两分钟内停掉一个卡住的客户机.

- 设备: q35、virtio-blk 系统盘、`virtio-vga` (客户机用 CPU 软件渲染, 不用 Mesa; 以后由 detour 做虚拟显卡转发.
  默认是带 GL 的 `virtio-vga-gl` 即 virgl, 宿主能开时再加 venus (客户机里的 Vulkan), 见 [vm/host.md](vm/host.md) 里转发方式、3D 和 venus 三条; `--3d off` 换回 `virtio-vga`)、`virtio-keyboard-pci`、`virtio-tablet-pci`
  (绝对坐标, 指针跟着宿主鼠标)、virtio-net (用户态网络)、guest agent 的 virtio-serial 通道、`-virtfs` (有 `--share` 时).
  CPU 和内存是 `start --cpus` (缺省 4)、`--memory` (缺省 8G). QEMU 经 `setsid` 起在后台, 不随 `acde` 退出.
- 客户机碰不到宿主的本机回环: QEMU 用户态网络里客户机的 `10.0.2.2` (IPv6 `fec0::2`) 就是宿主的 `127.0.0.1` (`::1`), `-netdev user` 关不掉,
  被测应用经 acdes-proxy 就能连上用户本机只监听回环的服务. 所以客户机给 `OUTPUT` 加 `-d 10.0.2.2/32` 和 `-d fec0::2/128` 的新建连接 `REJECT`
  (iptables / ip6tables, 已有就不再加; 没有 iptables 的客户机不动; `src/vm/guesttools/index.ts` `HOST_LOOPBACK`): acdevd 的 systemd 单元 (`devdUnit`) 每次起
  acdevd 之前 (`ExecStartPre`, 失败不拦它) 加一遍, 所以客户机重启后规则还在 (规则只在内存里, 不写盘); `vm start` 装 acdevd 时 (`installDevd`) 也当场加一遍,
  加不上只打一行 warning, 不让 start 失败. 副作用: 客户机 `ping 10.0.2.2` 也不通了 (ICMP 也是新建的连接, 一样被拒), 要看网关在不在, 改看上网和 DNS. acdev 的客户机总在 QEMU 用户态网络上, 不再先看地址是不是 `10.0.2.15` (开机时网络可能还没配好, 那样就会漏加). acdev 自己不需要这种连接: 调试通道经 hostfwd 进来, 它的回包是已建立的连接;
  上网和 DNS (`10.0.2.3`) 不受影响. 装镜像用的虚拟机 (`image/install.ts`) 不跑应用, 不加.
  原来让客户机经 `10.0.2.2:<端口>` 借宿主本机代理上网的, 改为让宿主的代理监听局域网地址 (不只 `127.0.0.1`), 客户机连宿主的局域网 IP: 规则只拦
  `10.0.2.2` 和 `fec0::2`, 经用户态网络的地址转换连局域网地址照常能通; 代表代理会对局域网开放, 按需在宿主防火墙上限制来源. 不推荐的退路是每次启动后
  `acde vm run -- iptables -D OUTPUT -d 10.0.2.2/32 -m conntrack --ctstate NEW -j REJECT` 撤掉规则, 这等于关掉这层防护.
- TPM (`start --tpm`, `src/vm/devices/tpm.ts`): 只在 Linux 宿主上; 别的平台和找不到 `swtpm` 时 `refuse` 直接报错 (带各发行版的装法), 不悄悄去掉.
  每次起 QEMU 前 (`#bootOnce`) 先起 `swtpm socket --tpm2 --tpmstate dir=<vm 目录>/tpm --ctrl type=unixio,path=<套接字目录>/swtpm.sock --terminate`
  (分离运行, pid 在 `run/swtpm.pid`, 日志 `logs/swtpm.log`), 等它的套接字出现 (5 s), QEMU 再加 `-chardev socket` + `-tpmdev emulator` +
  `-device tpm-tis` (aarch64 是 `tpm-tis-device`; `qemu/args.ts`), UEFI (OVMF) 会测量启动, systemd 认得出 `/dev/tpmrm0`. `--terminate` 让 swtpm 在 QEMU 断开时自己退出,
  所以 `stop`、客户机自己关机、`abandon` 都会带走它; QEMU 没起来时立刻停掉它, 下一次起之前也先停掉留下的那个.
  状态目录 `tpm/` 留在 vm 目录里, 重启客户机或下一次 `start --tpm` 用的是同一个 TPM; `--fresh` 换覆盖盘时一并删掉 (同 `vars.fd`).
  Linux 上客户机重启在 QEMU 进程内完成 (只有 WHPX 靠看守进程重起 QEMU), swtpm 不受影响.
- guest agent 的套接字一次只接一个客户端: `GuestAgent.open` 先发 `guest-sync` 跳过前一个客户端留下的输出, 等不到就关掉连接, 不然后来的都连不上.
- `start` 等 guest agent 时 (`--wait` 秒, 默认 300; `Machine.ready` → `GuestAgent.ping`):
  先说一句在等什么 (哪个套接字、多久、每 15 s 一行), 之后每 15 s (`WAIT_EVERY`) 打一行: 已经等了多久、超时多少、上一次连接为什么不行、串口日志在哪.
  每次没连上都查一下 QEMU 还在不在 (`run/qemu.pid` 和进程), 不在了就马上报错, 指向 `logs/qemu.log` 和 `serial.log`, 不再等满超时.
  超时后客户机照样跑着, 话里给出下一步: 看 `serial.log` (默认只有固件和引导器的输出, `acde vm console` 之后才有内核的) 和 `qemu.log`,
  再 `acde vm status`、`acde vm wait` 接着等或 `acde vm stop`. `vm wait` 用同一套进度行和超时说明.
- 等不到 guest agent 的几种情形, 从代码看: 每次尝试都要新起一个连接 (unix 套接字, Windows 上是 127.0.0.1 的端口) 发 `guest-sync`, 5 s 内没回就关掉,
  隔 2 s 再试, 客户机里的 agent 起来之前一直这样. (1) 客户机本身起得慢: WHPX 比 KVM 慢, 第一次启动还要过 UEFI 和首次开机的初始化, 起不来
  退回 TCG 时更慢 (`start` 会说); (2) 连接本身报错 (如端口被占): 进度行里的“上一次为什么不行”会把它说出来; (3) QEMU 中途退了 (比如 WHPX 出错): 马上报. 是哪一种, 看进度行或 `qemu.log`.
- 等待时按 Ctrl-C: 只停下等待, 不杀 QEMU (`start` 的 SIGINT 处理, 退出码 130), 说一句 `qemu (pid N) keeps running` 并指向 `acde vm wait`、
  `acde vm status`、`acde vm stop`; 之后的命令照 `run/qemu.pid` 认出它. 只有 `start` 自己出错 (不是中断) 时才收掉 QEMU. QEMU 以分离进程起
  (Windows 上 `DETACHED_PROCESS`, 没有控制台), 收不到控制台的 Ctrl-C.
- 生命周期 (规范 #17 第 2 节): 虚拟机 (QEMU) 活得最长; 看守进程、桌面 (`acdevtool view`)、调试器是它的平级, 谁也不是谁的父进程,
  谁结束都不影响虚拟机. `#boot` 自己分离地起 QEMU (`spawnDetached`: unix 上 `setsid`, Windows 上 `DETACHED_PROCESS`), 不经看守进程;
  `start` 退出后 QEMU 不挂在任何 acde 或 acdev-vm 进程下面. 虚拟机在不在只看 `run/qemu.pid` (QEMU 自己的 `-pidfile`).
- 看守进程是 `acdev-vm keep` (Rust, [acdev-vm.md](acdev-vm.md)「看守进程」), JS 这边是 `npm/src/vm/keeper.ts` 的 `Keeper`:
  每次 `#boot` 把 QEMU 的命令行、额外环境变量 (`qemuEnv`, 只有 WSLg 下的 `GDK_BACKEND`)、`run` 目录、`logs/qemu.log`
  和看守进程的 QMP 端点写进 `run/keep.json` (`Keeper.write`). 每台客户机都开着看守进程的第二个 QMP (`keeper.sock`), 所以随时能开一个.
  `start` 在 QEMU 起来后 (退回 TCG 的话按最后用的加速器) 在每个平台都开看守进程 (规范的表: 看守进程由 `acde vm start` 起; #25 的验收
  「start 经 acdev-vm 起虚拟机」): `Keeper.open` 分离地起 `acdev-vm keep run/keep.json`, 输出追加到 `logs/keeper.log`, 等它自己写出
  `run/keeper.pid` (10 s). 只有 WHPX 必需它 (`Keeper.needed`): 起不来就收掉 QEMU 并报 keeper.log 的最后几行; KVM / HVF / TCG 下 QEMU
  自己处理重启, 看守进程只记 QEMU 的事件, 起不来只说一句, 客户机照跑.
- 三个平级各自开关 (#25): `acde vm keep` 开看守进程 (客户机没在跑就报没在跑, 已经开着就说 pid), `acde vm keep --close` 关掉 (SIGTERM,
  等它退出, 删掉 `keeper.pid`; WHPX 下客户机在跑或在重启时拒绝, 因为没有它重启就会结束 QEMU); `acde vm view` / `acde vm view --close`
  开关 viewer (`Viewer.close`: SIGTERM、等它退出、删掉 `viewer.pid`); 调试器 `acde vm dev` 是前台命令, 没有 pid 文件 (规范),
  Ctrl+C 或 SIGTERM 关它, `--close` 报这个说法. 关掉哪一个都不碰另外两个和 QEMU. `acde vm dev` 每秒看一次虚拟机 (`Machine.state`:
  `running` / `restarting` / `ended`): 结束了就说「the VM ended」退出; 在重启就等, 新 QEMU 起来后等 acdevd 应答, 再构建、推送、运行一遍
  (新 QEMU 里原来的程序已经没了).
- 重启: WHPX 带 `-action reboot=shutdown`, 客户机重启时 QEMU 发 `SHUTDOWN guest-reset` 后退出, 看守进程收到这个事件就写 `run/restarting`
  (内容是它的 pid; 赶在 QEMU 删掉 `qemu.pid` 之前), QEMU 退出后用同一条命令行分离地起 QEMU, 新 QEMU 写出 pid 后删掉标记. 间隙里 `Keeper.restarting()` 给出看守进程的 pid
  (标记里的进程死了就当没有), `running()` 报「is restarting … the keeper (pid N) starts QEMU again」而不是「没在跑」, `status` 写
  `guest: restarting`, `ready` / `wait` 接着等 (QEMU 没了且不在重启才算结束), `stop` 先等新 QEMU 写出 pid 且 QMP 能答 (`RESTART_SECONDS`, 60 s) 再照常关, 关完的判定是 `qemu.pid` 没了且不在重启
  (否则关机撞上重启会误报已关), 最后的 SIGTERM / SIGKILL 发给当时的 QEMU,
  `start` 拒绝. 串口的 chardev 带 `append=on`, 重启后接着写 `serial.log` (`#boot` 每次启动前清空它). 为什么要看守进程见
  [vm/host.md](vm/host.md) 硬件加速一条.
- `stop` 不碰看守进程: 客户机关机 (`SHUTDOWN` 原因不是 `guest-reset`) 或 QEMU 被杀, 看守进程自己记一行「the VM ended」退出并删掉
  `keeper.pid`. `start` 时上一台的看守进程还活着就拒绝 (只在 QEMU 刚退的一瞬间可能), 然后清掉 `keeper.pid`、`restarting`、`keep.json`.
  `status` 多一行 `keeper:` (开着时的 pid 和日志; WHPX 下没开时说重启会结束 QEMU); `--viewer` 起的客户机再多一行 `viewer:`
  (`run/viewer.pid`, 见 [viewer.md](viewer.md)). 虚拟机结束时 viewer 也自己退出.
- QMP、guest agent、看守进程的 QMP 三个端点每次 `start` 选好记在 `run/endpoints.json` (`Machine.newEndpoints`、`endpoints()`), 之后的命令照它连 (`Channel.open`
  接受 `{kind: 'unix', path}` 或 `{kind: 'tls', port, dir}`): unix 上是套接字目录 (`Machine.sockets`) 里的 `qmp.sock`、`qga.sock`、`keeper.sock`;
  Windows 上 QMP 和 guest agent 是两个空闲的 `127.0.0.1` 端口, 带双向验证的 TLS (证书在 `run/tls/`, `tls.ts`), 看守进程的 QMP 仍是
  套接字目录里的 `keeper.sock`. 文件不在时 unix 上按默认套接字路径, Windows 上报「no guest was started from …」. TLS 握手不过 (对面不是这台
  客户机的 QEMU) 报 `NotThisVm`, 不再重试; QEMU 因端口被占起不来就换一组端口重起 (最多 3 次). 为什么见 [vm/host.md](vm/host.md) Windows 一节.
- 上次留下的套接字: 逐个 `unlink` (`host.ts` `clearSockets`), 删不掉就换一个新的套接字目录 `acdev-<哈希>-<随机>` 并记在 `run/sockets`,
  这次启动和之后的命令都从那里找; 下次 `start` 先忘掉这条记录, 再试默认目录. Windows 上套接字目录在 `%TEMP%` 下, 只放 `keeper.sock`.
- 串口里默认只有固件和 systemd-boot 的输出: 装好的系统是静默启动 (`quiet loglevel=3`, 没有 `console=ttyS0`). `console` 在客户机启动项命令行
  末尾加 `console=tty0 console=ttyS0,115200 loglevel=6` (写在覆盖盘里, 重复跑不叠加).
- 调试通道: `start` 按平台选传输, 记在 `run/link.json`, 之后的命令照它连. Linux 用 vsock (`vhost-vsock-pci`);
  Windows、macOS 的 QEMU 没有 vsock, 改用用户态网络的端口转发 (`hostfwd=tcp:…`), 把 `127.0.0.1` 上一个空闲端口转到客户机 acdevd 的
  TCP 端口 5252, 靠握手密钥挡住本机别的进程 (macOS 和 Windows 一样默认走 TCP). 转发时不加 vsock 设备.
  `start --transport vsock|unix|tcp` 强制选一种 (Linux 上用来验证转发). 每次 `start` 生成一个密钥写到
  `run/key` (只有自己能读), 经 `-fw_cfg name=opt/acdev/key,file=run/key` 交给客户机; 每条连接先发它 (见 `docs/agents/devd.md`「传输与密钥」).
- `unix` 只在显式设了时用: 转到 `run/devd.sock` (`hostfwd=unix:…`, 文件权限另挡一层), 条件是
  - QEMU 带这个功能: 2025-08 写成、2025-10-05 合入主线 (QEMU 提交 6d10e021318b, "Add a feature for mapping a host unix socket to a
    guest tcp socket"), 第一个带它的发行版大概是 10.2 (未核实); 不支持时 QEMU 起不来, 报 `Invalid host forwarding rule 'unix:…' (Bad
    protocol name)` (Ubuntu 24.04 的 QEMU 8.2.2 实测);
  - libslirp 4.7.0 或更新 (同一提交里的 `SLIRP_CHECK_VERSION(4, 7, 0)`), 而且不是 Windows 宿主 (`!defined(WIN32)`);
  - 套接字路径里没有 `-`: 转发规则按第一个 `-` 切开宿主一侧和客户机一侧, 直到 2026-06-12 合入的提交 2ec80ad92840 ("net/slirp: allow
    hostfwd socket paths with dashes") 才改成按最后一个切, 哪个发行版起带它未核实. `--vm-dir` 的路径里有 `-` 时 (如测试的临时目录)
    要用更新的 QEMU.
  出处: https://github.com/qemu/qemu/commit/6d10e021318b16e3e90f98b7b2fa187826e26c0a ,
  https://github.com/qemu/qemu/commit/2ec80ad92840df9750e9ad5beed494cb0b202ba9 .
  `status` 写出走的是哪种.
- 多个显示输出: `--outputs N` (1–16, 默认 1) 给显卡加 `max_outputs=N` (`virtio-vga` / `virtio-vga-gl` 的属性, 默认 1; 上限是 QEMU 的
  `VIRTIO_GPU_MAX_SCANOUTS` 16, 本机 QEMU 8.2.2 的 `-device virtio-vga,help` 核对过). 显卡固定 `id=gpu0`, 截图 `--output K` 就是 QMP
  `screendump` 的 `device: "gpu0", head: K` (`head` 必须和 `device` 一起给, QEMU `qapi/ui.json`).
  - 第 1 个以后的输出要有显示前端"接上"才算连接: QEMU 8.2.2 的 virtio-gpu 起来时只打开第 0 个输出 (`hw/display/virtio-gpu-base.c`
    `enabled_output_bitmask = 1`), 其余要等前端经 `dpy_set_ui_info` 报一个非零大小 (`virtio_gpu_ui_info`). GTK 窗口为每个输出建一个标签页
    并报大小, 所以都连上; `-display none` 不报, 第二个输出一直是 disconnected (实测).
  - 所以 `--headless --outputs N` (N ≥ 2) 不用 `-display none`, 改用 `-display dbus,p2p=yes` (不开窗口), 起来后 acde 跑一次
    `acdevtool view --qmp … --outputs N`: 经 D-Bus 对 `Console_1`…`Console_{N-1}` 调 `SetUIInfo` (1280×800, 依次向右排), 就是 GTK 做的那件事
    (`ui/dbus-console.c` `dbus_console_set_ui_info` → `dpy_set_ui_info`), 然后退出; 打开的状态留在显卡里. 要 acdevtool view (同 `--viewer`).
    `egl-headless` 不报大小 (`ui/egl-headless.c` 不调 `dpy_set_ui_info`), 不能用.
  - `--vnc` 和 `--viewer` 只显示第一个输出 (VNC 服务端绑一个控制台〔未核实〕, acdevtool view 只接 `Console_0`), 和 `--outputs` 2 以上
    一起用时直接报错.
- 热插拔: q35 的根总线 `pcie.0` 不能热插拔 (`device_add` 报 `Bus 'pcie.0' does not support hotplugging`), 所以 `start` 预留两个
  PCIe 根端口 `rp1`、`rp2` (`chassis` / `slot` 11、12). 热插拔时 `device_add` 带 `bus=rp1` 或 `bus=rp2`, 一个端口挂一个设备.
- 设备守护进程: `start` 先查宿主 acdev-vm (`--acdev-vm`, 否则平台包; 路径记进 `run/acdev-vm`) 和要装进客户机的同版本客户机构建 (`--guest`, 否则
  `@dopame/acdev-vm-guest`; 从文件读版本行核对, 不对就在起 QEMU 之前报错; 见 `docs/agents/acdev-vm.md`). 客户机就绪后经 guest agent 核对 acdevd:
  acdev-guest-tools 装的 `/usr/bin/acdev-vm` 和这份客户机构建校验和相同时就用它 (若还留着下面这份引导用的, 删掉、`daemon-reload` 后重启 acdevd);
  否则装引导用的一份 (`/usr/local/bin/acdev-vm` 加 `/etc/systemd/system/acdevd.service`, `ExecStart=/usr/local/bin/acdev-vm devd`, 盖过包里的单元;
  `/etc` 只读时改放 `/run/systemd/system/acdevd.service.d/acde.conf` 换掉镜像单元的 `ExecStart`, 见 `acdev-vm.md`「客户机里」;
  校验和不同才拷, 单元或附加配置变了、或者新拷了程序才重启 acdevd; 顺手删掉旧客户机的 `/usr/local/bin/acdevd`), 因为 provision 本身要经 acdevd 推文件、跑脚本. 最后问 acdevd 的版本, 和客户机构建的
  版本不同 (例如旧的 acdev-guest-tools 包先答) 就报错, 修法是 `acde vm provision`.
  单元开机自启, 起之前 `modprobe qemu_fw_cfg`; 包旧了 (acde 升级后还没重新 provision) 时也是引导的那份顶上, 重新 provision 后包里的接回来; 等它在调试通道上应答 (见 `docs/agents/devd.md`). vsock 时 QEMU 带 `vhost-vsock-pci`, 客户机的 CID 由
  虚拟机目录 (`--vm-dir`) 的路径算出 (`Machine.cid()`, 3 起), 宿主要能读写 `/dev/vhost-vsock`. 宿主一侧经 `acdev-vm connect` 连 (记下的宿主 acdev-vm,
  见 `docs/agents/devd.md`).
- `run`、`push`、`pull`、`kill` 走调试通道: `run` 经 `/bin/sh -c` 跑, 输出边跑边转回, 退出码就是它的; `--detach` 放后台、打印进程组号, 输出写到客户机
  `/var/log/acdevd/<进程组号>.log`; `kill PID` (`--force` 用 SIGKILL) 停掉整个进程组; 在宿主上按 Ctrl+C 断开时, 前台运行的程序被结束.
- `shell` 在客户机里开一个伪终端 (pty): 本地终端切到原始模式, 按键原样送进去 (Ctrl+C 给客户机里的程序), 本地窗口改大小时跟着改,
  退出码就是 shell 的. 不带命令时是 root 在 `/etc/passwd` 里的登录 shell (`-l`); 标准输入不是终端时也能用, 读完时送一个 Ctrl+D.
- `logs [SOURCE]` 经 `run` 在客户机里跑 `journalctl` 或 `tail`: 不带时是整个日志 (journald), 数字是 `run --detach` 的进程组号
  (`/var/log/acdevd/<号>.log`), `/` 开头是客户机里的文件, 其余当 systemd 单元名 (`journalctl -u`). 先给最后 `--lines` 行 (默认 50),
  `--follow` 一直跟着, 按 Ctrl+C 断开时客户机里的 `tail` / `journalctl` 随之结束. `--grep` 是正则 (不分大小写), 在宿主上按整行过滤.
- `dev [DIR]` 是构建、推送、运行的一条龙 (实现在 `src/vm/loop.ts`): 在宿主上进 DIR (默认当前目录, 那里的 `rust-toolchain.toml` 照常生效) 用 `cargo build --profile <配置>` 编它的 Cargo 项目 (`--profile`, 默认: 项目有 `[profile.guest]` 时用这个快速配置, 否则 `release`; 见 `docs/agents/runtime-build.md`)
  (`--bin A,B` 只编这几个), 从 cargo 的 JSON 消息里取出可执行文件, 推到客户机 `/opt/acdev/bin/<名字>`, 把 `--run` 的命令 (默认第一个二进制;
  `/opt/acdev/bin` 加在 `PATH` 前面) 放后台跑, 用 `tail --pid` 把它的日志转到宿主的标准输出. 之后每秒看一遍 DIR 里文件的修改时间和大小
  (跳过 `target`、`.git`、`node_modules`; `CARGO_TARGET_DIR` 放在 DIR 里别的名字下会一直重编), 变了就重编: 编不过时旧程序接着跑,
  编过了就停掉旧的进程组、推送、再起. Ctrl+C (终端里 cargo 一起收到) 停掉程序后退出; 再按 Ctrl+C 不会跳过这一步.
- guest agent 只用来装 acdevd、`mount` 和 `console`.

## 测试

`test/emulator/guesthw.test.ts`: 三项模拟硬件的暂存、包与脚本的要点 (不起客户机).
`acde vm` 的测试按主题分成四个文件, 共用的假服务端、按脚本回答的假连接 (`Scripted`)、
帧的小工具和真实客户机的开关在 `test/vm/helpers.ts`; `bun test test/vm` 一起跑:
- `test/vm/channel.test.ts`: guest agent 和 QMP 的协议对着进程内的假服务端测 (同步跳过旧输出、执行与退出码、分块写、QMP 跳过事件); acdevd 协议的
  宿主一侧对着按脚本回答的假连接测 (分帧、run 的输出与退出码、push 的帧序列与权限位、错误、先发密钥), 套接字传输对着进程内的 Unix 套接字服务端测;
  `vm logs`、`vm dev`.
- `test/vm/qemu.test.ts`: QEMU 命令行的组成 (vsock 设备、端口转发、`-fw_cfg` 密钥、显示、`--viewer`); 不是 Linux 的宿主 (只测能在这里跑的部分); 模拟硬件.
- `test/vm/tls.test.ts`: 证书 (CA、服务端 SAN 127.0.0.1、用途、有效期, 换一台客户机的 CA 验不过)、`userOnly` 调 `whoami` / `icacls` 的参数、
  QEMU 参数、`portTaken`; 有 `qemu-system-x86_64` 时起一个 `-machine none` 的 QEMU 开两个 TLS 端点: acde 的客户端握手成功并读到 QMP 的问候,
  别的客户机的证书和明文的冒充者都马上报 `NotThisVm` (Bun 下跑, Node 下同一套也实测过). 这里只看问候、不发命令: Ubuntu 24.04 的 QEMU 8.2.2
  在 TLS 端点上收下命令 (trace 里有 `monitor_qmp_in_band_enqueue`) 却一直不答, 换 `openssl s_client` 也一样, 明文 TCP 照常答, 是这一版 QEMU 的问题,
  不在 acde; 实际用 TLS 的只有 Windows 上的 QEMU, Linux 上 QMP 走 Unix 套接字. `test/vm/channel.test.ts` 另有一个进程内的 TLS 服务端.
- `test/vm/keeper.test.ts`: 真的 `acdev-vm keep` (先 `cargo build --release`, 没有就跳过; 只在 unix) 对着 `test/fixtures/vm/fake-qemu.ts`
  (认 `-pidfile`、`-qmp unix:`, 按 `-plan reset,stay` 第一次在看守进程连上时发 `SHUTDOWN guest-reset` 退出, 第二次起来前等 `-delay` 毫秒):
  间隙里 `run/restarting`、`running()` 的说法, 新 QEMU 的 pid 不同、旧的已被收走, 杀掉看守进程后 QEMU 还在, 再开一个, 第二个被拒,
  `system_powerdown` 后看守进程自己退出并删掉 `keeper.pid`.
- `test/vm/provision.test.ts`: provision 的暂存与脚本.
- `test/vm/guest.test.ts`: `acde test --vm` 与客户机里的 DevTools 的宿主一侧、`vm stop`、往客户机会话里放文件, 和下面的真实客户机.
设了 `ACDEV_VM_TEST_IMAGE` (一个 qcow2), 有 QEMU 和 `/dev/kvm`, 且检出里编好了 acdev-vm 的宿主构建 (`crates/acdev-vm/target/release/acdev-vm`) 和
x86_64 客户机构建 (`crates/acdev-vm/target/x86_64-unknown-linux-musl/release/acdev-vm`, 见 `docs/agents/acdev-vm.md`「构建」) 时, 再在临时目录里起一台真实客户机 (`start --headless` 等到 acdevd
应答、`run` 的输出与退出码、`push`、`--detach` 加 `kill` 和日志、`status`、错的密钥被拒、`screenshot`、`stop`), 约 20 s.
加 `start --transport tcp` 再跑一遍就是端口转发 (`unix` 要满足上面的条件, QEMU 8.2.2 不行). 守护进程自己的进程内测试在
`crates/acdev-vm` (`cargo test`, Linux 上).

## 验证过的 (Ubuntu 24.04 的 WSL2, QEMU 8.2.2, OVMF 4M)

- `acde vm start --headless --share` 用 KVM 约 20 s 就绪 (登录页截图 1280×800); `run`、`mount`、`push` (文件和目录)、`screenshot`、`stop` 都通.
- acompositor (`--card /dev/dri/card1`, virtio_gpu) 和 `acompositor-test-client` 在客户机里跑起来, 认出 virtio 键盘和平板, 测试窗口画在屏幕中间;
  经 acdevd `push` 进 acompositor 和测试客户端, `run --detach` 跑起来 (日志里有 virtio_gpu
  和输入设备, 截图有测试窗口), `kill` 后进程都退出.

## 已知问题

- QEMU 8.2.2: 对 virtio 键盘执行 QMP `input-send-event` 时带上 `device` 参数, QEMU 会异常退出 (abort). 不带 `device` 时发给默认的输入设备.

## 还没有

- 直接引导内核 (`--kernel` / `--initrd` / `--append`).
