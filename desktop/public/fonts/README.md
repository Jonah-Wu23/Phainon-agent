# 随应用分发的字体

本目录保留各字体上游的版权声明与 SIL Open Font License 1.1 全文。字体文件使用以下官方发行版本，保留上游字形和字面宽度。

| CSS 字体家族 | 官方来源 | 内置字重 |
| --- | --- | --- |
| LXGW WenKai GB | [霞鹜文楷 GB v1.530](https://github.com/lxgw/LxgwWenKaiGB/releases/tag/v1.530) | 400 |
| Source Han Sans SC | [思源黑体 2.005R](https://github.com/adobe-fonts/source-han-sans/releases/tag/2.005R)，SC 可变 WOFF2 | 250–900 |
| Source Han Serif SC | [思源宋体 2.003R](https://github.com/adobe-fonts/source-han-serif/releases/tag/2.003R)，SC 可变 WOFF2 | 250–900 |
| Sarasa Mono SC | [等距更纱黑体 SC v1.0.44](https://github.com/be5invis/Sarasa-Gothic/releases/tag/v1.0.44)，提取 Regular | 400 |

开发和 CI 使用 npm ci 安装依赖。npm run dev 与 npm run build 会先准备字体；也可以运行 npm run fonts:prepare 单独准备。首次准备需要访问 GitHub；之后可以缓存 desktop/src/shared/font-files/，每次准备都会校验 SHA-256。缓存键可取 desktop/scripts/prepare-fonts.mjs 的散列。校验失败时删除报错所指的旧文件，再联网重新准备。

Vite 将字体随本地资源打包，Tauri 从构建产物加载，运行时无须下载字体或安装系统字体。
