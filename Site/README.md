# TeamSpeak 3 音乐机器人

这是一个最小可运行的 TS3 频道音乐机器人骨架。它用
[TS3AudioBot](https://github.com/Splamy/TS3AudioBot) 作为真正连入语音频道并推送音频的
headless TeamSpeak 客户端，然后用本仓库里的脚本负责启动、配置和通过 Web API 控制播放。

> 重点：普通 ServerQuery 机器人不能发送或接收语音数据，所以不能只靠 ServerQuery 播放音乐。
> 播放音乐必须使用真实 TS3 客户端协议、TeamSpeak SDK，或者像 TS3AudioBot 这样的音频客户端。

## 目录

```text
.
├── docker-compose.yml        # 运行 TS3AudioBot
├── .env.example              # 本地配置模板
├── data/                     # TS3AudioBot 持久化数据和配置
├── scripts/                  # Windows PowerShell 运行脚本
└── tools/ts3ab.js            # Node Web API 控制台
```

## 第一次启动

0. 确认 Docker Desktop 已经启动，并检查本地环境：

   ```powershell
   .\scripts\check.ps1
   ```

   如果提示 WSL2 不能启动，用管理员 PowerShell 运行：

   ```powershell
   .\scripts\enable-wsl2.ps1
   ```

   然后重启 Windows。BIOS/UEFI 里也必须开启 CPU 虚拟化。

1. 复制环境配置：

   ```powershell
   Copy-Item .env.example .env
   ```

2. 生成 TS3AudioBot 的初始配置：

   ```powershell
   .\scripts\init.ps1
   ```

   按提示输入你的 TS3 服务器地址、机器人名字等信息。完成后按 `Ctrl+C` 退出初始化容器。

3. 打开 `data\ts3audiobot.toml`，确认 Web API 打开：

   ```toml
   [web]
   hosts = ["*"]
   port = 58913

   [web.api]
   enabled = true
   ```

4. 正式启动机器人：

   ```powershell
   .\scripts\up.ps1
   ```

5. 在 TeamSpeak 里私聊机器人：

   ```text
   !help
   !play https://example.com/song.mp3
   !stop
   ```

   如果你要让机器人进入指定频道，最简单的方式是在 TS3 客户端里把它移动过去，并给它对应权限。

## 用 Node 控制播放

先在 TeamSpeak 私聊机器人生成 API Token：

```text
!api token
```

它会返回类似：

```text
你的TS3唯一ID:一串Token
```

把整串填入 `.env`：

```env
TS3AB_API_TOKEN=你的TS3唯一ID:一串Token
```

然后可以从命令行控制：

```powershell
node .\tools\ts3ab.js play "https://example.com/song.mp3"
node .\tools\ts3ab.js queue
node .\tools\ts3ab.js next
node .\tools\ts3ab.js stop
node .\tools\ts3ab.js history 10
```

## 常用运维命令

```powershell
.\scripts\logs.ps1       # 看日志
.\scripts\down.ps1       # 停止机器人
.\scripts\restart.ps1    # 重启机器人
```

## 频道指令

先启动聊天桥接：

```powershell
npm run chat
```

机器人在频道/私聊里支持这些指令：

```text
!play <歌名|URL>        播放歌曲，默认网易云
!play -q <歌名 歌手|URL> 从 QQ 音乐播放
!qq <歌名 歌手|URL>     从 QQ 音乐播放
!play -b <歌名|URL>     从 Bilibili 播放
!pause                  暂停
!resume                 继续播放
!next                   下一首
!prev                   上一首
!stop                   停止并清空队列
!pl <ID>                播放网易云歌单
!al <ID>                播放网易云专辑
!ly                     查看完整歌词
!ly <页码>              查看指定歌词页
!now                    查看当前播放信息
!here                   把机器人拉到你所在频道
!clear                  清空剩余队列
!vol                    查看当前音量
!vol <0-100>            设置音量
```

如果要改机器人显示语言、昵称或频道名，直接编辑 `.env` 里的这些项，然后重新执行：

```powershell
.\scripts\configure-bot.ps1
.\scripts\restart.ps1
```

```env
TS3AB_BOT_NAME=老王的歌伎
TS3AB_BOT_LANGUAGE=en
TS3AB_DEFAULT_CHANNEL=老王的私人歌伎
TS3AB_IDLE_HOME_TIMEOUT=5m
```

## 下一步可以写什么

- 做一个网页点歌台：前端提交 URL，后端调用 `tools/ts3ab.js` 里同样的 API 逻辑。
- 做权限控制：只允许白名单用户点歌、切歌。
- 做歌单系统：把用户提交的 URL 存到数据库，然后按队列播放。
- 如果你真想从零写底层客户端，可以研究 Rust 的 `tsclientlib` 或 TeamSpeak SDK；但音频、Opus 编码、加密和 TS3 客户端状态机都要自己处理，工作量会明显大很多。
