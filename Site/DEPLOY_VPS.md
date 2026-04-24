# VPS Deployment

## Package

On Windows:

```powershell
.\scripts\package-vps.ps1
```

That creates a zip under `dist\`.

## Upload

Upload the generated zip to your VPS, then:

```bash
unzip ts3-music-bot-vps_*.zip
cd ts3-music-bot-vps_*
docker compose up -d
```

## Log Viewer

The log viewer runs in Docker as `ts3-log-viewer`.

- Internal port: `9999`
- External port: `${TS3AB_LOG_VIEWER_PORT:-9999}`

Set these in `.env` on the VPS if you want login protection:

```env
TS3AB_LOG_VIEWER_PORT=9999
TS3AB_LOG_VIEWER_USER=admin
TS3AB_LOG_VIEWER_PASSWORD=change-me
```

Then reverse proxy `tsmb.rtwilight.top` to `127.0.0.1:9999`.

Example nginx config:

- [deploy/tsmb.rtwilight.top.nginx.conf](D:/Site/deploy/tsmb.rtwilight.top.nginx.conf:1)

## TeamSpeak Blacklist Host

The Docker service already injects:

```text
0.0.0.0 blacklist2.teamspeak.com
```

If you also want to write it to the VPS host machine itself:

```bash
sudo sh scripts/apply-vps-hosts.sh
```
