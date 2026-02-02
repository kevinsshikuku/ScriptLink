import { app, BrowserWindow, ipcMain, dialog, shell, protocol } from "electron";
import path from "node:path";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import crypto from "node:crypto";
import archiver from "archiver";
import extractZip from "extract-zip";
import PDFDocument from "pdfkit";
import { Document, Packer, Paragraph } from "docx";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const isDev = !!process.env.VITE_DEV_SERVER_URL;

protocol.registerSchemesAsPrivileged([
  {
    scheme: "app-file",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true
    }
  }
]);

const ensureDir = async (dir) => {
  await fs.promises.mkdir(dir, { recursive: true });
};

const copyDir = async (source, destination) => {
  await ensureDir(destination);
  const entries = await fs.promises.readdir(source, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = path.join(source, entry.name);
    const destPath = path.join(destination, entry.name);
    if (entry.isDirectory()) {
      await copyDir(srcPath, destPath);
    } else if (entry.isSymbolicLink()) {
      const link = await fs.promises.readlink(srcPath);
      await fs.promises.symlink(link, destPath);
    } else {
      await fs.promises.copyFile(srcPath, destPath);
    }
  }
};

const safeWriteFile = async (filePath, contents) => {
  const dir = path.dirname(filePath);
  const name = path.basename(filePath);
  const tempPath = path.join(dir, `.${name}.tmp`);
  await fs.promises.writeFile(tempPath, contents, "utf-8");
  await fs.promises.rename(tempPath, filePath);
};

const nowTimestamp = () => {
  const stamp = new Date();
  const pad = (n) => `${n}`.padStart(2, "0");
  return `${stamp.getFullYear()}${pad(stamp.getMonth() + 1)}${pad(stamp.getDate())}-${pad(
    stamp.getHours()
  )}${pad(stamp.getMinutes())}${pad(stamp.getSeconds())}`;
};

const scriptFileCandidates = ["script.txt", "script.md", "script.fountain"];

const inferAssetType = (filePath) => {
  const ext = path.extname(filePath).toLowerCase();
  if ([".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp"].includes(ext)) return "images";
  if ([".mp4", ".mov", ".mkv", ".webm"].includes(ext)) return "video";
  if ([".mp3", ".wav", ".aiff", ".m4a"].includes(ext)) return "audio";
  return "other";
};

const hashFile = async (filePath) => {
  const data = await fs.promises.readFile(filePath);
  return crypto.createHash("sha1").update(data).digest("hex");
};

const getAppDataRoot = () => app.getPath("userData");
const getProjectsRoot = () => path.join(getAppDataRoot(), "projects");
const getProjectsIndexPath = () => path.join(getAppDataRoot(), "projects.json");

const ensureProjectsRoot = async () => {
  await ensureDir(getProjectsRoot());
};

const loadProjectsIndex = async () => {
  try {
    await ensureProjectsRoot();
    const indexPath = getProjectsIndexPath();
    if (!fs.existsSync(indexPath)) return [];
    const raw = await fs.promises.readFile(indexPath, "utf-8");
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    let mutated = false;
    const normalized = parsed.map((item) => {
      if (!item || !item.folder) return item;
      if (!item.scriptPath && item.scriptFile) {
        mutated = true;
        return { ...item, scriptPath: path.join(item.folder, item.scriptFile) };
      }
      return item;
    });
    if (mutated) {
      await saveProjectsIndex(normalized);
    }
    return normalized;
  } catch (error) {
    console.warn("[projects:index] Failed to read projects index.", error);
    return [];
  }
};

const saveProjectsIndex = async (projects) => {
  await ensureProjectsRoot();
  await safeWriteFile(getProjectsIndexPath(), JSON.stringify(projects, null, 2));
};

const getProjectId = (scriptPath) =>
  crypto.createHash("sha1").update(`${scriptPath}`).digest("hex");

const getProjectDataRoot = (projectId) => path.join(getProjectsRoot(), projectId);

const ensureProjectDataStructure = async (dataRoot) => {
  await ensureDir(dataRoot);
  await ensureDir(path.join(dataRoot, "assets", "images"));
  await ensureDir(path.join(dataRoot, "assets", "video"));
  await ensureDir(path.join(dataRoot, "assets", "audio"));
  await ensureDir(path.join(dataRoot, "assets", "sketches"));
  await ensureDir(path.join(dataRoot, "assets", "other"));
  await ensureDir(path.join(dataRoot, "exports"));
  await ensureDir(path.join(dataRoot, "backups"));
};

