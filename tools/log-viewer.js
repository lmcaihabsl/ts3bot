import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { Buffer } from "node:buffer";

const root = path.resolve(import.meta.dirname, "..");
loadDotEnv(path.join(root, ".env"));

const host = process.env.TS3AB_LOG_VIEWER_HOST || "0.0.0.0";
const port = Number.parseInt(process.env.TS3AB_LOG_VIEWER_PORT || "9999", 10);
const authUser = process.env.TS3AB_LOG_VIEWER_USER || "";
const authPassword = process.env.TS3AB_LOG_VIEWER_PASSWORD || "";
const logsDir = path.join(root, "data", "logs");
const webDir = path.join(root, "web");
const latestMetaPath = path.join(logsDir, "chat-bridge.latest.json");

const server = http.createServer((request, response) => {
  try {
    if (!authorize(request, response)) {
      return;
    }

    const url = new URL(request.url || "/", `http://${request.headers.host || "localhost"}`);

    if (request.method === "GET" && url.pathname === "/healthz") {
      return sendJson(response, 200, { ok: true });
    }

    if (request.method === "GET" && url.pathname === "/api/logs") {
      return sendJson(response, 200, {
        latest: readLatestMeta(),
        files: listLogFiles(),
      });
    }

    if (request.method === "GET" && url.pathname === "/api/log") {
      const file = sanitizeLogFileName(url.searchParams.get("file") || "");
      const maxBytes = clampNumber(url.searchParams.get("bytes"), 200_000, 1_000, 2_000_000);

      if (!file) {
        return sendJson(response, 400, { error: "Missing file query parameter." });
      }

      return sendJson(response, 200, {
        file,
        content: readLogTail(file, maxBytes),
      });
    }

    if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
      return sendFile(response, path.join(webDir, "index.html"), "text/html; charset=utf-8");
    }

    if (request.method === "GET" && url.pathname === "/app.js") {
      return sendFile(response, path.join(webDir, "app.js"), "application/javascript; charset=utf-8");
    }

    if (request.method === "GET" && url.pathname === "/app.css") {
      return sendFile(response, path.join(webDir, "app.css"), "text/css; charset=utf-8");
    }

    sendJson(response, 404, { error: "Not found." });
  } catch (error) {
    sendJson(response, 500, { error: error.message || "Internal server error." });
  }
});

server.listen(port, host, () => {
  console.log(`TS3 log viewer listening on http://${host}:${port}`);
  console.log(`Log directory: ${logsDir}`);
});

function authorize(request, response) {
  if (!authUser && !authPassword) {
    return true;
  }

  const header = request.headers.authorization || "";

  if (!header.startsWith("Basic ")) {
    response.writeHead(401, {
      "WWW-Authenticate": 'Basic realm="TS3 Music Bot Logs"',
    });
    response.end("Authentication required.");
    return false;
  }

  const decoded = Buffer.from(header.slice(6), "base64").toString("utf8");
  const separator = decoded.indexOf(":");
  const user = separator >= 0 ? decoded.slice(0, separator) : decoded;
  const password = separator >= 0 ? decoded.slice(separator + 1) : "";

  if (user !== authUser || password !== authPassword) {
    response.writeHead(401, {
      "WWW-Authenticate": 'Basic realm="TS3 Music Bot Logs"',
    });
    response.end("Authentication required.");
    return false;
  }

  return true;
}

function listLogFiles() {
  if (!fs.existsSync(logsDir)) {
    return [];
  }

  return fs
    .readdirSync(logsDir, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => {
      const fullPath = path.join(logsDir, entry.name);
      const stat = fs.statSync(fullPath);
      return {
        name: entry.name,
        size: stat.size,
        modifiedAt: stat.mtime.toISOString(),
      };
    })
    .sort((left, right) => right.modifiedAt.localeCompare(left.modifiedAt));
}

function readLatestMeta() {
  if (!fs.existsSync(latestMetaPath)) {
    return null;
  }

  try {
    return JSON.parse(fs.readFileSync(latestMetaPath, "utf8").replace(/^\uFEFF/, ""));
  } catch {
    return null;
  }
}

function sanitizeLogFileName(value) {
  const name = path.basename(String(value || ""));

  if (!name || name.includes("..")) {
    return "";
  }

  const fullPath = path.join(logsDir, name);

  if (!fullPath.startsWith(logsDir)) {
    return "";
  }

  return fs.existsSync(fullPath) ? name : "";
}

function readLogTail(file, maxBytes) {
  const fullPath = path.join(logsDir, file);
  const stat = fs.statSync(fullPath);
  const start = Math.max(0, stat.size - maxBytes);
  const buffer = Buffer.alloc(stat.size - start);
  const fd = fs.openSync(fullPath, "r");

  try {
    fs.readSync(fd, buffer, 0, buffer.length, start);
  } finally {
    fs.closeSync(fd);
  }

  return buffer.toString("utf8");
}

function sendFile(response, filePath, contentType) {
  if (!fs.existsSync(filePath)) {
    return sendJson(response, 404, { error: "Not found." });
  }

  response.writeHead(200, {
    "Content-Type": contentType,
    "Cache-Control": "no-store",
  });
  response.end(fs.readFileSync(filePath));
}

function sendJson(response, statusCode, payload) {
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  response.end(JSON.stringify(payload));
}

function clampNumber(value, fallback, min, max) {
  const parsed = Number.parseInt(String(value || ""), 10);

  if (!Number.isFinite(parsed)) {
    return fallback;
  }

  return Math.max(min, Math.min(max, parsed));
}

function loadDotEnv(filePath) {
  if (!fs.existsSync(filePath)) {
    return;
  }

  const content = fs.readFileSync(filePath, "utf8");

  for (const sourceLine of content.split(/\r?\n/)) {
    const line = sourceLine.trim();

    if (!line || line.startsWith("#")) {
      continue;
    }

    const match = line.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);

    if (!match) {
      continue;
    }

    const [, key, rawValue] = match;

    if (process.env[key] !== undefined) {
      continue;
    }

    process.env[key] = rawValue.replace(/^['"]|['"]$/g, "");
  }
}
