# CLI 测试

在仓库根执行测试。需要要验证的 acde、原生 esbuild、Python 3、Git、tar 和常用 shell 工具。ESBUILD 可指定本机已有的原生可执行文件。

```sh
ACDE="$PWD/target/debug/acde" ESBUILD=/absolute/path/to/esbuild sh npm/test/run.sh
```

脚本依次运行 driver 和 VM 的逻辑测试、隔离安装中的 new 和 SDK 测试、分发与校验和测试，以及包管理器的离线测试。分发测试生成小型程序归档，使用真实的 SDK、启动器及分发脚本；离线测试提供本地包并要求运行时从安装图中加载它们。任一阶段失败都会返回非零。

`acdev pm lock npm` 按清单和配对的 SDK 生成 `npm/acde.lock`。测试在临时目录从清单重新生成锁并比较结果。`acdev test`、旧 JS CLI 的宿主端到端测试和启动基准属于 1.x；2.0 的仓库测试从上面的脚本进入。
