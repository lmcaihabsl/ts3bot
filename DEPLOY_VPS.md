# OpenWrt Docker 部署教程

这套项目包含 4 个服务：

- `ts3-music-bot`: TS3AudioBot 主机器人，Web/API 端口 `58913`
- `ts3-chat-bridge`: 监听 TS3 聊天命令，把 `!p`、`!q`、`!lyrics` 等转成播放动作
- `ts3-netease-api`: 网易云音乐 API，宿主端口 `3300`
- `ts3-log-viewer`: 日志查看页面，宿主端口 `9999`

## 1. OpenWrt 准备

先确认 OpenWrt 已安装 Docker 和 Compose 插件：

```sh
docker --version
docker compose version
```

如果没有 Compose，常见安装方式是：

```sh
opkg update
opkg install docker dockerd docker-compose
/etc/init.d/dockerd enable
/etc/init.d/dockerd start
```

不同 OpenWrt 固件包名可能不一样，以你固件的软件源为准。

## 2. 上传项目

建议放到空间较大的磁盘，例如：

```sh
mkdir -p /opt/ts3-music-bot
```

把本机 `D:\Site` 里的项目文件上传到 `/opt/ts3-music-bot`。如果用本项目自带打包脚本：

```powershell
powershell -ExecutionPolicy Bypass -File scripts\package-vps.ps1
```

然后把 `dist` 里生成的 zip 上传到 OpenWrt 并解压。

## 3. 配置 .env

在 OpenWrt 项目目录里编辑 `.env`：

```sh
cd /opt/ts3-music-bot
vi .env
```

重点检查这些值：

```env
TS3AB_SERVER_ADDRESS=vip.ts3.la:9532
TS3AB_BOT_NAME=老王的歌伎
TS3AB_DEFAULT_CHANNEL=老王的私人歌伎
TS3AB_API_TOKEN=
```

`TS3AB_API_TOKEN` 需要机器人连上 TS 后，在 TeamSpeak 里对机器人发送：

```text
!api token
```

然后把返回的内容按这个格式填入 `.env`：

```env
TS3AB_API_TOKEN=你的TS3唯一ID:机器人返回的token
```

注意：这个 token 是密钥，不要发到公开仓库或聊天截图里。

## 4. 生成机器人配置

Windows 本机可以用：

```powershell
powershell -ExecutionPolicy Bypass -File scripts\configure-bot.ps1
```

OpenWrt 上没有 PowerShell 时，最简单的办法是在 Windows 配好后再上传。确认这个文件里中文正常：

```sh
cat config/bots/default/bot.toml
```

至少应看到：

```toml
run = true
address = "vip.ts3.la:9532"
name = "老王的歌伎"
channel = "老王的私人歌伎"
```

## 5. 启动

```sh
cd /opt/ts3-music-bot
chown -R 1001:1001 config/bots
chown 1001:1001 data/ts3audiobot.toml config/cookies.txt config/qqmusic-cookies.txt
docker compose up -d
```

说明：`igorferreir4/ts3audiobot:stable` 容器默认以 `uid=1001(ts3bot)` 运行。如果上传后的 `config/bots`、`data/ts3audiobot.toml` 或 cookies 文件仍是 `root:root`，容器通常能读取配置，但会在日志里报 `An error occoured saving the bot config.`，因为它无法把 bot 配置写回宿主机。

查看状态：

```sh
docker compose ps
docker compose logs -f ts3-music-bot
```

成功时日志里应出现：

```text
Bot "default" connecting to "vip.ts3.la:9532"
Client connected.
```

## 6. 验证

在 OpenWrt 或同局域网机器访问：

- TS3AudioBot Web: `http://OpenWrt-IP:58913/`
- 日志面板: `http://OpenWrt-IP:9999/`
- 网易云 API: `http://OpenWrt-IP:3300/login/status`

在项目目录测试 API：

```sh
node tools/ts3ab.js queue
```

如果返回 `401 Unauthorized`，说明 `.env` 里的 `TS3AB_API_TOKEN` 不是当前机器人/数据库生成的 token，需要重新在 TS 里发送 `!api token`。

## 7. 常用维护命令

```sh
docker compose logs -f ts3-music-bot
docker compose logs -f ts3-chat-bridge
docker compose restart
docker compose down
docker compose pull
docker compose up -d
```

如果仍看到 `An error occoured saving the bot config.`，先检查：

```sh
ls -ln config/bots/default/bot.toml data/ts3audiobot.toml
docker exec ts3-music-bot id
```

期望宿主机文件可由 `1001:1001` 写入，容器内用户显示 `uid=1001(ts3bot)`。

## 8. 本机测试结果记录

在 Windows Docker Desktop 本机测试时：

- `ts3-music-bot` 可以启动，Web `58913` 返回 200
- `ts3-log-viewer` 可以启动，Web `9999` 返回 200
- `ts3-netease-api` 可以启动，`/login/status` 返回 200
- 机器人已连接 `vip.ts3.la:9532`
- 已修复 `ts3-chat-bridge` 在容器里执行 `docker` 时的 `EACCES` 问题
- 当前剩余问题：`.env` 里的 `TS3AB_API_TOKEN` 返回 401，需要重新生成
## 9. Domain Resolution Troubleshooting

If the bot log shows:

```text
Could not connect: custom_error: the command failed to execute: Could not read or resolve address.
```

Check whether the TeamSpeak host resolves correctly on OpenWrt:

```sh
nslookup vip.ts3.la
```

If DNS is unstable inside OpenWrt or Docker, temporarily replace the hostname with a direct IP in both `.env` and `config/bots/default/bot.toml`, for example:

```env
TS3AB_SERVER_ADDRESS=198.19.0.48:9532
```

Then restart:

```sh
docker compose down
docker compose up -d
docker compose logs -f ts3-music-bot
```

Use the direct IP only as a workaround. If the server IP changes later, switch back to the correct hostname or update the IP again.

## 10. OpenWrt UDP Timeout Workaround

If the bot resolves the address but only loops on reconnect messages like:

```text
Trying to reconnect because of Timeout.
```

the usual cause on OpenWrt is Docker bridge networking timing out on TeamSpeak UDP traffic. This repo includes a host-network override for that case:

```sh
docker compose -f docker-compose.yml -f docker-compose.hostnet.yml down
docker compose -f docker-compose.yml -f docker-compose.hostnet.yml up -d
docker compose -f docker-compose.yml -f docker-compose.hostnet.yml logs -f ts3-music-bot
```

This makes the services use the host network stack instead of the Docker bridge, which is often more reliable for TeamSpeak on OpenWrt.

Note: in `host` network mode, `ts3-netease-api` listens on the container's native port `3000`, so `TS3AB_NETEASE_API_BASE` must be `http://127.0.0.1:3000` rather than `3300`.