const sanitizeProjectName = (value) => {
  if (!value) return "";
  return value
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, "")
    .replace(/\s+/g, " ")
    .trim();
};

const ensureUniqueFilePath = async (parentFolder, baseName, extension) => {
  const safeBase = sanitizeProjectName(baseName) || `script-${nowTimestamp()}`;
  const ext = extension || ".txt";
  let target = path.join(parentFolder, `${safeBase}${ext}`);
  let counter = 1;
  while (fs.existsSync(target)) {
    target = path.join(parentFolder, `${safeBase} (${counter})${ext}`);
    counter += 1;
  }
  return target;
};

const readProjectData = async (dataRoot) => {
  const projectPath = path.join(dataRoot, "project.json");
  if (!fs.existsSync(projectPath)) return null;
  const raw = await fs.promises.readFile(projectPath, "utf-8");
  return JSON.parse(raw);
};

const writeProjectData = async (dataRoot, project) => {
  await safeWriteFile(path.join(dataRoot, "project.json"), JSON.stringify(project, null, 2));
};

const moveFile = async (fromPath, toPath) => {
  try {
    await fs.promises.rename(fromPath, toPath);
  } catch (error) {
    if (error?.code !== "EXDEV") throw error;
    await fs.promises.copyFile(fromPath, toPath);
    await fs.promises.unlink(fromPath);
  }
};


const upsertProjectIndex = async (project, dataRoot, options = {}) => {
  const { touchOpened = false, touchUpdated = false } = options;
  const projects = await loadProjectsIndex();
  const index = projects.findIndex((item) => item.scriptPath === project.scriptPath);
  const now = new Date().toISOString();
  const existing = index >= 0 ? projects[index] : null;
  const entry = {
    id: project.id,
    name: project.name || existing?.name || "Untitled",
    folder: project.folder,
    scriptFile: project.scriptFile,
    scriptPath: project.scriptPath,
    dataRoot,
    createdAt: existing?.createdAt || project.createdAt || now,
    updatedAt: touchUpdated ? now : project.updatedAt || existing?.updatedAt || now,
    lastOpenedAt: touchOpened ? now : existing?.lastOpenedAt || project.updatedAt || now
  };

  if (index >= 0) projects[index] = entry;
  else projects.push(entry);
  await saveProjectsIndex(projects);
  return entry;
};

const resolveProjectDataRoot = async (project) => {
  if (project?.dataRoot) return project.dataRoot;
  if (!project?.scriptPath && (!project?.folder || !project?.scriptFile)) return null;
  const projects = await loadProjectsIndex();
  const entry = projects.find((item) => item.scriptPath === project.scriptPath);
  if (entry?.dataRoot) return entry.dataRoot;
  const scriptPath =
    project?.scriptPath || path.join(project.folder, project.scriptFile || "script.txt");
  return getProjectDataRoot(getProjectId(scriptPath));
};

const resolveDataRootFromPath = async (rootPath) => {
  if (!rootPath) return null;
  const projectFile = path.join(rootPath, "project.json");
  if (fs.existsSync(projectFile)) return rootPath;
  let stat = null;
  try {
    stat = await fs.promises.stat(rootPath);
  } catch (error) {
    stat = null;
  }
  if (stat?.isFile()) {
    const scriptPath = rootPath;
    const projects = await loadProjectsIndex();
    const entry = projects.find((item) => item.scriptPath === scriptPath);
    if (entry?.dataRoot) return entry.dataRoot;
    return getProjectDataRoot(getProjectId(scriptPath));
  }
  return null;
};

const logMainError = (label, error, context) => {
  const details = context ? { context } : undefined;
  if (details) {
    console.error(`[${label}]`, error, details);
  } else {
    console.error(`[${label}]`, error);
  }
};

const getAppRoot = () => getAppDataRoot();

