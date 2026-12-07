# 客户机代理 acdev-agent (`acdev-vm agent`, `crates/acdev-vm/src/agent/`)

> 路径相对仓库根。

开发能力整个挪出 acdes 的管家, 由 `acde vm` 只装进自己起的客户机. 代理是客户机里以 root 运行的系统服务, 对宿主讲管家 `dev.sock` 那套行协议, 背后走管家的五个开发钩子
(acdes `docs/agents/manager/dev.md`「开发钩子」) 和一条开发信任级 (`Trust::Dev`) 的合成器连接. 宿主一侧的 acde 不用改: acdevd 的 `C` 隧道不带路径时先连
`/run/acdev/agent.sock`, 连不上 (旧客户机没有代理) 再退回 `dev.sock` (见 `docs/agents/devd.md`).

代理是 VM 模拟程序 acdev-vm 的一个角色 (子命令 `agent`; 程序、依赖、构建和版本见 `docs/agents/acdev-vm.md`): 用 libacde 的 `acde-wire` (管家控制通道的帧、
acompositor 协议的客户端绑定, feature `acompositor`) 和 `acde-scene` (注入的节奏), 和设备守护进程 acdevd (`acdev-vm devd`) 共用 `src/guest/`
(`guest::key` 读密钥、`guest::seat` 问 logind 的活动用户). 下文的 `src/…` 相对 `crates/acdev-vm/src/agent/`, `guest::…` 在 `crates/acdev-vm/src/guest/`.

- `acdev-vm agent [--socket PATH]`: 读 fw_cfg 密钥 (`guest::key::FW_CFG`), 没有就退出 (只在 `acde vm` 起的客户机里跑); 在 `PATH`
  (缺省 `/run/acdev/agent.sock`, 0600) 上听, 每条宿主连接一个线程, 每个请求再一个线程, 慢的请求不挡别的.
- 版本是 acdev-vm 的版本 (`acdev-vm --version`), 启动时记进日志.
- systemd 单元 `acdev-agent.service` (`ExecStart=/usr/bin/acdev-vm agent`) 的正文在 `npm/src/vm/guesttools/index.ts` (`AGENT_UNIT`): `ConditionPathExists` 是密钥文件, `Restart=always`, 日志进 journald, 标识 `acdev-agent`.
- 怎样装进客户机: 随 `acdev-guest-tools` 包, 由 `acde vm provision` 装 (见 `docs/agents/vm/guest-tools.md`「客户机工具包 acdev-guest-tools」).

## 连管家 (`src/link.rs`, `src/state.rs`)

- 找会话: `loginctl` 问 seat0 的活动会话的用户 (`guest::seat::active_uid`), 在 `/run/user/<uid>/` 下找 `*.acde-manager` (管家的控制套接字,
  `SOCK_SEQPACKET`), 有几个时取名字最小的.
- 握手: 发 `{hello: {api, pid, dev_key}}`, `dev_key` 是密钥原文; 管家回 `{welcome: {kind: "dev", hooks}}` 才算连上, 回 `welcome: null` 时
  把 `error.message` 报出来. 帧的收发用 `acde_wire::channel::Channel`.
- 钩子调用 `{id, service: "dev", method, args: [参数]}`, 答案 `{id, ok}` 交给等它的线程; 帧级 `error` 变成错误文字. 缺省最多等 600 s,
  逐页收日志时每页 1.5 s. 管家断开时所有等待一起失败.
- 跟着会话走: 每次用钩子前都重新找一次活动会话的套接字, 和手上的连接不是同一个 (换了用户、会话重起) 或连接断了就重连. 另有一个线程每 2 s
  做一次同样的事并确保合成器连接在, 所以没有宿主连着时, 时间线和合成器的开发事件也照样进 journald; 连不上时只在原因变了时记一行警告.
- 合成器连接: `dev.screen()` 的答案附一个描述符, 代理在上面开 Wayland 连接 (`src/screen/`). 连接断了或管家连接换了 (按连接的序号认),
  下一次用时重要一条.

## 管家推来的事件

- `{type: "devevent", page, event}`: 把 `event` 原样写成一行, 发给说过 `{type: "hello", role: "dev"}` 的宿主连接 (同 `dev.sock`).
- `{type: "timeline", line}`: `line` 原样写进 journald (见下「日志」).
- `{type: "appoperate", id, call, event}`: 应用操作的进度, 见下「应用操作」.
- `devinject`、`devwindow`、`devtools`: 现在不处理. S1、S2 期间管家自己经会话的 devwin 注入页面的输入、改窗口, 代理再做就重复了;
  S3 删掉会话那份驱动后, 由代理接手 (要管家在欢迎里说明, 待和 acdes 商定).

## 行协议怎样对到钩子 (`src/ops/`)

