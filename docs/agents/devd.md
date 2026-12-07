# 客户机设备守护进程 acdevd (`acdev-vm devd`, `crates/acdev-vm/src/devd/`)

> 路径相对仓库根。

acdevd 是 VM 模拟程序 acdev-vm 的一个角色 (子命令 `devd`; 程序本身、构建、版本和 acde 怎样找它见 `docs/agents/acdev-vm.md`), 和 acdes 无关,
经 vsock 与宿主上的 acde 通信. 作用类似安卓的 adbd. 守护进程本身只用 std; 读密钥和问 logind 活动用户的部分 (`src/guest/`: `key`、`seat`) 和客户机代理
(`acdev-vm agent`, 见 `docs/agents/agent.md`) 共用.

- `acdev-vm devd [--port PORT] [--allow-socket PATTERN]...`: 在客户机里以 root 运行 (`acdevd.service`), 在 vsock 端口 (默认 5252, 任意 CID) 上听,
  每条连接一个线程, 一条连接做一件事. 有密钥时 (见下面「传输与密钥」) 同时在 TCP `0.0.0.0:PORT` 上听; 两个都听不了才退出.
- 装进客户机的是和宿主 acdev-vm 同版本的客户机构建 (`--guest`, 或 `@dopame/acdev-vm-guest` 包), acde 在起 QEMU 之前从文件里读它的版本行核对,
  装好后再问一次正在跑的 acdevd 的版本 (`V`), 不同就报错 (见 `docs/agents/acdev-vm.md`「acde 怎样找、查客户机构建」、`docs/agents/vm.md`).
  旧的 acdevd 会在第一帧报 `unknown request 'A'`, 所以不能装旧的进去.
- `acdev-vm connect CID [PORT]` (`src/connect.rs`): 在 Linux 宿主上把标准输入输出接到客户机 `CID` 的 acdevd. 宿主的 bun 和 Node.js 都开不了
  vsock 套接字, 所以 acde 起这个子进程, 经它的标准输入输出说协议. 用的是 `vm start` 记在 `run/acdev-vm` 的宿主 acdev-vm.
- vsock 只用 libc 的 `socket` / `bind` / `listen` / `accept4` / `connect` (`AF_VSOCK` = 40, `sockaddr_vm`, `src/vsock.rs`), 拿到的描述符包成
  `UnixStream` 读写; 接受连接不用 `UnixListener::accept`, 因为它会检查地址族.
- 交叉编译 (宿主不是 Linux、或客户机架构和宿主不同) 见 `docs/agents/acdev-vm.md`「构建」.

## 传输与密钥 (`src/devd/mod.rs`、`src/guest/key.rs`)

三平台一样: 协议不变, 只换传输. Linux 宿主用 vsock; Windows、macOS 上的 QEMU 没有 vsock (Windows 编不出 vhost,
macOS 的 Homebrew 没开 vhost-user), 改走 QEMU 用户态网络的端口转发 (`hostfwd`)
到客户机的 TCP 端口 (宿主一侧默认是 `127.0.0.1` 上的端口; 转到 Unix 套接字要较新的 QEMU 和 libslirp, 条件见 `docs/agents/vm.md`「调试通道」).
选哪种由宿主一侧的 `acde vm start` 决定, 守护进程两种都听.

- **密钥**: `acde vm start` 每次生成一个随机密钥 (32 字节的十六进制), 经 `-fw_cfg name=opt/acdev/key,file=…` 交给客户机.
  守护进程启动时读 `/sys/firmware/qemu_fw_cfg/by_name/opt/acdev/key/raw` (内核模块 `qemu_fw_cfg`, systemd 单元先 `modprobe` 它),
  去掉首尾空白.
- 有密钥时每条连接的第一帧必须是 `A` 加密钥 (逐字节比, 用时与内容无关), 不对或没有就回 `X` (`wrong key` / `this acdevd wants the key first`)
  并关闭; 对了不回答, 接着读真正的请求. 没有密钥时 `A` 可有可无 (照旧接受), 但**不听 TCP**: 没有密钥的 TCP 端口谁都能连, 而守护进程是 root.
- vsock 上也查密钥: 宿主上任何用户都能连客户机的 CID.
- TCP 连接拿到后关掉 Nagle, 描述符同样包成 `UnixStream` (读写、`shutdown`、`try_clone` 都只是描述符上的系统调用), 处理代码不分传输.

## 协议 (`src/devd/frame.rs`、`src/devd/serve.rs`)

