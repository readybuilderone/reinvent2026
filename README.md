# re:Invent 2026 场次导览

把 AWS re:Invent 2026 的公开场次目录整理成一个静态网页，帮你了解大会讲了什么、挑出值得看的场次、按学习路径补课。

在线访问: https://readybuilderone.github.io/reinvent2026/

## 功能

- **全景**: 18 个主题按场次数量画成地图，点开任一主题看它的细分方向、热门服务、级别分布和新发布。
- **为你推荐**: 选角色、水平、是否优先有录像的形式和关心的方向，按匹配度排序，每一场都写明推荐理由，可以只看已有录像的场次。
- **学习路径**: 选一个主题、方向或服务 (如 Kiro、Bedrock)，按 打基础 / 进阶 / 深入 / 专家 排好顺序，可以只看已有录像的场次，可标记 想看 / 已看，可导出 Markdown。
- **搜索**: 全文搜索加分面筛选 (包括 "已有录像")，筛选条件写在 URL 里，可以直接分享。
- **已有录像**: AWS Events 频道已发布录像的场次标为 "已有录像"，场次详情和卡片上的 "看录像" 直接打开这场的 YouTube 视频。
- **录像字幕**: 部分已有官方录像的场次 (目前是 5 场主题演讲和 30 场分组讲座) 提供中英对照字幕。点任意一句从那一刻播放，播放时当前句高亮跟随，视频下方也显示当前句，全屏时保留双语字幕。有整场要点、章节摘要、"发布了什么" 清单 (连到相关场次) 和标出章节与发布的时间轴，可以跨录像搜索中英文字幕，也可以复制某一刻的链接。布局可以切换为 专注视频 / 均衡 / 专注字幕。每场记住看到哪里，看到 90% 自动标为已看。英文字幕里拼错的产品名已校正，原字幕可以展开对照。

"已有录像" 是在 AWS Events 频道上按标题找到的真实视频。还没找到录像的场次，"通常有录像" 等说法是按往年 AWS 在 YouTube 发布录像的惯例推断的，不是官方信息，链接是 YouTube 搜索，不是具体视频。

## 数据

`scripts/sync.mjs` 调用目录页 (https://registration.awsevents.com/flow/awsevents/reinvent2026/eventcatalog/page/eventcatalog) 背后的公开接口，写出 `docs/data/sessions.json`。2973 条目录记录里，重复场 (`-R1`)、同步转播 (`-SC1`)、分流场 (`-OF1`) 和按天拆开的服务 (`-D1`) 是同一场内容，合并后得到 2027 场。

```sh
node scripts/sync.mjs            # 重新抓取并生成数据
node scripts/sync.mjs --offline  # 复用 .cache/raw.json，只重新生成
```

需要 Node 22 或更高版本，没有其他依赖。

`scripts/find_recordings.mjs` 从新到旧翻 AWS Events 频道 (https://www.youtube.com/@AWSEventsChannel/videos) 的上传列表，翻到比大会开幕早一周以上的视频为止，按标题对上场次 (先比规范化后的完整标题，再比相近标题，相近匹配还要求时长符合场次形式、赞助商一致)，并入 `transcripts/videos.json` 里登记的录像，写出 `docs/data/recordings.json`。可以随时重跑，已找到的录像会保留，只增加新上传的；这次没抓到的旧录像会用 oEmbed 查一下，已删除或设为私享的会去掉。相近匹配、冲突和没对上的视频列在 `.cache/recordings-review.txt`，建议每次重跑后看一眼。

```sh
node scripts/find_recordings.mjs            # 抓取频道列表并更新录像
node scripts/find_recordings.mjs --offline  # 复用 .cache/yt-uploads.json，只重新匹配
```

## 录像字幕

1. 在 `transcripts/videos.json` 里登记场次代码和 YouTube 视频 ID。
2. `node scripts/fetch_transcripts.mjs` 通过 [TranscriptAPI](https://transcriptapi.com) 下载英文字幕到 `transcripts/raw/`，优先人工字幕。需要 `TRANSCRIPTAPI_KEY` 环境变量，或写在 `~/.config/reinvent2026.env`。YouTube 会拦截云服务器和 GitHub Actions 的 IP，所以不直接访问 YouTube。备用方案是在家用网络上运行 `python3 scripts/fetch_captions.py`，输出格式相同。不花额度的办法是在 YouTube 视频页点"显示转写文稿"，把带 `[m:ss]` 时间的文字存到 `transcripts/pasted/<视频>.txt`，再运行 `node scripts/import_transcript.mjs <场次代码> <文件>`。它按 `docs/data/recordings.json` 找到视频并登记到 `transcripts/videos.json`。
3. `npm install && node scripts/talks.mjs` 用 Amazon Bedrock 上的 Claude Opus 5.5 分句、提取章节/发布/关键词、翻译、校正英文字幕里的产品名 (原文保留在 `en0`，规则在 `scripts/caption-edit.mjs`，每条修改记在 `.cache/talks/corrections.txt`) 并写整场要点，写出 `docs/data/talks/<视频>.json` 和 `docs/data/talks.json`。每次模型调用按输入哈希缓存在 `.cache/talks/`，重跑只处理变化的部分。
4. `node tools/talks-check.mjs` 检查输出的不变量 (时间有序、每句都有中文、关键词确实出现在对应句子里、相关场次存在于目录中)。

## 本地运行与验证

网页是纯静态文件，没有构建步骤。

```sh
python3 tools/serve_subpath.py 8743                        # 按 GitHub Pages 的子路径 /reinvent2026/ 提供服务
node tools/model-check.mjs                                 # 数据与推荐、学习路径逻辑的断言
node tools/drive.mjs http://127.0.0.1:8743/reinvent2026/   # 用无头 Chrome 跑界面检查 (有字幕和录像数据时共 211 项)，截图写到 .cache/shots/
```
