# Gemini Deployment Handoff

This repository is a TeamSpeak 3 music bot project that must be deployed on a Linux VPS with Docker Compose.

Your job is to deploy the project from the provided zip package and make sure the services are healthy.

## Expected services

The compose stack contains these services:

1. `ts3-music-bot`
2. `ts3-netease-api`
3. `ts3-log-viewer`

## Important deployment notes

1. Do not deploy only `docker-compose.yml`.
   The following files and folders are required together:
   - `docker-compose.yml`
   - `.env`
   - `package.json`
   - `tools/log-viewer.js`
   - `web/`
   - `config/`
   - `data/`
   - `scripts/`
   - `deploy/`

2. The log viewer must run on port `9999`, not `8080`.

3. The bot container should inject this host override:

```text
0.0.0.0 blacklist2.teamspeak.com
```

4. The nginx reverse proxy target for the log viewer must be:

```text
http://127.0.0.1:9999
```

## Deployment steps

### 1. Install dependencies on the VPS

For Ubuntu or Debian:

```bash
sudo apt update
sudo apt install -y docker.io docker-compose-plugin nginx unzip
sudo systemctl enable docker
sudo systemctl start docker
```

### 2. Upload and extract the package

Assume the zip has already been uploaded to the VPS:

```bash
cd /root
unzip ts3-music-bot-vps_*.zip
cd ts3-music-bot-vps_*
```

### 3. Verify the expected files exist

These paths must exist before starting the stack:

```bash
ls -lah docker-compose.yml
ls -lah .env
ls -lah package.json
ls -lah tools/log-viewer.js
ls -lah web
ls -lah config
```

### 4. Review `.env`

At minimum, confirm these values are correct:

```env
TS3AB_SERVER_ADDRESS=vip.ts3.la:9532
TS3AB_BOT_NAME=老王的歌伎
TS3AB_DEFAULT_CHANNEL=老王的私人歌伎
TS3AB_LOG_VIEWER_PORT=9999
TS3AB_LOG_VIEWER_USER=admin
TS3AB_LOG_VIEWER_PASSWORD=change-me
TS3AB_API_TOKEN=...
```

### 5. Start the stack

```bash
docker compose up -d
docker compose ps
```

### 6. Validate the log viewer

```bash
curl http://127.0.0.1:9999/healthz
docker compose logs --tail 100 ts3-log-viewer
```

Healthy response:

```json
{"ok":true}
```

### 7. Validate the bot stack

```bash
docker compose logs --tail 200 ts3-music-bot
docker compose logs --tail 100 ts3-netease-api
```

## Nginx reverse proxy

Use this server block:

```nginx
server {
    listen 80;
    server_name tsmb.rtwilight.top;

    location / {
        proxy_pass http://127.0.0.1:9999;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

Then test and reload nginx:

```bash
sudo nginx -t
sudo systemctl reload nginx
```

## Optional host-level TeamSpeak blacklist

If needed on the VPS host itself:

```bash
sudo sh scripts/apply-vps-hosts.sh
```

## Troubleshooting checklist

If `ts3-log-viewer` restarts:

1. Confirm `tools/log-viewer.js` exists.
2. Confirm `package.json` exists and includes `"type": "module"`.
3. Confirm no reverse proxy is still pointing to `8080`.
4. Confirm the compose service maps `9999:9999`.

If `ts3-music-bot` restarts:

1. Inspect:
   ```bash
   docker compose logs --tail 200 ts3-music-bot
   ```
2. Confirm `config/bots/default/bot.toml` exists.
3. Confirm `.env` has the correct server address and bot settings.
4. Confirm `data/ts3audiobot.toml` exists and is mounted.

## Final verification

Deployment is complete only when all of these are true:

1. `docker compose ps` shows all three services running.
2. `curl http://127.0.0.1:9999/healthz` returns `{"ok":true}`.
3. `tsmb.rtwilight.top` loads the log viewer page.
4. The TeamSpeak bot is connected and visible in the configured channel.
