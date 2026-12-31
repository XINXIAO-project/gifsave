# gifsave

保存 X 帖子里的动图和视频，可以剪辑、裁切、加文字，导出 GIF、WebP、MP4 或图片。剪辑和导出都在浏览器里完成。

**在线使用：<https://xinxiao-project.github.io/gifsave/>**

打开就能用，不用安装，也不用注册。

## 在自己电脑上运行

双击 `启动.bat`，浏览器会自动打开页面。需要先装好 [Node.js](https://nodejs.org/)。关掉黑色窗口就是退出。

不能直接双击 `web/index.html`，浏览器不允许这样打开的页面加载程序。

## 功能

- 读取 X 帖子链接，或打开本地的 GIF、WebP、视频
- 剪辑：截取、分割、多段拼接、排序，倒放、来回、0.5 到 3 倍速
- 画面：裁切、左右翻转、色调
- 文字：横排或竖排，可以只在某一段出现；文字水印会自动带到下一个素材
- 导出：GIF、动态 WebP、MP4、单帧 PNG，可以设文件大小上限
- 最近打开的 12 个素材会留在浏览器里，可以继续编辑

## 快捷键

| 按键 | 作用 |
| --- | --- |
| 空格 | 播放或暂停 |
| ← → | 逐帧移动，按住 Shift 一次一秒 |
| I / O | 把当前位置设为片段的起点或终点 |
| S | 在当前位置分割 |
| Ctrl+Z / Ctrl+Y | 撤销、重做 |

## 部署

`web/` 是纯静态目录，没有后端，也不用构建。推送到 `main` 分支后，GitHub Actions 会自动把它发布到 GitHub Pages。也可以把整个目录上传到其他静态托管（需要 HTTPS）。

## 文件

| 文件 | 作用 |
| --- | --- |
| `web/app.js` | 页面流程和状态。画质档位、大小上限、速度选项都在开头 |
| `web/project.js` | 一次剪辑的全部设置、时间线计算、撤销记录 |
| `web/compose.js` | 画出成品的一帧：裁切、色调、文字、水印。预览和导出共用 |
| `web/worker.js` | 后台任务：解码，导出 GIF、WebP、MP4 和单帧 |
| `web/webp.js`、`web/stretch.js` | 动态 WebP 封装；变速不变调 |
| `web/stage.js`、`web/strip.js` | 预览画面和时间轴 |
| `web/shelf.js` | 「最近打开」，存在浏览器的 IndexedDB 里 |
| `web/demo.js`、`web/scene.js` | 首页的功能演示，以及演示和示例共用的小船画面，由代码画出 |
| `web/x.js` | 识别链接、查询帖子、下载媒体 |
| `web/vendor/` | [mediabunny](https://mediabunny.dev/)（MPL-2.0）和 [gifenc](https://github.com/mattdesl/gifenc)（MIT） |

## 已知限制

- 帖子信息来自第三方服务 FxTwitter。它停服或改接口时，链接会读不了，本地文件不受影响。
- 只能读公开帖子，`t.co` 短链需要先手动打开。
- 建议用最新版 Chrome 或 Edge。其他浏览器没有测试过。
- 导入带透明背景的动图时，透明区域会填成白色。
- 单个超过 80 MB 的素材不会进「最近打开」。清除浏览器数据会一起清掉。
