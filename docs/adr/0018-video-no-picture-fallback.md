# 0018 HEVC 视频预览只有声音的兜底

日期：2026-12-16

## 现象

某些 HEVC（hvc1）视频在预览里能出声、进度也在走，但画面全黑：
`<video>` 的 `readyState=4`、`videoWidth=0`、`videoHeight=0`，且不触发 `error`。

## 根因

原逻辑只凭 `loadeddata` 或 `error` 判断“浏览器能不能播”。对这类视频，
Chromium/WebView2 能解出音轨并触发 `loadeddata`，因此 `ok=true`，看门狗和
`onerror` 都不会去调 ffmpeg 兜底。

## 修复

- `ui/js/03-render.js` 的 `playInline()`：
  - `loadedmetadata` / `loadeddata` 时额外检查 `videoWidth`，为 0 视为无画面，
    暂停原视频并立即 `askPrepare`；
  - 看门狗超时与 `onerror` 共用同一个 `fallback`，先清掉定时器再兜底；
  - 兜底开始后由原有 `videoState=live` 接管切换成边转边播流。
- `src/video.rs` 边转边播的 H.264 编码器不再固定 `libx264`：
  - 新增 `h264_encoder()`，启动时用 0.2s 黑帧探测 `h264_nvenc`、`h264_qsv`，
    都不可用再回退 `libx264`（`OnceLock` 缓存探测结果）；
  - `h264_nvenc` 用 `-preset p1 -tune ll -rc vbr -cq 24`，`h264_qsv` 用
    `-preset veryfast -global_quality 24`，libx264 保持原参数；
  - 实测 960x720 HEVC 2 分 06 秒视频：libx264 veryfast 约 0.88x 实时（会卡），
    nvenc 约 3x 实时，边转边播可顺畅放完。

## 验证

实机 CDP 验证：选中该 HEVC 文件后 1s 内自动触发 `video_prepare`，约 10s 内切到
边转边播流，`videoWidth=960`、`videoHeight=720`，`currentTime` 连续前进、
`buffered.end` 始终领先播放点；`dist\cache` 在退出时照常清空。