const createProjectAt = async (workspaceFolder, projectName) => {
  await ensureDir(workspaceFolder);
  const cleanedName = sanitizeProjectName(projectName) || "script";
  const ext = path.extname(cleanedName);
  const allowedExts = new Set([".txt", ".md", ".fountain"]);
  const baseName = ext ? cleanedName.slice(0, -ext.length) : cleanedName;
  const resolvedExt = ext && allowedExts.has(ext.toLowerCase()) ? ext : ".txt";
  const scriptPath = await ensureUniqueFilePath(workspaceFolder, baseName, resolvedExt);
  const scriptFile = path.basename(scriptPath);
  console.log("[createProjectAt] workspace:", workspaceFolder, "name:", projectName, "scriptPath:", scriptPath);

  if (!fs.existsSync(scriptPath)) {
    await safeWriteFile(scriptPath, "");
  }

  const now = new Date().toISOString();
  const projectId = getProjectId(scriptPath);
  const dataRoot = getProjectDataRoot(projectId);
  await ensureProjectDataStructure(dataRoot);

  const project = {
    id: projectId,
    dataRoot,
    name: baseName || cleanedName,
    folder: workspaceFolder,
    scriptFile,
    scriptPath,
    scriptHtml: "",
    createdAt: now,
    updatedAt: now,
    autosave: true,
    backupIntervalMinutes: 10,
    links: [],
    assets: []
  };

  await writeProjectData(dataRoot, project);
  await upsertProjectIndex(project, dataRoot, { touchOpened: true, touchUpdated: true });
  return { project, scriptText: "" };
};

const createWindow = () => {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 1024,
    minHeight: 680,
    backgroundColor: "#F4F1EA",
    title: "Script Writing + Reference Linking",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      webSecurity: true
    }
  });

  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));

  if (isDev) {
    win.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else {
    win.loadFile(path.join(__dirname, "../dist/index.html"));
  }
};

