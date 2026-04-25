# 给 Gemini 的协作说明

你正在协助部署一个 TeamSpeak 3 音乐机器人项目。项目路径通常是 `/opt/ts3-music-bot`，Windows 本机路径是 `D:\Site`。

## 项目概要

服务由 `docker-compose.yml` 管理：

- `ts3-music-bot`: TS3AudioBot 主服务，端口 `58913`
- `ts3-chat-bridge`: Node.js 聊天桥接器，读取 TS3AudioBot 日志并响应 TS 聊天命令
- `ts3-netease-api`: 网易云音乐 API，端口 `3300`
- `ts3-log-viewer`: 简易日志查看面板，端口 `9999`

关键配置：

- `.env`: 环境变量和 API token
- `config/bots/default/bot.toml`: 单个机器人实例配置
- `data/ts3audiobot.toml`: TS3AudioBot 全局配置
- `tools/ts3ab-chat-bridge.js`: 聊天命令逻辑
- `tools/ts3ab.js`: 本地 API 控制命令

## 当前已知状态

本机测试已经完成到这个程度：

- Docker Compose 可以启动主服务
- TS3AudioBot Web 页面 `http://localhost:58913/` 返回 200
- 日志面板 `http://localhost:9999/` 返回 200
- 网易云 API `http://localhost:3300/login/status` 返回 200
- TS3AudioBot 日志显示 `Client connected.`
- `ts3-chat-bridge` 已修复 Docker CLI 权限问题，目前应保持 `Up`

当前需要用户处理的点：

- `.env` 中 `TS3AB_API_TOKEN` 对当前 TS3AudioBot 返回 `401 Unauthorized`
- 需要在 TeamSpeak 里对机器人发送 `!api token`，把返回的新 token 写回 `.env`

## 不要泄露的内容

不要在回复里明文展示：

- `TS3AB_API_TOKEN`
- `config/bots/default/bot.toml` 里的 `[connect.identity] key`
- cookies 文件内容

可以说“token 无效”或“identity 已保留”，但不要贴原文。

## 推荐部署步骤

1. 确认 OpenWrt 有 Docker 和 Compose：

```sh
docker --version
docker compose version
```

2. 上传项目到：

```sh
/opt/ts3-music-bot
```

3. 检查 `.env`：

```sh
cd /opt/ts3-music-bot
cat .env
```

重点字段：

```env
TS3AB_SERVER_ADDRESS=vip.ts3.la:9532
TS3AB_BOT_NAME=老王的歌伎
TS3AB_DEFAULT_CHANNEL=老王的私人歌伎
TS3AB_API_TOKEN=
```

4. 启动：

```sh
docker compose up -d
docker compose ps
docker compose logs -f ts3-music-bot
```

如果日志里出现 `An error occoured saving the bot config.`，先修正挂载文件权限，再重启：

```sh
chown -R 1001:1001 config/bots
chown 1001:1001 data/ts3audiobot.toml config/cookies.txt config/qqmusic-cookies.txt
docker compose up -d
```

原因：`igorferreir4/ts3audiobot:stable` 默认不是 root 运行，而是 `uid=1001(ts3bot)`；当前 `docker-compose.yml` 又把 `./config/bots` 和 `./data/ts3audiobot.toml` 直接 bind mount 进容器，所以宿主机文件如果还是 `root:root`，机器人就能读不能写。

5. 判断成功：

日志里应有：

```text
Bot "default" connecting to "vip.ts3.la:9532"
Client connected.
```

6. token 验证：

```sh
node tools/ts3ab.js queue
```

如果是 `401 Unauthorized`，指导用户重新在 TS3 里发送：

```text
!api token
```

再把新 token 写入 `.env`，然后：

```sh
docker compose restart ts3-chat-bridge
```

## 常见问题

`ts3-chat-bridge` 一直重启：

```sh
docker compose logs ts3-chat-bridge
```

如果看到 `spawn docker EACCES`，确认 `docker-compose.yml` 里 chat bridge 的命令是：

```yaml
command: ["sh", "-lc", "apk add --no-cache docker-cli >/dev/null && node tools/ts3ab-chat-bridge.js"]
```

并且只挂载 Docker socket：

```yaml
- /var/run/docker.sock:/var/run/docker.sock
```

不要再挂载宿主机 `/usr/bin/docker` 到容器里。

中文乱码：

- `.env` 和 `config/bots/default/bot.toml` 必须是 UTF-8
- 如果 `bot.toml` 乱码，在 Windows 运行 `scripts\configure-bot.ps1` 重新生成后再上传

API 401：

- token 不是当前机器人数据库生成的
- 在 TS3 里重新发 `!api token`
- 不要猜 token，不要复用旧目录旧容器的 token
## Address Resolution Failure

If the log contains `Could not read or resolve address`, treat `TS3AB_SERVER_ADDRESS` as the first suspect.

- Run `nslookup vip.ts3.la` on OpenWrt.
- If DNS resolution is unstable, temporarily change the server address to a direct IP such as `198.19.0.48:9532`.
- Restart the stack and watch `docker compose logs -f ts3-music-bot`.

## UDP Timeout On OpenWrt

If the bot starts, resolves the server address, and then only shows reconnect messages caused by `Timeout`, try the host-network override included in this repo:

```sh
docker compose -f docker-compose.yml -f docker-compose.hostnet.yml down
docker compose -f docker-compose.yml -f docker-compose.hostnet.yml up -d
docker compose -f docker-compose.yml -f docker-compose.hostnet.yml logs -f ts3-music-bot
```

This avoids Docker bridge networking for TeamSpeak UDP traffic.

Note: when using `docker-compose.hostnet.yml`, the NetEase API is reached at `http://127.0.0.1:3000`, not `3300`.
