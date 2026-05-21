import { createServer } from "node:http";
import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { copyFile, mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { networkInterfaces } from "node:os";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LOCAL_DATA_ROOT = process.env.LOCALAPPDATA || __dirname;
const DATA_DIR = process.env.TERA_CLOUD_DATA || path.join(LOCAL_DATA_ROOT, "TeraCloud", "data");
const STORAGE_DIR = path.join(DATA_DIR, "storage");
const USERS_FILE = path.join(DATA_DIR, "users.json");
const PUBLIC_DIR = existsSync(path.join(__dirname, "public")) ? path.join(__dirname, "public") : __dirname;
const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || "0.0.0.0";
const ONE_TB = 1024 ** 4;

const sessions = new Map();

await mkdir(STORAGE_DIR, { recursive: true });

function json(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

function text(res, status, body) {
  res.writeHead(status, { "content-type": "text/plain; charset=utf-8" });
  res.end(body);
}

function randomId(bytes = 24) {
  return crypto.randomBytes(bytes).toString("base64url");
}

function hashPassword(password, salt = randomId(16)) {
  const hash = crypto.scryptSync(password, salt, 64).toString("base64url");
  return `${salt}:${hash}`;
}

function verifyPassword(password, saved) {
  const [salt, expected] = saved.split(":");
  const actual = crypto.scryptSync(password, salt, 64).toString("base64url");
  return crypto.timingSafeEqual(Buffer.from(actual), Buffer.from(expected));
}

async function loadUsers() {
  try {
    return JSON.parse(await readFile(USERS_FILE, "utf8"));
  } catch {
    return {};
  }
}

async function saveUsers(users) {
  await mkdir(DATA_DIR, { recursive: true });
  await writeFile(USERS_FILE, JSON.stringify(users, null, 2), "utf8");
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

function getCookie(req, name) {
  const cookie = req.headers.cookie || "";
  for (const part of cookie.split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key === name) return decodeURIComponent(value.join("="));
  }
  return "";
}

function currentUser(req) {
  const sid = getCookie(req, "cloud_sid");
  const session = sessions.get(sid);
  if (!session) return null;
  session.lastSeen = Date.now();
  return session.username;
}

function userRoot(username) {
  return path.join(STORAGE_DIR, username);
}

function safeName(name) {
  const decoded = decodeURIComponent(name || "").replaceAll("\\", "/");
  const clean = path.posix.normalize(decoded).replace(/^(\.\.(\/|$))+/, "");
  if (!clean || clean === "." || clean.includes("\0")) return null;
  return clean;
}

function safeFolder(name = "") {
  if (!name) return "";
  const clean = safeName(name);
  if (!clean) return null;
  return clean;
}

function resourcePathFor(username, requestedName = "") {
  const clean = safeFolder(requestedName);
  if (clean === null) return null;
  const root = userRoot(username);
  const full = path.resolve(root, clean);
  if (full !== path.resolve(root) && !full.startsWith(path.resolve(root) + path.sep)) return null;
  return { clean, full };
}

function filePathFor(username, requestedName) {
  const clean = safeName(requestedName);
  if (!clean) return null;
  const root = userRoot(username);
  const full = path.resolve(root, clean);
  if (!full.startsWith(path.resolve(root) + path.sep)) return null;
  return { clean, full };
}

async function directorySize(dir) {
  let total = 0;
  try {
    const entries = await readdir(dir, { withFileTypes: true, recursive: true });
    for (const entry of entries) {
      if (entry.isFile()) {
        const info = await stat(path.join(entry.parentPath, entry.name));
        total += info.size;
      }
    }
  } catch {
    return 0;
  }
  return total;
}

async function listFiles(username) {
  const root = userRoot(username);
  await mkdir(root, { recursive: true });
  const entries = await readdir(root, { withFileTypes: true, recursive: true });
  const files = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const full = path.join(entry.parentPath, entry.name);
    const info = await stat(full);
    files.push({
      name: path.relative(root, full).replaceAll("\\", "/"),
      size: info.size,
      modified: info.mtime.toISOString(),
    });
  }
  files.sort((a, b) => a.name.localeCompare(b.name));
  return files;
}

async function browseFolder(username, folderName = "") {
  const target = resourcePathFor(username, folderName);
  if (!target) return null;
  await mkdir(userRoot(username), { recursive: true });
  const info = await stat(target.full).catch(() => null);
  if (!info || !info.isDirectory()) return null;
  const entries = await readdir(target.full, { withFileTypes: true });
  const files = [];
  const folders = [];
  for (const entry of entries) {
    const full = path.join(target.full, entry.name);
    const itemInfo = await stat(full);
    const relativeName = path.relative(userRoot(username), full).replaceAll("\\", "/");
    if (entry.isDirectory()) {
      folders.push({ name: relativeName, label: entry.name, modified: itemInfo.mtime.toISOString() });
    } else if (entry.isFile()) {
      files.push({ name: relativeName, label: entry.name, size: itemInfo.size, modified: itemInfo.mtime.toISOString() });
    }
  }
  folders.sort((a, b) => a.label.localeCompare(b.label));
  files.sort((a, b) => a.label.localeCompare(b.label));
  return { path: target.clean, parent: path.posix.dirname(target.clean) === "." ? "" : path.posix.dirname(target.clean), folders, files };
}

async function existingSize(file) {
  try {
    return (await stat(file)).size;
  } catch {
    return 0;
  }
}

async function availableName(username, requestedName) {
  const clean = safeName(requestedName);
  if (!clean) return null;
  const parsed = path.posix.parse(clean);
  let candidate = clean;
  let count = 1;
  while (true) {
    const target = filePathFor(username, candidate);
    if (!target) return null;
    try {
      await stat(target.full);
      candidate = path.posix.join(parsed.dir, `${parsed.name} (${count})${parsed.ext}`);
      count += 1;
    } catch {
      return target;
    }
  }
}

async function serveStatic(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const requested = url.pathname === "/" ? "index.html" : safeName(url.pathname.slice(1));
  if (!requested) return text(res, 404, "Not found");
  const full = path.resolve(PUBLIC_DIR, requested);
  if (!full.startsWith(path.resolve(PUBLIC_DIR) + path.sep) && full !== path.join(PUBLIC_DIR, "index.html")) {
    return text(res, 404, "Not found");
  }
  try {
    const info = await stat(full);
    if (!info.isFile()) return text(res, 404, "Not found");
    const type = full.endsWith(".html")
      ? "text/html; charset=utf-8"
      : full.endsWith(".css")
        ? "text/css; charset=utf-8"
        : full.endsWith(".js")
          ? "text/javascript; charset=utf-8"
          : full.endsWith(".json")
            ? "application/manifest+json; charset=utf-8"
            : "application/octet-stream";
    res.writeHead(200, { "content-type": type });
    createReadStream(full).pipe(res);
  } catch {
    text(res, 404, "Not found");
  }
}

async function requireAuth(req, res) {
  const username = currentUser(req);
  if (!username) {
    json(res, 401, { error: "צריך להתחבר קודם" });
    return null;
  }
  return username;
}

async function handleApi(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);

  if (req.method === "GET" && url.pathname === "/api/health") {
    return json(res, 200, { ok: true });
  }

  if (req.method === "POST" && url.pathname === "/api/register") {
    const { username, password } = JSON.parse(await readBody(req) || "{}");
    if (!/^[a-zA-Z0-9_]{3,24}$/.test(username || "")) {
      return json(res, 400, { error: "שם משתמש חייב להיות 3-24 תווים באנגלית, מספרים או _" });
    }
    if (!password || password.length < 6) {
      return json(res, 400, { error: "סיסמה חייבת להיות לפחות 6 תווים" });
    }
    const users = await loadUsers();
    if (users[username]) return json(res, 409, { error: "שם המשתמש כבר קיים" });
    users[username] = { passwordHash: hashPassword(password), quotaBytes: ONE_TB, createdAt: new Date().toISOString() };
    await saveUsers(users);
    await mkdir(userRoot(username), { recursive: true });
    return json(res, 201, { ok: true });
  }

  if (req.method === "POST" && url.pathname === "/api/login") {
    const { username, password } = JSON.parse(await readBody(req) || "{}");
    const users = await loadUsers();
    if (!users[username] || !verifyPassword(password || "", users[username].passwordHash)) {
      return json(res, 401, { error: "שם משתמש או סיסמה לא נכונים" });
    }
    const sid = randomId(32);
    sessions.set(sid, { username, lastSeen: Date.now() });
    res.setHeader("set-cookie", `cloud_sid=${encodeURIComponent(sid)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=86400`);
    return json(res, 200, { ok: true, username });
  }

  if (req.method === "POST" && url.pathname === "/api/logout") {
    sessions.delete(getCookie(req, "cloud_sid"));
    res.setHeader("set-cookie", "cloud_sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0");
    return json(res, 200, { ok: true });
  }

  if (req.method === "GET" && url.pathname === "/api/me") {
    const username = currentUser(req);
    if (!username) return json(res, 200, { authenticated: false });
    const users = await loadUsers();
    const usedBytes = await directorySize(userRoot(username));
    return json(res, 200, { authenticated: true, username, usedBytes, quotaBytes: users[username]?.quotaBytes || ONE_TB });
  }

  if (req.method === "GET" && url.pathname === "/api/network") {
    const addresses = [];
    for (const entries of Object.values(networkInterfaces())) {
      for (const entry of entries || []) {
        if (entry.family === "IPv4" && !entry.internal) addresses.push(`http://${entry.address}:${PORT}`);
      }
    }
    const publicUrl = process.env.PUBLIC_URL || "";
    return json(res, 200, { local: `http://localhost:${PORT}`, network: addresses, publicUrl });
  }

  if (url.pathname === "/api/browse" && req.method === "GET") {
    const username = await requireAuth(req, res);
    if (!username) return;
    const listing = await browseFolder(username, url.searchParams.get("path") || "");
    if (!listing) return json(res, 404, { error: "התיקייה לא נמצאה" });
    return json(res, 200, listing);
  }

  if (url.pathname === "/api/folders" && req.method === "POST") {
    const username = await requireAuth(req, res);
    if (!username) return;
    const { path: folderPath = "", name } = JSON.parse(await readBody(req) || "{}");
    const cleanName = safeName(name || "");
    if (!cleanName || cleanName.includes("/")) return json(res, 400, { error: "שם תיקייה לא תקין" });
    const parent = resourcePathFor(username, folderPath);
    if (!parent) return json(res, 400, { error: "נתיב לא תקין" });
    const target = resourcePathFor(username, path.posix.join(parent.clean, cleanName));
    if (!target) return json(res, 400, { error: "שם תיקייה לא תקין" });
    try {
      await mkdir(target.full, { recursive: false });
      return json(res, 201, { ok: true, name: target.clean });
    } catch {
      return json(res, 409, { error: "התיקייה כבר קיימת או שלא ניתן ליצור אותה" });
    }
  }

  if (url.pathname === "/api/folders" && req.method === "DELETE") {
    const username = await requireAuth(req, res);
    if (!username) return;
    const target = resourcePathFor(username, url.searchParams.get("path") || "");
    if (!target || !target.clean) return json(res, 400, { error: "אי אפשר למחוק את תיקיית השורש" });
    await rm(target.full, { recursive: true, force: true });
    return json(res, 200, { ok: true });
  }

  if (url.pathname === "/api/files" && req.method === "GET") {
    const username = await requireAuth(req, res);
    if (!username) return;
    return json(res, 200, { files: await listFiles(username) });
  }

  if (url.pathname === "/api/files/action" && req.method === "POST") {
    const username = await requireAuth(req, res);
    if (!username) return;
    const { action, source, destination } = JSON.parse(await readBody(req) || "{}");
    const sourceTarget = filePathFor(username, source);
    const destinationTarget = await availableName(username, destination || source);
    if (!sourceTarget || !destinationTarget) return json(res, 400, { error: "שם קובץ לא תקין" });
    if (sourceTarget.full === destinationTarget.full) return json(res, 400, { error: "בחר יעד אחר" });

    try {
      const sourceInfo = await stat(sourceTarget.full);
      if (!sourceInfo.isFile()) return json(res, 400, { error: "אפשר לבצע פעולה רק על קבצים" });
      await mkdir(path.dirname(destinationTarget.full), { recursive: true });

      if (action === "copy") {
        const users = await loadUsers();
        const currentSize = await directorySize(userRoot(username));
        if (currentSize + sourceInfo.size > (users[username]?.quotaBytes || ONE_TB)) {
          return json(res, 413, { error: "אין מספיק מקום במכסה" });
        }
        await copyFile(sourceTarget.full, destinationTarget.full);
        return json(res, 201, { ok: true, name: destinationTarget.clean });
      }

      if (action === "move") {
        await rename(sourceTarget.full, destinationTarget.full);
        return json(res, 200, { ok: true, name: destinationTarget.clean });
      }

      return json(res, 400, { error: "פעולה לא מוכרת" });
    } catch {
      return json(res, 404, { error: "הקובץ לא נמצא" });
    }
  }

  if (url.pathname.startsWith("/api/files/")) {
    const username = await requireAuth(req, res);
    if (!username) return;
    const target = filePathFor(username, url.pathname.slice("/api/files/".length));
    if (!target) return json(res, 400, { error: "שם קובץ לא תקין" });

    if (req.method === "PUT") {
      const users = await loadUsers();
      const currentSize = await directorySize(userRoot(username));
      const incoming = Number(req.headers["content-length"] || 0);
      const overwriteSize = await existingSize(target.full);
      if (incoming && currentSize - overwriteSize + incoming > (users[username]?.quotaBytes || ONE_TB)) {
        return json(res, 413, { error: "אין מספיק מקום במכסה" });
      }
      await mkdir(path.dirname(target.full), { recursive: true });
      const temp = `${target.full}.${randomId(6)}.upload`;
      const out = createWriteStream(temp, { flags: "wx" });
      let received = 0;
      req.on("data", (chunk) => {
        received += chunk.length;
        if (currentSize - overwriteSize + received > (users[username]?.quotaBytes || ONE_TB)) req.destroy();
      });
      req.pipe(out);
      out.on("finish", async () => {
        await rename(temp, target.full);
        json(res, 201, { ok: true, name: target.clean, size: received });
      });
      out.on("error", async () => {
        await rm(temp, { force: true }).catch(() => {});
        json(res, 500, { error: "העלאה נכשלה" });
      });
      return;
    }

    if (req.method === "GET") {
      try {
        const info = await stat(target.full);
        res.writeHead(200, {
          "content-type": "application/octet-stream",
          "content-length": info.size,
          "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(target.clean))}`,
        });
        createReadStream(target.full).pipe(res);
      } catch {
        json(res, 404, { error: "הקובץ לא נמצא" });
      }
      return;
    }

    if (req.method === "DELETE") {
      await rm(target.full, { force: true });
      return json(res, 200, { ok: true });
    }
  }

  json(res, 404, { error: "API לא נמצא" });
}

createServer(async (req, res) => {
  try {
    if (req.url.startsWith("/api/")) return await handleApi(req, res);
    await serveStatic(req, res);
  } catch (error) {
    console.error(error);
    json(res, 500, { error: "שגיאת שרת" });
  }
}).listen(PORT, HOST, () => {
  console.log(`CloudBox is running at http://localhost:${PORT}`);
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries || []) {
      if (entry.family === "IPv4" && !entry.internal) console.log(`Phone/LAN access: http://${entry.address}:${PORT}`);
    }
  }
});
