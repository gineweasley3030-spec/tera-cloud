const authPanel = document.querySelector("#authPanel");
const drivePanel = document.querySelector("#drivePanel");
const authForm = document.querySelector("#authForm");
const registerBtn = document.querySelector("#registerBtn");
const logoutBtn = document.querySelector("#logoutBtn");
const pasteBtn = document.querySelector("#pasteBtn");
const refreshBtn = document.querySelector("#refreshBtn");
const newFolderBtn = document.querySelector("#newFolderBtn");
const fileInput = document.querySelector("#fileInput");
const uploadZone = document.querySelector("#uploadZone");
const uploadQueue = document.querySelector("#uploadQueue");
const fileList = document.querySelector("#fileList");
const authMessage = document.querySelector("#authMessage");
const driveMessage = document.querySelector("#driveMessage");
const activeUser = document.querySelector("#activeUser");
const usedText = document.querySelector("#usedText");
const meterFill = document.querySelector("#meterFill");
const clipboardCard = document.querySelector("#clipboardCard");
const accessCard = document.querySelector("#accessCard");
const breadcrumbs = document.querySelector("#breadcrumbs");

const uploadConcurrency = 3;
let cloudClipboard = null;
let currentPath = "";

function formatBytes(bytes) {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(value >= 10 || unit === 0 ? 0 : 1)} ${units[unit]}`;
}

function setMessage(element, text, isError = false) {
  element.textContent = text;
  element.classList.toggle("error", isError);
}

function encodePath(name) {
  return encodeURIComponent(name);
}

function joinPath(folder, name) {
  return folder ? `${folder}/${name}` : name;
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: {
      ...(options.body instanceof File ? {} : { "content-type": "application/json" }),
      ...(options.headers || {}),
    },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "הבקשה נכשלה");
  return data;
}

function uploadFile(file, destination, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", `/api/files/${encodePath(destination)}`);
    xhr.upload.addEventListener("progress", (event) => {
      if (event.lengthComputable) onProgress(Math.round((event.loaded / event.total) * 100));
    });
    xhr.addEventListener("load", () => {
      const data = JSON.parse(xhr.responseText || "{}");
      if (xhr.status >= 200 && xhr.status < 300) resolve(data);
      else reject(new Error(data.error || "העלאה נכשלה"));
    });
    xhr.addEventListener("error", () => reject(new Error("העלאה נכשלה")));
    xhr.send(file);
  });
}

function showDrive(me) {
  authPanel.classList.add("hidden");
  drivePanel.classList.remove("hidden");
  activeUser.textContent = me.username;
  const percent = Math.min(100, (me.usedBytes / me.quotaBytes) * 100);
  usedText.textContent = formatBytes(me.usedBytes);
  meterFill.style.width = `${percent}%`;
}

function showAuth() {
  drivePanel.classList.add("hidden");
  authPanel.classList.remove("hidden");
}

function updateClipboard() {
  if (!cloudClipboard) {
    clipboardCard.textContent = "אין קובץ מועתק או גזור";
    pasteBtn.disabled = true;
    return;
  }
  pasteBtn.disabled = false;
  clipboardCard.textContent = `${cloudClipboard.mode === "copy" ? "מועתק" : "גזור"}: ${cloudClipboard.name}`;
}

function renderBreadcrumbs() {
  breadcrumbs.innerHTML = "";
  const root = document.createElement("button");
  root.className = "crumb";
  root.textContent = "ראשי";
  root.addEventListener("click", () => {
    currentPath = "";
    refresh();
  });
  breadcrumbs.append(root);

  let built = "";
  for (const part of currentPath.split("/").filter(Boolean)) {
    built = joinPath(built, part);
    const button = document.createElement("button");
    button.className = "crumb";
    button.textContent = part;
    const target = built;
    button.addEventListener("click", () => {
      currentPath = target;
      refresh();
    });
    breadcrumbs.append(button);
  }
}

async function showAccessLinks() {
  try {
    const info = await api("/api/network");
    if (!info.network.length) {
      accessCard.textContent = `גישה בדפדפן: ${info.local}`;
      return;
    }
    accessCard.innerHTML = `
      <strong>גישה מטלפון באותו Wi-Fi:</strong>
      <span>${info.network[0]}</span>
      <small>פתח את הכתובת בדפדפן בטלפון. אפשר גם "הוסף למסך הבית".</small>
    `;
  } catch {
    accessCard.textContent = "";
  }
}

function renderFolder(folder) {
  const row = document.createElement("div");
  row.className = "file-row folder-row";
  row.innerHTML = `
    <div class="file-meta">
      <span class="file-name"></span>
      <small>תיקייה · ${new Date(folder.modified).toLocaleString("he-IL")}</small>
    </div>
    <div class="file-actions">
      <button class="secondary" data-open>פתיחה</button>
      <button class="secondary danger" data-delete>מחיקה</button>
    </div>
  `;
  row.querySelector(".file-name").textContent = `📁 ${folder.label}`;
  row.querySelector("[data-open]").addEventListener("click", () => {
    currentPath = folder.name;
    refresh();
  });
  row.querySelector("[data-delete]").addEventListener("click", async () => {
    if (!confirm(`למחוק את התיקייה "${folder.label}" וכל מה שבתוכה?`)) return;
    await api(`/api/folders?path=${encodePath(folder.name)}`, { method: "DELETE" });
    setMessage(driveMessage, "התיקייה נמחקה");
    await refresh();
  });
  row.addEventListener("dblclick", () => {
    currentPath = folder.name;
    refresh();
  });
  return row;
}

function renderFile(file) {
  const row = document.createElement("div");
  row.className = "file-row";
  row.innerHTML = `
    <div class="file-meta">
      <span class="file-name"></span>
      <small>${formatBytes(file.size)} · ${new Date(file.modified).toLocaleString("he-IL")}</small>
    </div>
    <div class="file-actions">
      <button class="secondary" data-copy>העתקה</button>
      <button class="secondary" data-cut>גזירה</button>
      <button class="secondary" data-download>הורדה</button>
      <button class="secondary danger" data-delete>מחיקה</button>
    </div>
  `;
  row.querySelector(".file-name").textContent = file.label;
  row.querySelector("[data-download]").addEventListener("click", () => {
    window.location.href = `/api/files/${encodePath(file.name)}`;
  });
  row.querySelector("[data-copy]").addEventListener("click", () => {
    cloudClipboard = { mode: "copy", name: file.name, label: file.label };
    updateClipboard();
    setMessage(driveMessage, `הקובץ ${file.label} הועתק. לחץ הדבקה כדי ליצור עותק.`);
  });
  row.querySelector("[data-cut]").addEventListener("click", () => {
    cloudClipboard = { mode: "move", name: file.name, label: file.label };
    updateClipboard();
    setMessage(driveMessage, `הקובץ ${file.label} נגזר. לחץ הדבקה כדי להעביר/לשנות שם.`);
  });
  row.querySelector("[data-delete]").addEventListener("click", async () => {
    if (!confirm(`למחוק את "${file.label}"?`)) return;
    await api(`/api/files/${encodePath(file.name)}`, { method: "DELETE" });
    setMessage(driveMessage, "הקובץ נמחק");
    await refresh();
  });
  return row;
}

async function refresh() {
  const me = await api("/api/me");
  if (!me.authenticated) {
    showAuth();
    return;
  }
  showDrive(me);
  renderBreadcrumbs();
  showAccessLinks();
  const listing = await api(`/api/browse?path=${encodePath(currentPath)}`);
  fileList.innerHTML = "";
  if (currentPath) {
    const up = document.createElement("button");
    up.className = "up-row";
    up.textContent = "למעלה";
    up.addEventListener("click", () => {
      currentPath = listing.parent;
      refresh();
    });
    fileList.append(up);
  }
  for (const folder of listing.folders) fileList.append(renderFolder(folder));
  for (const file of listing.files) fileList.append(renderFile(file));
  if (!listing.folders.length && !listing.files.length) {
    const empty = document.createElement("p");
    empty.className = "subtle empty-state";
    empty.textContent = "אין כאן קבצים עדיין.";
    fileList.append(empty);
  }
}

async function submitAuth(mode) {
  setMessage(authMessage, "");
  const username = document.querySelector("#username").value.trim();
  const password = document.querySelector("#password").value;
  await api(`/api/${mode}`, {
    method: "POST",
    body: JSON.stringify({ username, password }),
  });
  if (mode === "register") {
    setMessage(authMessage, "נרשמת בהצלחה. עכשיו אפשר להתחבר.");
    return;
  }
  await refresh();
}

authForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    await submitAuth("login");
  } catch (error) {
    setMessage(authMessage, error.message, true);
  }
});

registerBtn.addEventListener("click", async () => {
  try {
    await submitAuth("register");
  } catch (error) {
    setMessage(authMessage, error.message, true);
  }
});

logoutBtn.addEventListener("click", async () => {
  await api("/api/logout", { method: "POST", body: "{}" });
  showAuth();
});

refreshBtn.addEventListener("click", refresh);

newFolderBtn.addEventListener("click", async () => {
  const name = prompt("שם תיקייה חדשה:");
  if (!name) return;
  try {
    await api("/api/folders", { method: "POST", body: JSON.stringify({ path: currentPath, name }) });
    setMessage(driveMessage, "התיקייה נוצרה");
    await refresh();
  } catch (error) {
    setMessage(driveMessage, error.message, true);
  }
});

pasteBtn.addEventListener("click", async () => {
  if (!cloudClipboard) return;
  const defaultName = cloudClipboard.mode === "copy" ? `עותק של ${cloudClipboard.label}` : cloudClipboard.label;
  const destinationName = prompt("שם הקובץ להדבקה:", defaultName);
  if (!destinationName) return;
  try {
    await api("/api/files/action", {
      method: "POST",
      body: JSON.stringify({
        action: cloudClipboard.mode,
        source: cloudClipboard.name,
        destination: joinPath(currentPath, destinationName),
      }),
    });
    setMessage(driveMessage, cloudClipboard.mode === "copy" ? "העותק נוצר" : "הקובץ הועבר");
    if (cloudClipboard.mode === "move") cloudClipboard = null;
    updateClipboard();
    await refresh();
  } catch (error) {
    setMessage(driveMessage, error.message, true);
  }
});

async function uploadFiles(files) {
  setMessage(driveMessage, "");
  uploadQueue.innerHTML = "";
  const pending = [...files].map((file) => {
    const item = document.createElement("div");
    item.className = "upload-item";
    item.innerHTML = `
      <div>
        <strong></strong>
        <small>${formatBytes(file.size)}</small>
      </div>
      <div class="upload-progress"><div></div></div>
      <span>ממתין</span>
    `;
    item.querySelector("strong").textContent = file.name;
    uploadQueue.append(item);
    return { file, item, destination: joinPath(currentPath, file.name) };
  });
  let index = 0;
  let completed = 0;
  let failed = false;

  async function worker() {
    while (index < pending.length && !failed) {
      const task = pending[index];
      index += 1;
      const bar = task.item.querySelector(".upload-progress div");
      const status = task.item.querySelector("span");
      try {
        status.textContent = "מעלה";
        await uploadFile(task.file, task.destination, (percent) => {
          bar.style.width = `${percent}%`;
          status.textContent = `${percent}%`;
        });
        completed += 1;
        bar.style.width = "100%";
        status.textContent = "הושלם";
      } catch (error) {
        failed = true;
        status.textContent = "נכשל";
        setMessage(driveMessage, error.message, true);
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(uploadConcurrency, pending.length) }, worker));
  fileInput.value = "";
  if (!failed) setMessage(driveMessage, `${completed} קבצים הועלו בהצלחה`);
  await refresh();
}

fileInput.addEventListener("change", async () => {
  await uploadFiles(fileInput.files);
});

uploadZone.addEventListener("dragover", (event) => {
  event.preventDefault();
  uploadZone.classList.add("dragging");
});

uploadZone.addEventListener("dragleave", () => {
  uploadZone.classList.remove("dragging");
});

uploadZone.addEventListener("drop", async (event) => {
  event.preventDefault();
  uploadZone.classList.remove("dragging");
  await uploadFiles(event.dataTransfer.files);
});

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch(() => {});
}

updateClipboard();
refresh().catch(() => showAuth());
