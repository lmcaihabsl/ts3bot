import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";

const root = path.resolve(import.meta.dirname, "..");
loadDotEnv(path.join(root, ".env"));

const apiBase = (process.env.TS3AB_API_BASE || "http://localhost:58913").replace(/\/+$/, "");
const botId = process.env.TS3AB_BOT_ID || "0";
const cookiesPath = path.join(root, "config", "cookies.txt");

const usage = `
Usage:
  node tools/ts3ab.js play <url-or-query>
  node tools/ts3ab.js stop
  node tools/ts3ab.js pause
  node tools/ts3ab.js next
  node tools/ts3ab.js queue
  node tools/ts3ab.js history [count]
  node tools/ts3ab.js raw <command> [arg...]

Set TS3AB_API_BASE and TS3AB_API_TOKEN in .env first.
Set TS3AB_BOT_ID if you want to control a bot other than 0.
Get the token by sending "!api token" to the bot in TeamSpeak.
`.trim();

const [command, ...args] = process.argv.slice(2);

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});

async function main() {
  if (!command || command === "help" || command === "--help" || command === "-h") {
    console.log(usage);
    return;
  }

  const route = buildRoute(command, args);
  const result = await callApi(route);
  printResult(result);
}

function buildRoute(command, args) {
  switch (command) {
    case "play":
      requireArg(command, args, "url-or-query");
      return botCommand(["play", preparePlayable(args.join(" "))]);
    case "stop":
      return botCommand(["stop"]);
    case "pause":
      return botCommand(["pause"]);
    case "next":
      return botCommand(["next"]);
    case "queue":
      return botCommand(["info", "0", args[0] || "10"]);
    case "history":
      return botCommand(["history", "last", args[0] || "10"]);
    case "raw":
      requireArg(command, args, "command");
      return args;
    default:
      throw new Error(`Unknown command "${command}".\n\n${usage}`);
  }
}

function botCommand(parts) {
  return ["bot", "use", botId, "(", ...parts];
}

function preparePlayable(input) {
  if (!shouldPreResolve(input)) {
    return input;
  }

  const id = createHash("sha1").update(input).digest("hex").slice(0, 16);
  const outputTemplate = `/app/data/media/${id}.%(ext)s`;

  console.error(`Resolving with yt-dlp: ${input}`);

  const ytDlpArgs = [
    "exec",
    "ts3-music-bot",
    "yt-dlp",
    "--no-playlist",
    "--extract-audio",
    "--audio-format",
    "mp3",
    "--audio-quality",
    "5",
    "--output",
    outputTemplate,
    "--print",
    "after_move:filepath",
  ];

  if (fs.existsSync(cookiesPath)) {
    ytDlpArgs.push("--cookies", "/app/data/cookies.txt");
  }

  ytDlpArgs.push(input);

  const stdout = execFileSync(
    "docker",
    ytDlpArgs,
    { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] },
  );

  const resolvedPath = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .at(-1);

  if (!resolvedPath) {
    throw new Error("yt-dlp did not report a downloaded audio file.");
  }

  return path.posix.basename(resolvedPath);
}

function shouldPreResolve(input) {
  let url;

  try {
    url = new URL(input);
  } catch {
    return false;
  }

  const host = url.hostname.toLowerCase();

  return (
    host.endsWith("bilibili.com") ||
    host.endsWith("b23.tv") ||
    host.endsWith("music.163.com") ||
    host.endsWith("163.com")
  );
}

async function callApi(parts) {
  const url = `${apiBase}/api/${parts.map(encodeURIComponent).join("/")}`;
  const headers = {};
  const apiToken = getLatestEnvValue("TS3AB_API_TOKEN");

  if (apiToken) {
    headers.Authorization = `Basic ${Buffer.from(apiToken, "utf8").toString("base64")}`;
  }

  const response = await fetch(url, { headers });
  const contentType = response.headers.get("content-type") || "";
  const text = await response.text();
  const body = contentType.includes("application/json") && text ? JSON.parse(text) : text;

  if (!response.ok) {
    const message = typeof body === "string" ? body : JSON.stringify(body, null, 2);
    throw new Error(`TS3AudioBot API returned ${response.status} ${response.statusText}\n${message}`);
  }

  return body;
}

function printResult(result) {
  if (typeof result === "string") {
    console.log(result);
    return;
  }

  console.log(JSON.stringify(result, null, 2));
}

function requireArg(command, args, label) {
  if (args.length === 0) {
    throw new Error(`Command "${command}" requires <${label}>.\n\n${usage}`);
  }
}

function loadDotEnv(filePath) {
  if (!fs.existsSync(filePath)) {
    return;
  }

  const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);

  for (const line of lines) {
    const trimmed = line.trim();

    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }

    const index = trimmed.indexOf("=");

    if (index === -1) {
      continue;
    }

    const key = trimmed.slice(0, index).trim();
    const value = trimmed.slice(index + 1).trim();

    if (key) {
      process.env[key] = unquote(value);
    }
  }
}

function getLatestEnvValue(key) {
  const fileValues = readDotEnv(path.join(root, ".env"));

  if (Object.prototype.hasOwnProperty.call(fileValues, key)) {
    return fileValues[key];
  }

  return process.env[key] || "";
}

function readDotEnv(filePath) {
  const values = {};

  if (!fs.existsSync(filePath)) {
    return values;
  }

  const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);

  for (const line of lines) {
    const trimmed = line.trim();

    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }

    const index = trimmed.indexOf("=");

    if (index === -1) {
      continue;
    }

    const key = trimmed.slice(0, index).trim();
    const value = trimmed.slice(index + 1).trim();

    if (key) {
      values[key] = unquote(value);
    }
  }

  return values;
}

function unquote(value) {
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    return value.slice(1, -1);
  }

  return value;
}
