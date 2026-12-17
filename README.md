# 谱映 ScoreFilm

[打开网页应用](https://peiwen272727.github.io/scorefilm/) · [Codex 技能](#codex-技能) · [示例乐谱](./static/example.pdf) · [示例对谱视频](./static/example.mp4)

将本地演唱或演奏视频转成 **PDF 乐谱** 和 **1080p 原声同步对谱视频**。在浏览器内完成分析、合成与核对，不需要账号、API 密钥或后端服务器。

![谱映的上传和转谱设置界面](./docs/studio.jpg)

## 使用

1. 用桌面 Chrome 或 Edge 打开 [ScoreFilm](https://peiwen272727.github.io/scorefilm/)，选择或拖入一段带声音的视频。推荐 H.264 画面和 AAC 音轨的 MP4。
2. 根据素材自动识别或指定 1–4 个声部。混声合唱可选 SATB，拍号默认 4/4，速度可自动估计或填写 BPM。
3. 勾选 PDF、MP4 或两者，点击「开始转谱」。处理期间保持标签页打开。
4. 在结果页翻阅乐谱、播放对谱视频，下载需要的文件。刷新或关闭页面会释放本次结果。

可直接点击「微光练习曲」体验钢琴二声部示例。页面使用浏览器从本站获取的脚本、字体、模型和示例文件。用户选择的音视频不会发往服务器。此仓库只包含自制演示素材。

## Codex 技能

[查看技能源码](./skills/choir-score-sync) · [下载技能 ZIP](https://github.com/peiwen272727/scorefilm/releases/download/choir-score-sync-v1.0.0/choir-score-sync.zip) · [版本说明](https://github.com/peiwen272727/scorefilm/releases/tag/choir-score-sync-v1.0.0)

如果你使用 Codex，可以安装 `choir-score-sync`，在本机分析视频、按声部校订乐谱，并从同一份谱面导出 PDF 和对谱视频。网页可以独立使用，无需安装此技能。

**安装**　在 Codex 对话里发送下面这句话。

```text
请用 $skill-installer 安装 https://github.com/peiwen272727/scorefilm/tree/main/skills/choir-score-sync
```

也可以下载 ZIP，解压后把包含 `SKILL.md` 的 `choir-score-sync` 文件夹放进 `$CODEX_HOME/skills/`，默认路径为 `~/.codex/skills/`。下一轮对话中，附上音乐视频并发送以下指令。

```text
用 $choir-score-sync 给这段演唱视频扒谱。请听校各声部，保留原声，生成逐音高亮的完整 MP4 和配套 PDF 乐谱，并逐帧核对。
```

**运行环境**　需要 Python 3.11+、NumPy、Pillow、支持 libx264 的 FFmpeg 7+ 和中文字体。导出 PDF 需 ReportLab。安装 ONNX Runtime 可启用随包提供的 Basic Pitch 模型。详见[依赖与环境检查](./skills/choir-score-sync/references/runtime.md)和[听校与谱面格式](./skills/choir-score-sync/references/score.md)。

## 输出和核对

- **PDF** 同行显示五线谱和简谱，按声部与小节排版。
- **MP4** 左上保留原画面，右上显示音名和节拍，下面逐声部高亮。橙圈表示正在发声，青框表示休止。
- **音轨与画面** 以视频时间戳定位每帧。AAC 和 MP3 尝试直接封装并检查音频包及时间戳，其他音轨在浏览器支持时转码为 AAC。成片再次解码，检查各帧高亮位置和时间。若视频导出失败，已完成的 PDF 仍可下载。

自动谱是听写初稿。逐帧核对能验证显示时序，无法证明每个音或声部归属都正确。作品使用十六分音符网格，复杂变拍、密集伴奏、重叠人声和装饰音需另行听校。当前版本不自动转写歌词。编解码能力依浏览器与设备而异，长视频会占用较多时间和内存。

## 本地开发

使用 Node.js 24 和 pnpm 11，在仓库根目录执行

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm test
pnpm dev
```

访问 [本地工作台](http://127.0.0.1:4173/scorefilm/)。运行 `pnpm build` 将网页输出至 `dist/`，可部署到 HTTPS 静态站点。使用 Pages 子路径时也无需修改资源路径。不要直接双击 HTML 文件运行。

## 工程结构

| 文件 | 功能 |
| --- | --- |
| `src/media.js` | 读入音视频、按帧合成、音轨及标记核对 |
| `src/analysis-worker.js` | 频谱与 Basic Pitch 融合、起音和速度估计、分声部 |
| `src/notation.js`、`src/staff.js` | 音符时值、谱面和升降记号 |
| `src/score.js`、`src/score-pdf.js` | 同步高亮、乐谱预览和 PDF |
| `src/app.js` | 文件选择、进度、取消、预览和下载 |

## 第三方组件

模型来自 [Spotify Basic Pitch](https://github.com/spotify/basic-pitch)（[Apache 2.0](./static/assets/Basic-Pitch-LICENSE.txt)，[版权声明](./static/assets/Basic-Pitch-NOTICE.txt)）。乐谱字形来自 [Bravura](https://github.com/steinbergmedia/bravura)（[SIL OFL](./static/assets/Bravura-LICENSE.txt)）。浏览器推理使用 [ONNX Runtime Web](https://github.com/microsoft/onnxruntime)（[MIT](./static/assets/ONNX-Runtime-LICENSE.txt)）。媒体处理来自 [Mediabunny](https://github.com/Vanilagy/mediabunny)（MPL 2.0，保留其源码与许可证，版本固定在锁文件中）。
