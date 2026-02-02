const { contextBridge, ipcRenderer } = require("electron");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

contextBridge.exposeInMainWorld("scriptApp", {
  selectProjectFolder: () => ipcRenderer.invoke("dialog:select-project-folder"),
  openScriptFile: () => ipcRenderer.invoke("dialog:open-script-file"),
  openProjectBundle: () => ipcRenderer.invoke("dialog:open-project-bundle"),
  openAssetFile: () => ipcRenderer.invoke("dialog:open-asset-file"),
  revealInFolder: (targetPath) => ipcRenderer.invoke("system:reveal-in-folder", targetPath),
  resolvePath: (projectRoot, relativePath) => {
    if (!projectRoot || !relativePath) return null;
    return path.join(projectRoot, relativePath);
  },
  getAppRoot: () => ipcRenderer.invoke("system:app-root"),
  assetUrl: (projectRoot, relativePath) => {
    if (!projectRoot || !relativePath) return null;
    const fullPath = path.join(projectRoot, relativePath);
    const fileUrl = pathToFileURL(fullPath).toString();
    return fileUrl.replace("file:", "app-file:");
  },
  dirname: (targetPath) => (targetPath ? path.dirname(targetPath) : ""),
  exists: (targetPath) => ipcRenderer.invoke("fs:exists", targetPath),
  createProject: (parentFolder, projectName) =>
    ipcRenderer.invoke("project:create", parentFolder, projectName),
  createProjectAuto: () => ipcRenderer.invoke("project:create-auto"),
  openProject: (projectFolder) => ipcRenderer.invoke("project:open", projectFolder),
  listProjects: () => ipcRenderer.invoke("projects:list"),
  importProject: (scriptPath, parentFolder, projectName) =>
    ipcRenderer.invoke("project:import", scriptPath, parentFolder, projectName),
  saveProject: (project, scriptText) => ipcRenderer.invoke("project:save", project, scriptText),
  renameProject: (project, nextName) => ipcRenderer.invoke("project:rename", project, nextName),
  deleteProject: (payload) => ipcRenderer.invoke("project:delete", payload),
  writeBackup: (projectRoot, scriptText) =>
    ipcRenderer.invoke("project:backup", projectRoot, scriptText),
  addAsset: (projectRoot, sourcePath) =>
    ipcRenderer.invoke("project:add-asset", projectRoot, sourcePath),
  saveBlob: (projectRoot, payload) =>
    ipcRenderer.invoke("project:save-blob", projectRoot, payload),
  exportProject: (payload) => ipcRenderer.invoke("project:export", payload),
  exportProjectBundle: (project) => ipcRenderer.invoke("project:export-bundle", project),
  importProjectBundle: (bundlePath, targetFolder) =>
    ipcRenderer.invoke("project:import-bundle", bundlePath, targetFolder)
});
