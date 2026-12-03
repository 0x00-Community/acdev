# CLI 测试

在仓库根执行测试。需要要验证的 acde、原生 esbuild、Python 3、Git、tar 和常用 shell 工具。ESBUILD 可指定本机已有的原生可执行文件。

```sh
ACDEV_TEST_NATIVE_CLI=1 cargo nextest run --locked --workspace
cargo test --doc --locked --workspace
```

`cargo nextest` 跑 Rust 单元测试、集成测试和内置原生 CLI 测试。`cargo test --doc` 跑文档测试。单独复测 CLI 时，给脚本你要验证的 acde：

```sh
ACDE="$PWD/target/debug/acde" ESBUILD=/absolute/path/to/esbuild sh npm/test/run.sh
```

脚本依次运行 driver 和 VM 的逻辑测试、隔离安装中的 new 和 SDK 测试、分发与校验和测试，以及包管理器的离线测试。分发测试生成小型程序归档，使用真实的 SDK、启动器及分发脚本；离线测试提供本地包并要求运行时从安装图中加载它们。任一阶段失败都会返回非零。

`acdev pm lock npm` 按清单和配对的 SDK 生成 `npm/acde.lock`。测试在临时目录从清单重新生成锁并比较结果。`acdev test`、旧 JS CLI 的宿主端到端测试和启动基准属于 1.x；2.0 的仓库测试从上面的脚本进入。

| 2.0 的入口 | 回归检查 |
| --- | --- |
| `acdev check`、`acdev build` | 清单和能力、手写包、原生扩展 ABI、静态资源字节、预构建目录、输出替换和源文件保护。 |
| 分发打包与发布检查 | 从真实清单生成锁，核对 SDK 版本覆盖和每个分发文件的 SHA-256。篡改元数据、删除或添加分发文件、在归档里夹带符号链接或内部文件都必须失败。 |
| 安装器 | 在临时用户目录从本地分发安装；核对清单列出的每份 SDK 文件、许可证和项目内的副本；运行 new、check 和 build；模拟升级失败、成功升级和旧版清理。 |
| Cargo 安装 | `python3 scripts/cli/package-assets.py --check` 检查嵌入资源。对两个打包后的 .crate 运行 `scripts/release/test-cargo-install.py`，删除解包的源码后，逐文件比较项目内 SDK 和配置 schema，再运行生成的项目构建及脚本。 |
| 离线包管理 | 覆盖并发安装、版本选择、失败切换、可选包、peer 依赖、旧版锁及 registry 的优先级和冻结下载源。 |

原生套件用 `build --web-root` 验证预构建前端，并验证 TypeScript 后端、包内 npm 依赖、可执行文件模式和未知后端字段拒绝提示。PNG 对照样本保留，原生套件不验证旧截图驱动的像素算法。