宿主发 `{type: "request", id, op, ...}`, 代理回 `{type: "response", id, ok, result | error}`. 钩子的答案就是 `dev.sock` 那一行去掉 `type`、`id`,
代理补上宿主的 `id`; 钩子本身失败 (参数不对、找不到页面) 回 `{ok: false, error}`.

| 宿主的请求 | 代理怎么做 |
| --- | --- |
| `webs` | `dev.webs()`, 去掉答案里只给代理的 `ports`、`windows` |
| `devtools` | `dev.webs()` 的 `ports` |
| `call {target, method, params}` | `dev.call({service: target, method, args: params})` |
| `action {app, action, args?, call}` / `action {cancel: call}` | `dev.call` 管家的 `apps.operate` / `apps.cancel`, 见下「应用操作」 |
| `permissions {app?}` | `dev.call` 管家的 `permissions.list([app?])` (只读, 一直放行), 结果 `[{app, label, capability, decision}]` 放进 `{pending: [], decisions}`: 客户机里等待的询问在客户机屏幕上, 不经这里 (`src/ops/permissions.rs`) |
| `revoke {app, capability}` | `dev.call` 管家的 `permissions.revoke([app, capability])` (只在开发者模式), `true` / `false` 换成 `{app, capability, revoked}`; `forbidden`、`bad_request` 原样回错 |
| `open {name, path?, url?}` | `dev.act({action: "open", app: name, path, url})` |
| `appearance {...}` | `dev.act({action: "appearance", ...})` |
| `console` / `network` 带 `pages: true` | 按 `dev.webs()` 逐页 `dev.relay` (并行, 每页 1.5 s), 合成 `{pages: [{key, app, ...}]}`; `key` 是页面名, `since` 按它分给各页 |
| `screen`、`pointer`、`clipboard`、`drop`、`shot`、`input`、`window` | 代理自己在合成器连接上做, 见下「驱动」 |
| `render`、`hit` | 页面一半经 `dev.relay`, 再加合成器一半, 见下「08、09 的合成器一半」 |
| `snapshot` | 经 `dev.relay`, 合成器有 `layers` (desktop v19) 时在文字末尾加一段 z 轴次序, `result.layers` 是原始行 |
| 其余 (snapshot、act、query、run、eval …) | `dev.relay({request})`, 页面由请求里的 `web` 定, 缺省同 `dev.sock` |
| `{type: "reload", app?, hot?}` | `dev.act({action: "reload", app, hot})`, 不回 |
| `{type: "quit"}` | `dev.act({action: "end"})`, 不回 |
| `{type: "build", app?, ok, error?}` | 不转, 忽略: 客户机里还没有构建失败的横幅和 console 的 build 条目 (宿主窗口的见 `hostwin.md`「构建失败的横幅」) |

## 应用操作 (`src/ops/action.rs`, Akira-TL/acdev-next#54)