每一帧是 `u32` 小端长度 (种类加内容的字节数, 最多 16 MiB)、一个字节的种类、内容. 连接上的第一帧决定做什么:

| 请求 | 内容 | 回答 |
| --- | --- | --- |
| `A` 密钥 | 密钥 (只能是第一帧, 之后才是下面的请求) | 不对时 `X`; 对了不回答 |
| `V` 版本 | 无 | `O` 版本号文字 |
| `P` 推送 | `u32` 权限位, 再接客户机里的绝对路径; 之后若干 `D` 数据帧、一个 `E` 结束这个文件; 权限位的类型是符号链接 (`0o120000`) 时数据是链接的目标, 客户机建成链接 (替换原有的); 可以再来 `P` … `E`; 最后 `Z` | `O` 文件个数 (`u32`) |
| `G` 拉取 | 客户机里的绝对路径 | 每个文件一个 `P` (`u32` 权限位, 再接相对路径; 拉的是单个文件时为空)、若干 `D`、一个 `E`; 最后 `O` 文件个数 (`u32`) |
| `R` 运行 | 一个标志字节 (`1`: 后台运行), 再接以 NUL 分隔的程序和参数 | `I` 进程号; 前台运行时之后是 `1` 标准输出、`2` 标准错误的片段, 最后 `Q` 退出码 (`i32`, 被信号结束时是 128 加信号号); 后台运行时是 `O` 日志文件路径 |
| `S` 终端 | `u16` 行数、`u16` 列数, 再接以 NUL 分隔的 `TERM` 值、程序和参数 (没有程序时是 root 的登录 shell); 之后宿主送 `D` 输入、`W` 改大小 (`u16` 行数、`u16` 列数) | `I` 进程号; 之后是 `1` 终端输出, 最后 `Q` 退出码 |
| `K` 停止 | `u32` 进程号, 可再接一个字节 `9` 表示强制结束 | `O` |
| `C` 套接字隧道 | 客户机里 Unix 套接字的绝对路径; 空表示活动会话的管家调试套接字 | `O`, 之后两边原样转发字节, 直到任一方关闭 |
| `T` 端口隧道 | `u16` 端口号 (客户机 `127.0.0.1` 上的 TCP 端口, 给 DevTools 用) | `O`, 之后同上 |

任何一步出错, 守护进程回 `X` 加原因, 然后关闭连接.

- 推送先写到同目录的 `.acdevd-part` 临时文件, 写完同步、设权限、改名, 缺的父目录会建好.
- 拉取 (截图回传、产物取回): 目录按名字排序递归, 只送普通文件 (符号链接、设备等跳过, 不跟进子目录的符号链接), 相对路径相对拉的那个
  目录; 拉的路径本身是符号链接时跟过去. 每块 1 MiB. 宿主一侧写到 `.acdev-part` 再改名, 权限只留读写执行位 (去掉 setuid、setgid、粘滞位), 中途出错时删掉半截文件,
  拒绝带 `..` 或绝对路径的相对路径.
- 运行的程序各自开一个进程组, 标准输入是空的. 前台运行时宿主一侧断开 (比如在宿主上按 Ctrl+C) 会给整个进程组发 SIGTERM,
  3 s 后还没结束就发 SIGKILL (`serve::end_group`), 保证断开就结束.
  后台运行的程序输出写到 `/var/log/acdevd/<进程号>.log`.
- 终端开在新的伪终端上: 程序是新会话的首进程, 伪终端是它的控制终端, 环境里有 `TERM` 和 root 的 `HOME`. 程序退出后再等 0.5 s 收完输出,
  给它的进程组发 SIGHUP, 回退出码并关闭连接; 宿主先断开时给进程组发 SIGHUP, 3 s 后还没结束就发 SIGKILL.
  子进程在 `exec` 前把 SIGHUP 恢复成默认处理: 忽略的信号处理会跨 `exec` 继承 (Rust 标准库只重置 SIGPIPE), 启动 acdevd 的环境若忽略了 SIGHUP
  (如经 `nohup` 起), 外壳就收不到挂断.
  `a_hangup_ends_the_shell` 曾偶发等满 120 s (挂断没结束外壳), 根因是继承来的 SIGHUP 忽略状态: 经 `nohup` 起测试时进程的 `SigIgn` 是 `0x1007` (SIGHUP 被忽略), 修之前 2 次全失败、都是 120 s,
  修之后 3 次全过 (0.057 s); 普通启动时 `SigIgn` 是 `0x1006`, 修之前也能过. 「挂断早于子进程的 `setsid()`」那个猜测已排除
  (`spawn` 等 `exec` 成功才返回, 测试又等到 `ready` 才挂断). 除了在 `exec` 前恢复 SIGHUP, `end_group` 3 s 后对进程组补发 SIGKILL,
  别的原因让组不退时也兜得住.
