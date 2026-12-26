# 播刻 · 播客剪辑

Windows 桌面版播客音频剪辑工具。直接双击 `dist/Podcut.exe` 即可启动；电脑需要安装 Chrome 或 Edge。程序使用本地回环地址提供界面，不依赖在线网页，也不需要 Node、Python 或 FFmpeg。

## 现有功能

- 导入 MP3、M4A、WAV、AAC、FLAC、OGG 等常见音频，并显示录音波形。
- 对接 Whisper 风格的音频转写接口，生成带时间戳的词句；拖选文字并按 `Backspace` 或 `Delete`，同步剪掉对应录音。
- 试听剪辑结果、调整播放速度、恢复原始文字。
- 添加背景音乐，调节音量、渐入渐出，并选择是否循环铺满成片。
- 导出 16-bit WAV 成片，保存及重新打开播刻工程文件。

## 第一次使用

1. 首次部署运行 `./setup-offline.ps1`。它会下载 whisper.cpp Windows CPU 运行包和量化 Whisper small 模型（约 190 MB）；只需下载一次。
2. 启动 `dist/Podcut.exe`，导入主录音。
3. 点击「开始识别」。默认使用本地 Whisper small，音频不会上传；识别完成后拖选不需要的词句并删除。
4. 如果确实要使用在线服务，点击「语音转文字」旁的齿轮，把识别方式切换为「在线 API」，再填写 URL、模型名称和 API Key。
5. 添加背景音乐，配置音量、渐入渐出和循环选项。
6. 点击右上角「导出音频」。

本地识别使用 whisper.cpp 和量化 `small` 模型，首次准备模型需要联网，之后识别可以完全离线进行，也不需要 API Key。small 模型会占用约 190 MB 磁盘空间和较多 CPU；较长录音可能需要几分钟。播放和混音均在本机完成。

使用在线服务时，识别会把音频发送到设置的 URL；API Key 在程序运行期间仅保存在内存中，不写进工程文件。

如果在线转写请求报 HTTPS/TLS 安全通道错误，可以切回「本地 Whisper（离线）」避免网络依赖。若仍要使用在线 API，通常需要检查 API 域名的网络连接、代理/防火墙或证书校验；程序不会跳过证书验证或降低 TLS 安全级别。

## 重新编译

在 Windows PowerShell 中从项目目录运行：

```powershell
./build.ps1
./dist/Podcut.exe --self-test
```

如需单独生成诊断版而不覆盖正在运行的 `Podcut.exe`：

```powershell
./build.ps1 -OutputName 'Podcut-TLS诊断版.exe'
```

编译只使用 Windows 自带 .NET Framework C# 编译器和系统组件。
