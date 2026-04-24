const state = {
  files: [],
  currentFile: "",
  follow: true,
  timer: null,
};

const fileList = document.getElementById("fileList");
const latestBlock = document.getElementById("latestBlock");
const currentFile = document.getElementById("currentFile");
const statusText = document.getElementById("statusText");
const logOutput = document.getElementById("logOutput");
const refreshListButton = document.getElementById("refreshListButton");
const refreshContentButton = document.getElementById("refreshContentButton");
const followToggle = document.getElementById("followToggle");
const byteInput = document.getElementById("byteInput");

refreshListButton.addEventListener("click", () => void refreshLogs(true));
refreshContentButton.addEventListener("click", () => void refreshCurrentLog(true));
followToggle.addEventListener("change", () => {
  state.follow = followToggle.checked;
  startPolling();
});

byteInput.addEventListener("change", () => {
  byteInput.value = String(clampBytes(byteInput.value));
  void refreshCurrentLog(true);
});

void refreshLogs(true);
startPolling();

async function refreshLogs(forceContentRefresh = false) {
  setStatus("正在读取日志列表...");

  const payload = await fetchJson("/api/logs");
  state.files = payload.files || [];
  renderLatest(payload.latest);
  renderFileList();

  if (!state.currentFile && state.files.length) {
    state.currentFile = pickDefaultFile(payload.latest, state.files);
  }

  if (forceContentRefresh && state.currentFile) {
    await refreshCurrentLog(true);
    return;
  }

  setStatus("");
}

async function refreshCurrentLog(forceScroll = false) {
  if (!state.currentFile) {
    currentFile.textContent = "未选择日志";
    logOutput.textContent = "";
    setStatus("");
    return;
  }

  currentFile.textContent = state.currentFile;
  setStatus("正在刷新...");

  const bytes = clampBytes(byteInput.value);
  const payload = await fetchJson(`/api/log?file=${encodeURIComponent(state.currentFile)}&bytes=${bytes}`);
  logOutput.textContent = payload.content || "";

  if (forceScroll || state.follow) {
    logOutput.scrollTop = logOutput.scrollHeight;
  }

  setStatus(`已刷新 ${new Date().toLocaleTimeString("zh-CN", { hour12: false })}`);
}

function renderLatest(latest) {
  if (!latest) {
    latestBlock.textContent = "暂无最近启动记录";
    return;
  }

  latestBlock.innerHTML = [
    `<div>当前桥接 PID: ${escapeHtml(String(latest.pid || "-"))}</div>`,
    `<div>启动时间: ${escapeHtml(formatDate(latest.started_at))}</div>`,
    latest.stdout ? `<div>Stdout: ${escapeHtml(latest.stdout)}</div>` : "",
    latest.stderr ? `<div>Stderr: ${escapeHtml(latest.stderr)}</div>` : "",
  ].join("");
}

function renderFileList() {
  fileList.innerHTML = "";

  for (const file of state.files) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `file-item${file.name === state.currentFile ? " active" : ""}`;
    button.innerHTML = `
      <div class="file-name">${escapeHtml(file.name)}</div>
      <div class="file-meta">${escapeHtml(formatBytes(file.size))} · ${escapeHtml(formatDate(file.modifiedAt))}</div>
    `;
    button.addEventListener("click", () => {
      state.currentFile = file.name;
      renderFileList();
      void refreshCurrentLog(true);
    });
    fileList.appendChild(button);
  }
}

function pickDefaultFile(latest, files) {
  if (latest?.stdout && files.some((file) => file.name === latest.stdout)) {
    return latest.stdout;
  }

  return files[0]?.name || "";
}

function startPolling() {
  if (state.timer) {
    clearInterval(state.timer);
  }

  if (!state.follow) {
    return;
  }

  state.timer = setInterval(() => {
    void refreshLogs(false);
    void refreshCurrentLog(false);
  }, 2500);
}

function setStatus(text) {
  statusText.textContent = text;
}

async function fetchJson(url) {
  const response = await fetch(url, { cache: "no-store" });

  if (!response.ok) {
    const payload = await safeJson(response);
    throw new Error(payload?.error || `Request failed: ${response.status}`);
  }

  return response.json();
}

async function safeJson(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

function clampBytes(value) {
  const parsed = Number.parseInt(String(value || ""), 10);

  if (!Number.isFinite(parsed)) {
    return 200000;
  }

  return Math.max(1000, Math.min(2000000, parsed));
}

function formatBytes(size) {
  const units = ["B", "KB", "MB", "GB"];
  let value = Number(size || 0);
  let unitIndex = 0;

  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }

  return `${value.toFixed(value >= 10 || unitIndex === 0 ? 0 : 1)} ${units[unitIndex]}`;
}

function formatDate(value) {
  if (!value) {
    return "-";
  }

  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString("zh-CN", { hour12: false });
}

function escapeHtml(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