- `K` 给整个进程组发 SIGTERM (或 SIGKILL); 进程组不存在时回错误.
- 隧道 (`C`、`T`, `src/devd/tunnel.rs`; 客户机调试通道 A1): 只在密钥验证过的连接上可用, 守护进程没有密钥或第一帧不是 `A` 时回
  `a tunnel needs a key`. 回 `O` 之后连接上不再有帧, 守护进程两边各一个线程拷贝字节, 任一方读到结束或出错就把两边都关掉.
  - `C` 的路径先解析符号链接, 再和放行规则比: 规则是绝对路径, `*` 只匹配一段 (不跨 `/`); 默认只有管家的调试套接字
    `/run/user/*/acde/dev.sock`, `serve` 的 `--allow-socket` (可重复) 给了就取代默认. 路径为空时先连 acdev 的客户机代理 `/run/acdev/agent.sock` (`Sockets::AGENT`: 代理讲同一套行协议, 背后走管家的开发钩子), 连不上 (旧客户机没有代理) 再找活动会话的管家套接字: 先问 logind
    (`loginctl show-seat seat0` 的 `ActiveSession`, 再取它的 `User`), 用 `/run/user/<uid>/acde/dev.sock`; 问不到时 `/run/user/*/acde/dev.sock`
    只有一个就用它, 没有或有好几个就回错误. 这个套接字只在开发客户机里有 (有 fw_cfg 密钥才算), 和隧道要密钥是同一个条件.
    选会话的规则就是「屏幕上的那个」(代理 `src/agent/link.rs` 找管家控制套接字用同一个 `guest::seat::active_uid`): 没人登录时 seat0 的活动会话是 greetd 的登录页会话
    (用户 greeter, acdes 在开发客户机里给它也开 `dev.sock`), 登录后 greetd 结束登录页, 活动会话是用户的; 锁屏页在用户会话里, 不另算会话;
    切换用户时前台是备用终端上的登录页, 后台锁着的会话要先切回前台才连得到. 几个会话的套接字同时在 `/run/user/*` 里时也照活动会话选, 不另给选择会话的参数.
  - `T` 连客户机的 `127.0.0.1:<端口>`, 关掉 Nagle.

## 测试

`cargo test` (在 `crates/acdev-vm`, Linux 上; 在 Mac 上怎么跑见 `acdev-vm.md`「测试」): 用一对 Unix 套接字代替 vsock 和 TCP, 在进程内测密钥 (对的放行、错的和缺的拒绝、没有密钥时可有可无)、版本、拉取 (单个文件、目录树与权限位、不存在时报错)、推送 (内容与权限位)、前台运行 (分开的输出与退出码)、
后台运行再停止 (日志)、宿主断开时结束程序, 以及终端的大小、输入、改大小、退出码和断开; 隧道: 套接字和端口两种的双向转发与关闭、
不在放行规则里的路径被拒、没有密钥被拒、`*` 不跨段.

## 宿主一侧 (`npm/src/vm/devd.ts`)

`Devd` 说上面的协议, 连接由 `Transport` 给: 实际用的 `RelayTransport` 起 `acdev-vm connect <cid> 5252`, 经它的标准输入输出读写.
这个转发进程 (和 Windows 上 `channel.ts` 起的 `acdevtool relay`) 以 `detached` 起, 自成进程组: 终端里的 Ctrl-C 只发给 acde,
不会同时杀掉转发进程, 所以 `acde action` 取消后还能收到客户机回的 `cancelled` (Akira-TL/acdev-next#54). 关连接时照旧由 acde 结束它.
`acde vm` 的 `run`、`shell`、`push`、`kill` 和 `start` 末尾的就绪检查都经它; 装进客户机、找宿主二进制的做法见 `docs/agents/vm.md`.
`socket(path?)`、`tcp(port)` 开隧道, 等到 `O` 后返回 `Tunnel` (一个 Node `Duplex`, 写进去的原样送到客户机, 读出来的是客户机那头的字节,
含和 `O` 同一块到达的部分; 销毁时关连接), 给以后的会话登记和 `acde devtools` 用. 为此 `Connection` 除了 `frames` 还有 `bytes()`:
帧按需一帧一帧解, 不预先解后面的字节, `bytes()` 先交出解码器里剩下的再接着读.