app.whenReady().then(() => {
  protocol.registerFileProtocol("app-file", (request, callback) => {
    const rawPath = request.url.replace("app-file://", "");
    let filePath = decodeURIComponent(rawPath);
    if (process.platform === "win32" && filePath.startsWith("/")) {
      filePath = filePath.slice(1);
    }
    callback({ path: filePath });
  });
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

ipcMain.handle("dialog:select-project-folder", async () => {
  const result = await dialog.showOpenDialog({
    properties: ["openDirectory", "createDirectory"]
  });
  return result.canceled ? null : result.filePaths[0];
});

ipcMain.handle("dialog:open-script-file", async () => {
  const result = await dialog.showOpenDialog({
    properties: ["openFile"],
    filters: [
      { name: "Scripts", extensions: ["txt", "md", "fountain"] },
      { name: "All Files", extensions: ["*"] }
    ]
  });
  return result.canceled ? null : result.filePaths[0];
});

ipcMain.handle("dialog:open-project-bundle", async () => {
  const result = await dialog.showOpenDialog({
    properties: ["openFile"],
    filters: [{ name: "Project Bundle", extensions: ["scriptbundle"] }]
  });
  return result.canceled ? null : result.filePaths[0];
});

ipcMain.handle("dialog:open-asset-file", async () => {
  const result = await dialog.showOpenDialog({
    properties: ["openFile"]
  });
  return result.canceled ? null : result.filePaths[0];
});

ipcMain.handle("system:reveal-in-folder", async (_event, targetPath) => {
  if (!targetPath) return false;
  await shell.showItemInFolder(targetPath);
  return true;
});

ipcMain.handle("fs:exists", async (_event, targetPath) => {
  if (!targetPath) return false;
  return fs.existsSync(targetPath);
});

ipcMain.handle("system:app-root", async () => getAppRoot());

ipcMain.handle("project:create", async (_event, parentFolder, projectName) => {
  try {
    if (!parentFolder) return null;
    const resolvedName = projectName ? projectName : `script-${nowTimestamp()}`;
    console.log("[project:create]", { parentFolder, projectName: resolvedName });
    return createProjectAt(parentFolder, resolvedName);
  } catch (error) {
    logMainError("project:create failed", error, { parentFolder, projectName });
    return null;
  }
});

ipcMain.handle("project:create-auto", async () => {
  try {
    const projectName = `script-${nowTimestamp()}`;
    const projectRoot = path.join(getAppRoot(), "Scripts");
    return createProjectAt(projectRoot, projectName);
  } catch (error) {
    logMainError("project:create-auto failed", error);
    return null;
  }
});

ipcMain.handle("project:open", async (_event, projectTarget) => {
  try {
    if (!projectTarget) return null;
    if (!fs.existsSync(projectTarget)) return null;

    let scriptPath = projectTarget;
    let stat = null;
    try {
      stat = await fs.promises.stat(projectTarget);
    } catch (error) {
      stat = null;
    }

    if (stat?.isDirectory()) {
      let candidatePath = null;
      for (const candidate of scriptFileCandidates) {
        const fullPath = path.join(projectTarget, candidate);
        if (fs.existsSync(fullPath)) {
          candidatePath = fullPath;
          break;
        }
      }
      if (!candidatePath) return null;
      scriptPath = candidatePath;
    }

    const projects = await loadProjectsIndex();
    const existingEntry = projects.find((item) => item.scriptPath === scriptPath);

    const projectFolder = path.dirname(scriptPath);
    const scriptFile = path.basename(scriptPath);
    const projectId = existingEntry?.id || getProjectId(scriptPath);
    const dataRoot = existingEntry?.dataRoot || getProjectDataRoot(projectId);
    await ensureProjectDataStructure(dataRoot);

    const storedProject = await readProjectData(dataRoot);

    if (!fs.existsSync(scriptPath)) {
      await safeWriteFile(scriptPath, "");
    }
    const scriptText = await fs.promises.readFile(scriptPath, "utf-8");

    const now = new Date().toISOString();
    const project = {
      id: projectId,
      dataRoot,
      name: storedProject?.name || path.basename(scriptFile, path.extname(scriptFile)),
      folder: projectFolder,
      scriptFile,
      scriptPath,
      scriptHtml: storedProject?.scriptHtml || "",
      createdAt: storedProject?.createdAt || now,
      updatedAt: now,
      autosave: storedProject?.autosave ?? true,
      backupIntervalMinutes: storedProject?.backupIntervalMinutes ?? 10,
      links: storedProject?.links || [],
      assets: storedProject?.assets || []
    };

    await writeProjectData(dataRoot, project);
    await upsertProjectIndex(project, dataRoot, { touchOpened: true, touchUpdated: true });

    return { project, scriptText };
  } catch (error) {
    logMainError("project:open failed", error, { projectTarget });
    return null;
  }
});

ipcMain.handle("project:import", async (_event, scriptPath, parentFolder, projectName) => {
  try {
    if (!scriptPath || !parentFolder || !projectName) return null;
    await ensureDir(parentFolder);
    const cleanedName = sanitizeProjectName(projectName) || "script";
    const ext = path.extname(cleanedName);
    const allowedExts = new Set([".txt", ".md", ".fountain"]);
    const baseName = ext ? cleanedName.slice(0, -ext.length) : cleanedName;
    const resolvedExt = ext && allowedExts.has(ext.toLowerCase()) ? ext : ".txt";
    const destPath = await ensureUniqueFilePath(parentFolder, baseName, resolvedExt);
    const contents = await fs.promises.readFile(scriptPath, "utf-8");
    await safeWriteFile(destPath, contents);

    const now = new Date().toISOString();
    const projectId = getProjectId(destPath);
    const dataRoot = getProjectDataRoot(projectId);
    await ensureProjectDataStructure(dataRoot);

    const project = {
      id: projectId,
      dataRoot,
      name: baseName || cleanedName,
      folder: parentFolder,
      scriptFile: path.basename(destPath),
      scriptPath: destPath,
      scriptHtml: "",
      createdAt: now,
      updatedAt: now,
      autosave: true,
      backupIntervalMinutes: 10,
      links: [],
      assets: []
    };

    await writeProjectData(dataRoot, project);
    await upsertProjectIndex(project, dataRoot, { touchOpened: true, touchUpdated: true });
    return { project, scriptText: contents };
  } catch (error) {
    logMainError("project:import failed", error, { scriptPath, parentFolder, projectName });
    return null;
  }
});

ipcMain.handle("project:save", async (_event, project, scriptText) => {
  try {
    if (!project?.folder || (!project?.scriptPath && !project?.scriptFile)) return false;
    const projectRoot = project.folder;
    const dataRoot = await resolveProjectDataRoot(project);
    if (!dataRoot) return false;
    const updated = {
      ...project,
      dataRoot,
      updatedAt: new Date().toISOString()
    };
    const scriptPath =
      updated.scriptPath || path.join(projectRoot, updated.scriptFile || "script.txt");
    const projectId = updated.id || getProjectId(scriptPath);
    const normalized = {
      ...updated,
      id: projectId,
      scriptPath,
      scriptFile: updated.scriptFile || path.basename(scriptPath)
    };
    await safeWriteFile(scriptPath, scriptText ?? "");
    await ensureProjectDataStructure(dataRoot);
    await writeProjectData(dataRoot, normalized);
    await upsertProjectIndex(normalized, dataRoot, { touchUpdated: true });
    return true;
  } catch (error) {
    logMainError("project:save failed", error, { folder: project?.folder });
    return false;
  }
});

ipcMain.handle("project:rename", async (_event, project, nextName) => {
  try {
    if (!project || !nextName) return null;
    const cleanedName = sanitizeProjectName(nextName);
    if (!cleanedName) return null;

    const scriptPath =
      project.scriptPath ||
      (project.folder && project.scriptFile
        ? path.join(project.folder, project.scriptFile)
        : null);
    if (!scriptPath) return null;

    const parentFolder = project.folder || path.dirname(scriptPath);
    const currentExt = path.extname(scriptPath) || ".txt";
    const allowedExts = new Set([".txt", ".md", ".fountain"]);
    const requestedExt = path.extname(cleanedName);
    let baseName = cleanedName;
    let resolvedExt = currentExt;

    if (requestedExt) {
      if (allowedExts.has(requestedExt.toLowerCase())) {
        baseName = cleanedName.slice(0, -requestedExt.length);
        resolvedExt = requestedExt;
      } else {
        baseName = cleanedName.slice(0, -requestedExt.length);
      }
    }

    if (!baseName) {
      baseName = path.basename(scriptPath, currentExt) || "script";
    }

    const desiredPath = path.join(parentFolder, `${baseName}${resolvedExt}`);
    let finalPath = desiredPath;
    const samePath = path.resolve(desiredPath) === path.resolve(scriptPath);
    let caseOnlyRename = false;

    if (!samePath && scriptPath.toLowerCase() === desiredPath.toLowerCase()) {
      try {
        const [realCurrent, realDesired] = await Promise.all([
          fs.promises.realpath(scriptPath),
          fs.promises.realpath(desiredPath)
        ]);
        caseOnlyRename = realCurrent === realDesired;
      } catch (error) {
        caseOnlyRename = false;
      }
    }

    if (caseOnlyRename) {
      const tempPath = await ensureUniqueFilePath(parentFolder, `${baseName}-tmp`, resolvedExt);
      await moveFile(scriptPath, tempPath);
      await moveFile(tempPath, desiredPath);
      finalPath = desiredPath;
    } else if (!samePath) {
      finalPath = await ensureUniqueFilePath(parentFolder, baseName, resolvedExt);
      await moveFile(scriptPath, finalPath);
    }

    const finalName = path.basename(finalPath, path.extname(finalPath));
    const scriptFile = path.basename(finalPath);
    const projects = await loadProjectsIndex();
    const existingIndex = projects.findIndex((item) => item.scriptPath === scriptPath);
    const projectId =
      project.id || (existingIndex >= 0 ? projects[existingIndex].id : getProjectId(scriptPath));
    const dataRoot =
      project.dataRoot ||
      (existingIndex >= 0 ? projects[existingIndex].dataRoot : getProjectDataRoot(projectId));
    const now = new Date().toISOString();

    const updatedProject = {
      ...project,
      id: projectId,
      dataRoot,
      name: finalName,
      folder: parentFolder,
      scriptFile,
      scriptPath: finalPath,
      updatedAt: now
    };

    await ensureProjectDataStructure(dataRoot);
    await writeProjectData(dataRoot, updatedProject);

    const entry = {
      id: projectId,
      name: finalName,
      folder: parentFolder,
      scriptFile,
      scriptPath: finalPath,
      dataRoot,
      createdAt:
        (existingIndex >= 0 ? projects[existingIndex].createdAt : project.createdAt) || now,
      updatedAt: now,
      lastOpenedAt:
        (existingIndex >= 0 ? projects[existingIndex].lastOpenedAt : project.lastOpenedAt) || now
    };

    if (existingIndex >= 0) {
      projects[existingIndex] = entry;
    } else {
      projects.push(entry);
    }

    await saveProjectsIndex(projects);
    return { project: updatedProject };
  } catch (error) {
    logMainError("project:rename failed", error, { project, nextName });
    return null;
  }
});

ipcMain.handle("project:backup", async (_event, projectRoot, scriptText) => {
  try {
    if (!projectRoot) return false;
    const dataRoot = await resolveDataRootFromPath(projectRoot);
    if (!dataRoot) return false;
    const backupsDir = path.join(dataRoot, "backups");
    await ensureDir(backupsDir);
    const backupPath = path.join(backupsDir, `script-${nowTimestamp()}.txt`);
    await safeWriteFile(backupPath, scriptText ?? "");
    return true;
  } catch (error) {
    logMainError("project:backup failed", error, { projectRoot });
    return false;
  }
});

ipcMain.handle("project:add-asset", async (_event, projectRoot, sourcePath) => {
  try {
    if (!projectRoot || !sourcePath) return null;
    const dataRoot = await resolveDataRootFromPath(projectRoot);
    if (!dataRoot) return null;
    const assetType = inferAssetType(sourcePath);
    const destDir = path.join(dataRoot, "assets", assetType);
    await ensureDir(destDir);

    const baseName = path.basename(sourcePath);
    let destPath = path.join(destDir, baseName);
    let counter = 1;
    while (fs.existsSync(destPath)) {
      const ext = path.extname(baseName);
      const name = path.basename(baseName, ext);
      destPath = path.join(destDir, `${name} (${counter})${ext}`);
      counter += 1;
    }

    await fs.promises.copyFile(sourcePath, destPath);

    const relPath = path.relative(dataRoot, destPath);
    const hash = await hashFile(destPath);

    return {
      id: `asset-${crypto.randomUUID()}`,
      name: path.basename(destPath),
      type: assetType,
      path: relPath,
      hash,
      status: "planned",
      tags: []
    };
  } catch (error) {
    logMainError("project:add-asset failed", error, { projectRoot, sourcePath });
    return null;
  }
});

ipcMain.handle("project:save-blob", async (_event, projectRoot, payload) => {
  try {
    if (!projectRoot || !payload?.base64) return null;
    const dataRoot = await resolveDataRootFromPath(projectRoot);
    if (!dataRoot) return null;
    const folder = payload.folder === "sketches" ? "sketches" : "images";
    const destDir = path.join(dataRoot, "assets", folder);
    await ensureDir(destDir);

    const timestamp = nowTimestamp();
    const filename = payload.filenameHint
      ? payload.filenameHint
      : `${folder}-${timestamp}.png`;
    const safeName = filename.replace(/[^a-zA-Z0-9._-]/g, "_");
    let destPath = path.join(destDir, safeName);
    let counter = 1;
    while (fs.existsSync(destPath)) {
      const ext = path.extname(safeName);
      const name = path.basename(safeName, ext);
      destPath = path.join(destDir, `${name} (${counter})${ext}`);
      counter += 1;
    }

    const marker = "base64,";
    const base64Data = payload.base64.includes(marker)
      ? payload.base64.split(marker)[1]
      : payload.base64;
    const buffer = Buffer.from(base64Data, "base64");
    await fs.promises.writeFile(destPath, buffer);

    const relPath = path.relative(dataRoot, destPath);
    const hash = crypto.createHash("sha1").update(buffer).digest("hex");

    return {
      id: `asset-${crypto.randomUUID()}`,
      name: path.basename(destPath),
      type: folder,
      path: relPath,
      hash,
      status: "planned",
      tags: []
    };
  } catch (error) {
    logMainError("project:save-blob failed", error, { projectRoot });
    return null;
  }
});

ipcMain.handle("project:export", async (_event, payload) => {
  try {
    if (!payload?.project?.folder) return null;
    const { project, scriptText, exportType, exportFolder } = payload;
    const dataRoot = await resolveProjectDataRoot(project);
    if (!dataRoot) return null;
    await ensureProjectDataStructure(dataRoot);
    const targetFolder = exportFolder || path.join(dataRoot, "exports");
    await ensureDir(targetFolder);
    const stamp = nowTimestamp();

    if (exportType === "txt") {
      const outPath = path.join(targetFolder, `script-${stamp}.txt`);
      await safeWriteFile(outPath, scriptText ?? "");
      return outPath;
    }

    if (exportType === "md") {
      const outPath = path.join(targetFolder, `script-${stamp}.md`);
      await safeWriteFile(outPath, scriptText ?? "");
      return outPath;
    }

    if (exportType === "pdf") {
      const outPath = path.join(targetFolder, `script-${stamp}.pdf`);
      await new Promise((resolve, reject) => {
        const doc = new PDFDocument({ margin: 48 });
        const stream = fs.createWriteStream(outPath);
        doc.pipe(stream);
        doc.fontSize(12).text(scriptText ?? "", { align: "left" });
        doc.end();
        stream.on("finish", resolve);
        stream.on("error", reject);
      });
      return outPath;
    }

    if (exportType === "docx") {
      const outPath = path.join(targetFolder, `script-${stamp}.docx`);
      const paragraphs = (scriptText ?? "").split(/\n/).map((line) => new Paragraph(line));
      const doc = new Document({ sections: [{ children: paragraphs }] });
      const buffer = await Packer.toBuffer(doc);
      await fs.promises.writeFile(outPath, buffer);
      return outPath;
    }

    if (exportType === "link-report") {
      const outPath = path.join(targetFolder, `link-report-${stamp}.md`);
      const lines = [
        "# Link Report Checklist",
        "",
        "| Selection | Type | Title | Status | Asset/URL | Broken |",
        "| --- | --- | --- | --- | --- | --- |"
      ];

      (project.links || []).forEach((link) => {
        const asset = link.location || link.url || "";
        const broken = link.broken ? "Yes" : "No";
        lines.push(
          `| ${link.selectedText || ""} | ${link.type || ""} | ${link.title || ""} | ${
            link.status || ""
          } | ${asset} | ${broken} |`
        );
      });

      await safeWriteFile(outPath, lines.join("\n"));
      return outPath;
    }

    return null;
  } catch (error) {
    logMainError("project:export failed", error, { exportType: payload?.exportType });
    return null;
  }
});

ipcMain.handle("project:export-bundle", async (_event, project) => {
  try {
    if (!project?.scriptPath) return null;
    const scriptPath = project.scriptPath;
    if (!fs.existsSync(scriptPath)) return null;

    const dataRoot = await resolveProjectDataRoot(project);
    if (!dataRoot) return null;

    const baseName =
      sanitizeProjectName(project.name) ||
      path.basename(scriptPath, path.extname(scriptPath)) ||
      "script";
    const defaultPath = path.join(project.folder || path.dirname(scriptPath), `${baseName}.scriptbundle`);

    const result = await dialog.showSaveDialog({
      defaultPath,
      filters: [{ name: "Script Bundle", extensions: ["scriptbundle"] }]
    });
    if (result.canceled || !result.filePath) return null;

    const bundlePath = result.filePath;

    await new Promise((resolve, reject) => {
      const output = fs.createWriteStream(bundlePath);
      const archive = archiver("zip", { zlib: { level: 9 } });

      output.on("close", resolve);
      archive.on("error", reject);
      archive.pipe(output);

      const manifest = {
        version: app.getVersion(),
        exportedAt: new Date().toISOString(),
        scriptFile: path.basename(scriptPath),
        projectName: project.name || baseName
      };

      archive.append(JSON.stringify(manifest, null, 2), { name: "bundle.json" });
      archive.file(scriptPath, {
        name: path.posix.join("script", path.basename(scriptPath))
      });
      archive.directory(dataRoot, "data");
      archive.finalize();
    });

    return bundlePath;
  } catch (error) {
    logMainError("project:export-bundle failed", error);
    return null;
  }
});

ipcMain.handle("project:import-bundle", async (_event, bundlePath, targetFolder) => {
  let tempRoot = "";
  try {
    let resolvedBundlePath = bundlePath;
    if (!resolvedBundlePath) {
      const picked = await dialog.showOpenDialog({
        properties: ["openFile"],
        filters: [{ name: "Project Bundle", extensions: ["scriptbundle"] }]
      });
      if (picked.canceled || !picked.filePaths?.length) return null;
      resolvedBundlePath = picked.filePaths[0];
    }
    if (!resolvedBundlePath) return null;
    tempRoot = await fs.promises.mkdtemp(path.join(app.getPath("temp"), "scriptbundle-"));
    await extractZip(resolvedBundlePath, { dir: tempRoot });

    const manifestPath = path.join(tempRoot, "bundle.json");
    let manifest = null;
    if (fs.existsSync(manifestPath)) {
      manifest = JSON.parse(await fs.promises.readFile(manifestPath, "utf-8"));
    }

    const scriptDir = path.join(tempRoot, "script");
    if (!fs.existsSync(scriptDir)) return null;
    let scriptFile = manifest?.scriptFile;
    if (!scriptFile || !fs.existsSync(path.join(scriptDir, scriptFile))) {
      const entries = await fs.promises.readdir(scriptDir);
      scriptFile = entries.find((entry) => entry && !entry.startsWith("."));
    }
    if (!scriptFile) return null;

    let resolvedTargetFolder = targetFolder;
    if (!resolvedTargetFolder || !fs.existsSync(resolvedTargetFolder)) {
      const defaultFolder =
        resolvedTargetFolder && fs.existsSync(resolvedTargetFolder)
          ? resolvedTargetFolder
          : app.getPath("documents");
      const folderPick = await dialog.showOpenDialog({
        title: "Choose where to save the script",
        message: "Select the folder where the script file from this bundle should be saved.",
        buttonLabel: "Save Here",
        properties: ["openDirectory", "createDirectory"],
        defaultPath: defaultFolder
      });
      if (folderPick.canceled || !folderPick.filePaths?.length) return null;
      resolvedTargetFolder = folderPick.filePaths[0];
    }

    const sourceScriptPath = path.join(scriptDir, scriptFile);
    const ext = path.extname(scriptFile) || ".txt";
    const baseName = path.basename(scriptFile, ext);
    const scriptPath = await ensureUniqueFilePath(resolvedTargetFolder, baseName, ext);
    await fs.promises.copyFile(sourceScriptPath, scriptPath);

    const projectId = getProjectId(scriptPath);
    const dataRoot = getProjectDataRoot(projectId);
    if (fs.existsSync(dataRoot)) {
      await fs.promises.rm(dataRoot, { recursive: true, force: true });
    }

    const bundleDataRoot = path.join(tempRoot, "data");
    if (fs.existsSync(bundleDataRoot)) {
      await copyDir(bundleDataRoot, dataRoot);
    } else {
      await ensureProjectDataStructure(dataRoot);
    }

    const storedProject = await readProjectData(dataRoot);
    const now = new Date().toISOString();
    const updatedProject = {
      id: projectId,
      dataRoot,
      name: storedProject?.name || baseName || "Untitled",
      folder: resolvedTargetFolder,
      scriptFile: path.basename(scriptPath),
      scriptPath,
      scriptHtml: storedProject?.scriptHtml || "",
      createdAt: storedProject?.createdAt || now,
      updatedAt: now,
      autosave: storedProject?.autosave ?? true,
      backupIntervalMinutes: storedProject?.backupIntervalMinutes ?? 10,
      links: storedProject?.links || [],
      assets: storedProject?.assets || []
    };

    await writeProjectData(dataRoot, updatedProject);
    await upsertProjectIndex(updatedProject, dataRoot, { touchOpened: true, touchUpdated: true });

    const scriptText = await fs.promises.readFile(scriptPath, "utf-8");
    return { project: updatedProject, scriptText };
  } catch (error) {
    logMainError("project:import-bundle failed", error);
    return null;
  } finally {
    if (tempRoot) {
      await fs.promises.rm(tempRoot, { recursive: true, force: true });
    }
  }
});

ipcMain.handle("projects:list", async () => {
  try {
    const projects = await loadProjectsIndex();
    return projects.sort((a, b) => {
      const left = a.lastOpenedAt || a.updatedAt || a.createdAt || "";
      const right = b.lastOpenedAt || b.updatedAt || b.createdAt || "";
      return right.localeCompare(left);
    });
  } catch (error) {
    logMainError("projects:list failed", error);
    return [];
  }
});

ipcMain.handle("project:delete", async (_event, payload) => {
  try {
    const scriptPath = payload?.scriptPath || payload?.path || payload;
    if (!scriptPath) return false;
    const projects = await loadProjectsIndex();
    const index = projects.findIndex((item) => item.scriptPath === scriptPath);
    const entry = index >= 0 ? projects[index] : null;
    if (fs.existsSync(scriptPath)) {
      await fs.promises.unlink(scriptPath);
    }

    const dataRoot = payload?.dataRoot || entry?.dataRoot;
    if (dataRoot && fs.existsSync(dataRoot)) {
      await fs.promises.rm(dataRoot, { recursive: true, force: true });
    }

    if (index >= 0) {
      projects.splice(index, 1);
      await saveProjectsIndex(projects);
    }

    return true;
  } catch (error) {
    logMainError("project:delete failed", error, { payload });
    return false;
  }
});
