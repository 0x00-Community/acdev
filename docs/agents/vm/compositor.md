# 客户机: 把合成器和测试客户端放进去跑

不走登录页, 直接把 acompositor 和测试客户端推进客户机起会话的做法.

## 把合成器 (acdes acompositor) 和测试客户端放进去跑

合成器在 acdes 里 (`crates/acompositor`, 以 `acdes acompositor` 运行), 测试客户端 `acompositor-test-client` 也在那里.
一条命令 (改了 acdes 的源码就自动重编、推送、重启):

```sh
acdev vm dev ../acdes --bin acdes,acompositor-test-client --run 'systemctl stop greetd; acdes acompositor --card /dev/dri/card1 acompositor-test-client'
```

也可以一步一步来:

- **共享目录** (改了马上能用): `start --share <宿主目录>` 再 `mount`, 客户机的 `/mnt/acdev` 就是那个目录 (9p, 内核 `CONFIG_9P_FS=m`、
  `CONFIG_NET_9P_VIRTIO=m`, `mount` 先 `modprobe`).
- **拷进去**: `push <文件或目录> [客户机路径]`.

客户机里默认跑着 greetd 和 acdes 的会话, 占着 DRM 和输入设备. 单独跑合成器时先停掉它:

```sh
acdev vm push target/release/acdes /opt/acdev/acdes
acdev vm push target/release/acompositor-test-client /opt/acdev/acompositor-test-client
acdev vm run -- 'systemctl stop greetd'
pid=$(acdev vm run --detach -- '/opt/acdev/acdes acompositor --card /dev/dri/card1 /opt/acdev/acompositor-test-client')
acdev vm logs "$pid"
acdev vm screenshot acompositor.png
acdev vm kill "$pid"
```

guest agent 以 root 跑命令, 不在任何 logind 会话里, 对应 acompositor 调研 的做法 A.
显卡是 virtio-gpu, 内核先用 simpledrm, `virtio_gpu` 载入后换成真驱动 (`/dev/dri/card1`). 宿主上编的二进制一般能直接跑 (客户机 Arch 的
glibc 较新); 不放心就静态链接 (musl).