`acde action --session vm` 的开发请求 `action {app, action, args?, call}` 走管家开发通道的 `apps.operate` (acdes#79, acdes `docs/agents/manager/dev.md`):
只在开发者模式下放行, 管家自己填调用方 (`acdev`), 系统总管照常审 `app.operate`.

- 代理用 `dev.call({service: "manager", method: "apps.operate", args: {app, action, args}})`, 发出前把这次钩子调用的号和宿主连接、请求 id、
  `call` 标记记下 (`Operations`, `Link::call_as` 在发出前交出号). 不设时限 (`Duration::MAX`), 操作做多久等多久.
- 管家把页面的 `pending`、`progress` 作事件 `{type: "appoperate", id, call, event}` 推来, `call` 就是那个钩子调用号: 代理记下管家的调用号 `id`,
  把 `event` 换成宿主的 update (`{kind: "pending"}`、`{kind: "progress", done, text?}`, `update_of`), 在问的那条连接上写
  `{type: "update", id: <宿主的请求 id>, update}` (同宿主会话的 `Shell.devUpdate`).
- 钩子的答案照 `call` 原样回: `result` 是 `{ok: true, output?, untrusted: true}` 或 `{error: {code, message}}`.
- `action {cancel: call}`: 找这条连接上这个标记的调用, 管家的调用号还没到 (系统总管还在审、应用还在起) 时最多等 30 s, 再
  `dev.call` 管家的 `apps.cancel({id})`; 回 `{cancelled}`, 找不到或那次调用已经结束时 `cancelled: false`.

## 驱动 (`src/screen/`)

从 acdes `crates/session/src/devwin/` 搬来的驱动部分: 注入 (带 `acde-scene` 的节奏、按键名到 evdev 码)、截屏与 PNG 编码、缩小、剪贴板
(ext-data-control)、拖放文件、改窗口 (状态、置前、摆放、关闭、桌面拿焦点). 窗口表仍归会话进程, 代理只记自己连接上的窗口:
标识里的窗口号 N (`acompositor-N`)、应用编号、几何、状态. 绑定 `acompositor_desktop_v1` 11 到 12 (11 起有开发事件, 12 起有 `render_state`、`hit`).

窗口怎样对上: 宿主说的窗口号和页面 `webs` 行里的 `window` 都是会话窗口表的 `id`, 和代理连接上的对象号不同. 代理问一次 `dev.webs()`:

- `shot`、`input`、`drop` 按 `web` 找 `webs` 行 (先比名字再比应用编号); 桌面、锁屏、确认页对整屏; 否则用行里的 `window` 在答案的 `windows`
  (会话窗口表, acdes 5aff0bc 起只给钩子, 每行带 `id`、`toplevel`、`pid`、`app_id`) 里取 `toplevel` 即 N; 对不上就报这个页面没有窗口.
- `window` 的 `window` 是会话窗口表的 `id`, 0 是桌面, 同样经 `windows` 换成 N.

## 08、09 的合成器一半 (`src/ops/probe.rs`, `src/screen/probe.rs`)

- `render {web?}`: 先经 `dev.relay` 要页面一半 (libacde `docs/agents/dev/dev-ipc.md` 的 `render`), 再在合成器连接上发 `render_state`, 答案的
  `result.compositor` 是 `{composer: "gpu" | "cpu", device, driver, areas: [{window, surface, rect, drawn}]}`; `areas` 只留这个页面那扇窗
  (N) 的, 桌面页留 `window` 为 0 的 (面板). `drawn` 是 `none`、`frost`、`gpu-glass`、`cpu-glass-frosted`, `rect` 是物理像素的全局坐标.
- `hit {x, y}`: 先在合成器连接上发 `hit` (和页面问的时刻挨得最近), 再经 `dev.relay` 要页面一半, `result.compositor` 是
  `{window, role, surface, local: [sx, sy], beneath: [N...]}`: 落在哪扇窗 (N, 什么都没有是 0)、`role` (`toplevel`、`popup`、`subsurface`、
  `layer`、`lock`、`none`)、表面内坐标、被它挡住的窗口由近到远.
- `snapshot`: 页面一半照旧经 `dev.relay`; 合成器连接按最高 v19 绑定 `acompositor_desktop_v1`, 发 `layers`,
  从下往上收每个表面 `surface(window, role, layer, sub, parent, topmost)`, 窗口号经窗口表换成快照里的 ref (`w3`, 找不到写 `acompositor-N`),
  在文字末尾加 `(z order, bottom up …)` 一段, 每行 `- <role> [band <段>[/<外壳子段>]] <是谁的> on <钉在哪个窗口> [topmost]`; 合成器低于 v19 时快照不变.
- 合成器一半失败 (acdes 旧于 desktop v12、连接不上) 时 `compositor` 是 `{error}`, 页面一半照常.
- 还没做: 09 的 `--expect` 落点断言.

## 日志 (`src/journal.rs`)

代理的日志写标准错误; 标准错误就是 journald (环境变量 `JOURNAL_STREAM` 和它的设备号、inode 对得上) 时每行带 `<N>` 优先级前缀, systemd 据此记级别; 命令行用法 (如 `overlay`) 不带. 时间线的行 (管家推来的, 以及合成器连接上的开发事件) 照
`event=<类型> key=value` 写, 值为空或含空白、`"`、`=` 时加双引号并转义. 合成器事件: `press window x y button`、
`move-request window serial accepted reason`、`resize-request window serial edges accepted reason`、`focus window`、`map window`、
`unmap window`、`drag-start window`、`drag-end window dropped`; `window` 都是 N.

## 检查

`cargo test` (在 `crates/acdev-vm`, Linux 上, 见 `acdev-vm.md`「测试」; 子模块 `vendor/libacde-next` 要带 `wire/`). 单元测试: 时间线行的引号、答案的拼法、`open` / `appearance`
到 `dev.act`、逐页收日志的 `since` 与出错的行、窗口怎样对上、合成器的区域按窗口筛、缩小截图.

## acde push 的叠加 (`src/overlay.rs`; 宿主一侧 `npm/src/push/index.ts`)

 的热替换: 只改 JS 时不重新打包装机. 管家不知道有叠加, 叠加由代理在客户机里挂.

- 宿主 `acde push [dir] --session vm`: 照 `acde build` 构建出包目录, 读客户机叠加目录 `/var/lib/acdev/overlay/<包名>/push.json` 里上次的文件表
  (每个文件 `[大小, 修改时间毫秒]`, 不算哈希), 只推变了的, 删掉本地已没有的, 再写新的 `push.json` (`commit`、`dirty`、`at`、`files`); 都经 acdevd.
  然后在客户机里以 root 跑 `/usr/bin/acdev-vm agent overlay mount <包名> [--reload <应用>]... [--desktop]`. 改了后台 (`backend/`、`services/`、`apps/<id>/backend/`)
  的照推, 提示要重开会话才跑新的.
- `acdev-vm agent overlay mount NAME`: 包名只许一段 (`[A-Za-z0-9._@-]`); 叠加目录 0755、其中 `package.json` 0644 (管家要求包目录与清单 root 所有、
  组和其他人不可写). 包已装就挂在它上面: 先在 `/usr/local/share/acde/packages/*`、`/usr/share/acde/packages/*` 里找 `package.json` 的 `name` 和推来的相同的目录
  (dopame 装在 `dopame/`, 包名是 `@dopame/acde-dopame`, 按目录名找不到), 找不到再按 `<名>` 目录找;
  没装就建 `/usr/local/share/acde/packages/<名>` 再挂. 推来的清单 (`package.json` 的 `acde`) 和装着的不同就拒绝 (退出码 2, 说改装包).
  已挂着时只核对清单. 挂好后各开一条到管家的开发连接调 `dev.act({action: "reload", app})` (`--desktop` 不带 `app`), 打印 `{target, mounted, reloaded}`.
- 记账: `/run/acdev/overlay.json` 记每个挂上的包 `{target, created, acde}` (`acde` 是挂之前装着的清单, 挂上后原包被盖住, 读不到了). 重启后挂载和这份记录一起没有.
- `acdev-vm agent overlay reset [NAME]`: 卸下 (`MNT_DETACH`), 自己建的挂载点删掉, 叠加目录删掉; 不给名字时全部. 宿主 `acde push --reset` 跑它;
  `acde vm provision` 在装任何包之前也跑一次, 免得旧的叠加盖住新装的包.
- 还没做: 打包安装 (`--install`) 之前调 `overlay reset`; `acde evidence` 与 `acde test` 的留证附上 `push.json`; 只重启后台服务.

## 卡住时取证 (`src/stuck/`; 宿主一侧 `npm/src/evidence/`)

页面“不回答”时 (壁纸卡死、文件页挂起), 一条命令取到手动装 gdb、读 `/proc`、跑 `ss -xp` 才能拿到的东西.

- `acdev-vm agent stuck [--stalled] [--within 秒] [名字|pid]...` (root, 经 acdevd 跑, 不经代理的套接字和管家会话: 会话卡住时照样能用), 也可经行协议 `{op: "stuck", targets, stalled, within}` 调.
  打印 `{targets: [{name, pid, text} | {name, error}]}`.
- 名字换 pid: 数字就是 pid; 否则问一次 `dev.webs()` (3 s), 按名字、再按应用编号找 `webs` 行, 行里的 `window` 在 `windows` 表里取 `pid`, 没有窗口的页面再查 `ports` (开了 DevTools 端口的页面). `--stalled` 另加 `webs` 里 `stalled: true` (宿主显示 not answering) 的全部页面. 管家不回答时名字都报原因, pid 照采.
- 每个 pid 采 (`text`): `comm`、`cmdline`、`status` 的 `State`; 每个线程的 `comm`、`wchan`、`syscall`、`stack` (读不到写原因); `/proc/<pid>/fd` 每个链接的目标; `ss -xp` 里属于它的行 (`pid=<pid>,`), 按对端 inode 找到另一端那一行, 写出持有它的进程; 有 gdb 时 `gdb -batch -p <pid> -ex 'info threads' -ex 'thread apply all bt'`.
- 时限: `--within` (缺省 60 s) 是整体的; `ss` 最多 5 s, gdb 每次最多 20 s 且不超过剩下的时间, 剩不到 2 s 就不起; 超时的子进程被杀掉, 写明“没在时限内回答”和它已经说的话; 没有 gdb 也只写一句, 不报错.
- 宿主: `Evidence.write` 有 `capture.stuck` 时先采 `stuck/` (自己的 45 s, `STUCK_MS`, 不占其余各项的 20 s), 每个页面一个 `stuck/<名字>-<pid>.txt`, 另有 `index.txt`; 整项失败写 `stuck.error.txt`, 进 `manifest.json` 一项 `stuck/`. 客户机会话的 `acde evidence`、`acde wait` 超时、`acde test` 失败和 MCP 的 `evidence` 都带它 (`--stalled`), `acde evidence --stuck a,b` (MCP 的 `stuck` 参数) 再点名.
- 形状取舍: 做成 `acde evidence --stuck` 而不是单独的 `acde stuck`, 因为卡住时要的是同一时刻的截图、日志、时间线加上进程状态, 放在同一个留证目录里对照.
- gdb 由 acdev-guest-tools 装 (provision 先 `pacman -S --needed gdb`, 装不上只警告; 包里写 `optdepend`, 不写硬依赖, 免得没网时整个包装不上).
