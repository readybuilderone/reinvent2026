# re:Invent 2026 场次导览

把 AWS re:Invent 2026 的公开场次目录整理成一个静态网页，帮你了解大会讲了什么、挑出值得看的场次、按学习路径补课。

在线访问: https://readybuilderone.github.io/reinvent2026/

## 功能

- **全景**: 18 个主题按场次数量画成地图，点开任一主题看它的细分方向、热门服务、级别分布和新发布。
- **为你推荐**: 选角色、水平、是否只看有录像的形式和关心的方向，按匹配度排序，每一场都写明推荐理由。
- **学习路径**: 选一个主题、方向或服务 (如 Kiro、Bedrock)，按 打基础 / 进阶 / 深入 / 专家 排好顺序，可标记 想看 / 已看，可导出 Markdown。
- **搜索**: 全文搜索加分面筛选，筛选条件写在 URL 里，可以直接分享。

"通常有录像" 是按往年 AWS 在 YouTube 发布录像的惯例推断的，不是官方信息。每场的录像链接是 YouTube 搜索，不是具体视频。

## 数据

`scripts/sync.mjs` 调用目录页 (https://registration.awsevents.com/flow/awsevents/reinvent2026/eventcatalog/page/eventcatalog) 背后的公开接口，写出 `docs/data/sessions.json`。2973 条目录记录里，重复场 (`-R1`)、同步转播 (`-SC1`)、分流场 (`-OF1`) 和按天拆开的服务 (`-D1`) 是同一场内容，合并后得到 2027 场。

```sh
node scripts/sync.mjs            # 重新抓取并生成数据
node scripts/sync.mjs --offline  # 复用 .cache/raw.json，只重新生成
```

需要 Node 22 或更高版本，没有其他依赖。

## 本地运行与验证

网页是纯静态文件，没有构建步骤。

```sh
python3 tools/serve_subpath.py 8743                        # 按 GitHub Pages 的子路径 /reinvent2026/ 提供服务
node tools/model-check.mjs                                 # 数据与推荐、学习路径逻辑的断言
node tools/drive.mjs http://127.0.0.1:8743/reinvent2026/   # 用无头 Chrome 跑 37 项界面检查，截图写到 .cache/shots/
```
