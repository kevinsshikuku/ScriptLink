import React, { useEffect, useMemo, useRef, useState } from "react";
import { useEditor, EditorContent } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Underline from "@tiptap/extension-underline";
import { TextStyle } from "@tiptap/extension-text-style";
import FontFamily from "@tiptap/extension-font-family";
import TextAlign from "@tiptap/extension-text-align";
import Placeholder from "@tiptap/extension-placeholder";
import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";

const ensureScriptBridge = () => {
  if (typeof window === "undefined") return false;
  return Boolean(window.scriptApp?.createProject);
};

ensureScriptBridge();

const AUTOSAVE_DELAY_MS = 900;
const BACKUP_INTERVAL_MINUTES = 10;
const CONTEXT_CHARS = 40;
const BLOCK_SEPARATOR = "\n";
const DEFAULT_SCRIPT_FONT = "Georgia";
const DEFAULT_FONT_SIZE = 17;
const RECENTS_PAGE_SIZE = 50;

const linkTypes = {
  note: "Note",
  url: "Link",
  file: "File",
  sketch: "Sketch"
};

const statusClasses = {
  planned: "status planned",
  used: "status used",
  done: "status done",
  broken: "status broken"
};

const highlightPluginKey = new PluginKey("linkHighlight");

const FontSize = Extension.create({
  name: "fontSize",
  addOptions() {
    return {
      types: ["textStyle"]
    };
  },
  addGlobalAttributes() {
    return [
      {
        types: this.options.types,
        attributes: {
          fontSize: {
            default: null,
            parseHTML: (element) => element.style.fontSize || null,
            renderHTML: (attributes) => {
              if (!attributes.fontSize) return {};
              return { style: `font-size: ${attributes.fontSize}` };
            }
          }
        }
      }
    ];
  },
  addCommands() {
    return {
      setFontSize:
        (size) =>
        ({ chain }) =>
          chain().setMark("textStyle", { fontSize: size }).run(),
      unsetFontSize:
        () =>
        ({ chain }) =>
          chain().setMark("textStyle", { fontSize: null }).removeEmptyTextStyle().run()
    };
  }
});

const mapTextRangesToDocPositions = (doc, ranges) => {
  if (!doc || !ranges?.length) return [];
  const targets = [];
  ranges.forEach((range, index) => {
    if (Number.isFinite(range.start) && Number.isFinite(range.end)) {
      targets.push({ offset: range.start, index, kind: "start" });
      targets.push({ offset: range.end, index, kind: "end" });
    }
  });
  if (!targets.length) return ranges.map((range) => ({ ...range, startPos: null, endPos: null }));
  targets.sort((a, b) => a.offset - b.offset || (a.kind === "end" ? 1 : -1));

  const results = ranges.map((range) => ({ ...range, startPos: null, endPos: null }));
  let cursor = 0;
  let targetIndex = 0;
  let seenTextblock = false;

  const advance = (length, pos, isSeparator = false) => {
    if (length <= 0) return;
    const end = cursor + length;
    while (targetIndex < targets.length && targets[targetIndex].offset <= end) {
      const target = targets[targetIndex];
      const innerOffset = Math.max(0, target.offset - cursor);
      const resolvedPos = isSeparator ? pos : pos + Math.min(innerOffset, length);
      if (target.kind === "start") results[target.index].startPos = resolvedPos;
      else results[target.index].endPos = resolvedPos;
      targetIndex += 1;
    }
    cursor = end;
  };

  const walk = (node, pos) => {
    if (node.isTextblock) {
      if (seenTextblock) {
        advance(BLOCK_SEPARATOR.length, pos, true);
      }
      seenTextblock = true;
    }

    if (node.isText) {
      advance(node.text.length, pos, false);
      return;
    }

    if (node.type?.name === "hard_break") {
      advance(1, pos, false);
      return;
    }

    node.forEach((child, offset) => {
      walk(child, pos + 1 + offset);
    });
  };

  walk(doc, 0);

  return results.map((range) => ({
    ...range,
    startPos: range.startPos ?? doc.content.size,
    endPos: range.endPos ?? doc.content.size
  }));
};

const createLinkDecorations = (doc, ranges) => {
  if (!ranges?.length) return DecorationSet.empty;
  const mapped = mapTextRangesToDocPositions(doc, ranges);
  const decorations = mapped
    .filter((range) => range.startPos < range.endPos)
    .map((range) =>
      Decoration.inline(range.startPos, range.endPos, {
        class: `link-highlight${range.isActive ? " active" : ""}`,
        "data-selection-id": range.selectionId || ""
      })
    );
  return DecorationSet.create(doc, decorations);
};

const LinkHighlight = Extension.create({
  name: "linkHighlight",
  addCommands() {
    return {
      setLinkHighlights:
        (ranges = []) =>
        ({ tr, dispatch }) => {
          if (dispatch) {
            dispatch(tr.setMeta(highlightPluginKey, { ranges }));
          }
          return true;
        }
    };
  },
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: highlightPluginKey,
        state: {
          init: () => DecorationSet.empty,
          apply: (tr, set, _oldState, newState) => {
            const meta = tr.getMeta(highlightPluginKey);
            if (meta?.ranges) {
              return createLinkDecorations(newState.doc, meta.ranges);
            }
            if (tr.docChanged) {
              return set.map(tr.mapping, tr.doc);
            }
            return set;
          }
        },
        props: {
          decorations: (state) => highlightPluginKey.getState(state)
        }
      })
    ];
  }
});

const createDraftProject = () => {
  const now = new Date().toISOString();
  return {
    name: "Untitled",
    folder: "",
    dataRoot: "",
    scriptPath: "",
    scriptFile: "script.txt",
    scriptHtml: "",
    createdAt: now,
    updatedAt: now,
    autosave: false,
    backupIntervalMinutes: BACKUP_INTERVAL_MINUTES,
    links: [],
    assets: []
  };
};

const PROJECTS_ROOT_KEY = "scriptapp.projectsRoot";

const logError = (label, error, context) => {
  const details = context ? { context } : undefined;
  if (details) {
    console.error(`[${label}]`, error, details);
  } else {
    console.error(`[${label}]`, error);
  }
};

const loadProjectsRoot = () => {
  if (typeof window === "undefined") return "";
  try {
    return window.localStorage.getItem(PROJECTS_ROOT_KEY) || "";
  } catch (error) {
    return "";
  }
};

const storeProjectsRoot = (value) => {
  if (typeof window === "undefined") return;
  try {
    if (!value) {
      window.localStorage.removeItem(PROJECTS_ROOT_KEY);
    } else {
      window.localStorage.setItem(PROJECTS_ROOT_KEY, value);
    }
  } catch (error) {
    // ignore storage issues
  }
};

const generateId = (prefix) => {
  if (globalThis.crypto?.randomUUID) {
    return `${prefix}-${globalThis.crypto.randomUUID()}`;
  }
  return `${prefix}-${Math.random().toString(36).slice(2, 10)}`;
};

const buildTimestampName = () => {
  const stamp = new Date();
  const pad = (n) => `${n}`.padStart(2, "0");
  return `script-${stamp.getFullYear()}${pad(stamp.getMonth() + 1)}${pad(stamp.getDate())}-${pad(
    stamp.getHours()
  )}${pad(stamp.getMinutes())}${pad(stamp.getSeconds())}`;
};

const escapeHtml = (value) =>
  value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\"/g, "&quot;")
    .replace(/'/g, "&#039;");

const getBaseName = (value) => {
  if (!value) return "";
  const parts = value.split(/[\\/]/);
  return parts[parts.length - 1] || "";
};

const plainTextToHtml = (text) => {
  if (!text) return "";
  return `<p>${escapeHtml(text).replace(/\n/g, "<br />")}</p>`;
};

const getPlainTextFromDoc = (doc) =>
  doc ? doc.textBetween(0, doc.content.size, BLOCK_SEPARATOR, BLOCK_SEPARATOR) : "";

const getTextOffsetFromPos = (doc, pos) => {
  if (!doc) return 0;
  return doc.textBetween(0, pos, BLOCK_SEPARATOR, BLOCK_SEPARATOR).length;
};

const getSelectionAnchor = (text, startOffset, endOffset) => {
  const selectedText = text.slice(startOffset, endOffset);
  const prefixStart = Math.max(0, startOffset - CONTEXT_CHARS);
  const suffixEnd = Math.min(text.length, endOffset + CONTEXT_CHARS);
  return {
    selectedText,
    startOffset,
    endOffset,
    prefixContext: text.slice(prefixStart, startOffset),
    suffixContext: text.slice(endOffset, suffixEnd)
  };
};

const contextScore = (source, target, fromEnd) => {
  const max = Math.min(source.length, target.length);
  let score = 0;
  for (let i = 1; i <= max; i += 1) {
    const sChar = fromEnd ? source[source.length - i] : source[i - 1];
    const tChar = fromEnd ? target[target.length - i] : target[i - 1];
    if (sChar === tChar) score += 1;
    else break;
  }
  return score;
};

const resolveAnchor = (anchor, text) => {
  if (!anchor || !anchor.selectedText) return null;
  const { selectedText, startOffset, endOffset, prefixContext, suffixContext } = anchor;

  if (text.slice(startOffset, endOffset) === selectedText) {
    return { start: startOffset, end: endOffset, confidence: "offset" };
  }

  const matches = [];
  let idx = text.indexOf(selectedText);
  while (idx !== -1) {
    matches.push(idx);
    idx = text.indexOf(selectedText, idx + 1);
  }

  if (!matches.length) {
    if (Number.isFinite(startOffset) && startOffset >= 0 && startOffset < text.length) {
      const safeEnd = Number.isFinite(endOffset)
        ? Math.min(endOffset, text.length)
        : Math.min(startOffset + selectedText.length, text.length);
      if (safeEnd > startOffset) {
        return { start: startOffset, end: safeEnd, confidence: "fallback" };
      }
    }
    return null;
  }

  let best = { start: matches[0], score: -1 };
  matches.forEach((start) => {
    const before = text.slice(Math.max(0, start - prefixContext.length), start);
    const after = text.slice(start + selectedText.length, start + selectedText.length + suffixContext.length);
    const score = contextScore(prefixContext, before, true) + contextScore(suffixContext, after, false);
    if (score > best.score) best = { start, score };
  });

  return {
    start: best.start,
    end: best.start + selectedText.length,
    confidence: "context"
  };
};

export default function App() {
  const [theme, setTheme] = useState(() => {
    if (typeof window === "undefined") return "light";
    try {
      const saved = window.localStorage.getItem("theme");
      if (saved) return saved;
      return window.matchMedia?.("(prefers-color-scheme: dark)")?.matches ? "dark" : "light";
    } catch (error) {
      console.warn("[Theme] Failed to read theme from localStorage.", error);
      return "light";
    }
  });
  const [view, setView] = useState("startup");
  const [rightTab, setRightTab] = useState("selection");
  const [showExport, setShowExport] = useState(false);
  const [linkIntent, setLinkIntent] = useState(false);

  const [project, setProject] = useState(null);
  const [scriptText, setScriptText] = useState("");
  const [scriptHtml, setScriptHtml] = useState("");
  const [links, setLinks] = useState([]);
  const [assets, setAssets] = useState([]);
  const [missingAssets, setMissingAssets] = useState({});
  const [activeSelectionId, setActiveSelectionId] = useState(null);
  const [pendingSelection, setPendingSelection] = useState(null);
  const [autosaveStatus, setAutosaveStatus] = useState("idle");
  const [lastSavedAt, setLastSavedAt] = useState(null);
  const [dirty, setDirty] = useState(false);
  const [repairSelectionId, setRepairSelectionId] = useState(null);
  const [hasFileSystem, setHasFileSystem] = useState(
    Boolean(window.scriptApp?.createProject)
  );
  const [appRoot, setAppRoot] = useState("");
  const [projectsRoot, setProjectsRoot] = useState(() => loadProjectsRoot());
  const [recents, setRecents] = useState([]);
  const [recentsPage, setRecentsPage] = useState(1);
  const [openProjects, setOpenProjects] = useState([]);
  const [activeProjectKey, setActiveProjectKey] = useState(null);
  const [editingProjectKey, setEditingProjectKey] = useState(null);
  const [editingProjectName, setEditingProjectName] = useState("");
  const [showNewScriptModal, setShowNewScriptModal] = useState(false);
  const [pendingScriptName, setPendingScriptName] = useState("");
  const [pendingScriptRoot, setPendingScriptRoot] = useState("");
  const [showImportBundleModal, setShowImportBundleModal] = useState(false);
  const [pendingImportFolder, setPendingImportFolder] = useState("");
  const [pendingBundlePath, setPendingBundlePath] = useState("");
  const renameInputRef = useRef(null);

  useEffect(() => {
    if (typeof document === "undefined") return;
    document.documentElement.dataset.theme = theme;
    try {
      window.localStorage.setItem("theme", theme);
    } catch (error) {
      console.warn("[Theme] Failed to persist theme.", error);
    }
  }, [theme]);

  useEffect(() => {
    if (!editingProjectKey) return;
    const timer = setTimeout(() => {
      if (renameInputRef.current) {
        renameInputRef.current.focus();
        renameInputRef.current.select();
      }
    }, 0);
    return () => clearTimeout(timer);
  }, [editingProjectKey]);

  useEffect(() => {
    const onError = (event) => {
      logError("window.error", event.error || event.message);
    };
    const onRejection = (event) => {
      logError("unhandledrejection", event.reason || event);
    };
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onRejection);
    return () => {
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onRejection);
    };
  }, []);

  useEffect(() => {
    let active = true;
    const loadAppRoot = async () => {
      let root = "";
      if (window.scriptApp?.getAppRoot) {
        root = await window.scriptApp.getAppRoot();
      }
      if (active) setAppRoot(root || "");
    };
    loadAppRoot();
    return () => {
      active = false;
    };
  }, [hasFileSystem]);

  const groupedSelections = useMemo(() => {
    const map = new Map();
    links.forEach((link) => {
      if (!map.has(link.selectionId)) {
        map.set(link.selectionId, {
          selectionId: link.selectionId,
          anchor: {
            selectedText: link.selectedText,
            startOffset: link.startOffset,
            endOffset: link.endOffset,
            prefixContext: link.prefixContext,
            suffixContext: link.suffixContext
          },
          links: []
        });
      }
      map.get(link.selectionId).links.push(link);
    });
    return Array.from(map.values());
  }, [links]);

  const resolvedSelections = useMemo(() => {
    return groupedSelections.map((group) => {
      const resolved = resolveAnchor(group.anchor, scriptText);
      return {
        ...group,
        resolved,
        broken: !resolved
      };
    });
  }, [groupedSelections, scriptText]);

  const brokenMap = useMemo(() => {
    const map = new Map();
    resolvedSelections.forEach((item) => {
      map.set(item.selectionId, item.broken);
    });
    return map;
  }, [resolvedSelections]);

  const linksWithBroken = useMemo(() => {
    return links.map((link) => {
      const anchorBroken = brokenMap.get(link.selectionId) || false;
      const assetMissing = missingAssets[link.id] || false;
      return {
        ...link,
        broken: anchorBroken || assetMissing,
        missing: assetMissing
      };
    });
  }, [links, brokenMap, missingAssets]);

  const highlightRanges = useMemo(() => {
    return resolvedSelections
      .filter((item) => item.resolved)
      .map((item) => ({
        selectionId: item.selectionId,
        start: item.resolved.start,
        end: item.resolved.end,
        isActive: item.selectionId === activeSelectionId
      }));
  }, [resolvedSelections, activeSelectionId]);

  const selectionLinks = useMemo(() => {
    if (!activeSelectionId) return [];
    return linksWithBroken.filter((link) => link.selectionId === activeSelectionId);
  }, [linksWithBroken, activeSelectionId]);

  const autosaveDelay = useMemo(() => {
    const length = scriptText.length;
    if (length > 500000) return 2500;
    if (length > 200000) return 1800;
    if (length > 100000) return 1400;
    return AUTOSAVE_DELAY_MS;
  }, [scriptText.length]);

  useEffect(() => {
    if (!project || !dirty || !project.autosave) return;
    setAutosaveStatus("saving");
    const timer = setTimeout(async () => {
      await saveProject();
    }, autosaveDelay);
    return () => clearTimeout(timer);
  }, [scriptText, scriptHtml, links, assets, project, dirty, autosaveDelay]);

  useEffect(() => {
    if (hasFileSystem) return;
    let attempts = 0;
    const timer = setInterval(() => {
      attempts += 1;
      if (window.scriptApp?.createProject) {
        setHasFileSystem(true);
        clearInterval(timer);
      } else if (attempts > 20) {
        clearInterval(timer);
      }
    }, 250);
    return () => clearInterval(timer);
  }, [hasFileSystem]);

  useEffect(() => {
    if (!project) return undefined;
    const interval = setInterval(() => {
      if (!project.dataRoot) return;
      window.scriptApp?.writeBackup(project.dataRoot, scriptText);
    }, BACKUP_INTERVAL_MINUTES * 60 * 1000);
    return () => clearInterval(interval);
  }, [project, scriptText]);

  useEffect(() => {
    let active = true;
    const checkAssets = async () => {
      if (!project || !project.dataRoot || !window.scriptApp?.resolvePath || !window.scriptApp?.exists) {
        if (active) setMissingAssets({});
        return;
      }
      const checks = await Promise.all(
        links
          .filter((link) => link.location)
          .map(async (link) => {
            const absPath = window.scriptApp.resolvePath(project.dataRoot, link.location);
            const exists = absPath ? await window.scriptApp.exists(absPath) : true;
            return [link.id, !exists];
          })
      );
      const map = {};
      checks.forEach(([id, missing]) => {
        map[id] = missing;
      });
      if (active) setMissingAssets(map);
    };
    checkAssets();
    return () => {
      active = false;
    };
  }, [links, project]);

  useEffect(() => {
    const handler = (event) => {
      if (event.ctrlKey && event.key.toLowerCase() === "s") {
        event.preventDefault();
        saveProject();
      }
      if (event.ctrlKey && event.key.toLowerCase() === "l") {
        event.preventDefault();
        if (pendingSelection?.selectedText) {
          setLinkIntent(true);
          setRightTab("selection");
        }
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [pendingSelection]);

  const saveProject = async () => {
    if (!project) return;
    const payload = {
      ...project,
      scriptHtml,
      links: linksWithBroken,
      assets
    };
    try {
      const success = await window.scriptApp?.saveProject(payload, scriptText);
      if (success) {
        setAutosaveStatus("saved");
        setLastSavedAt(new Date().toISOString());
        setDirty(false);
        setProject(payload);
      } else {
        console.warn("[Save Project] saveProject returned false.");
        setAutosaveStatus("error");
      }
    } catch (error) {
      logError("Save Project failed", error);
      setAutosaveStatus("error");
    }
  };

  const handleSelectionChange = (startOffset, endOffset, currentText) => {
    const text = currentText ?? scriptText;
    if (startOffset === endOffset) {
      const range = highlightRanges.find(
        (item) => startOffset >= item.start && startOffset <= item.end
      );
      if (range) {
        const target = resolvedSelections.find((item) => item.selectionId === range.selectionId);
        if (target?.resolved) {
          const anchor = getSelectionAnchor(text, target.resolved.start, target.resolved.end);
          setPendingSelection({ ...anchor, selectionId: target.selectionId });
        }
        setActiveSelectionId(range.selectionId);
        setRightTab("selection");
        setLinkIntent(true);
      } else {
        setPendingSelection(null);
        setActiveSelectionId(null);
        setLinkIntent(false);
      }
      return;
    }

    const anchor = getSelectionAnchor(text, startOffset, endOffset);
    const match = links.find(
      (link) =>
        link.selectedText === anchor.selectedText &&
        link.startOffset === anchor.startOffset &&
        link.endOffset === anchor.endOffset
    );
    setPendingSelection({ ...anchor, selectionId: match?.selectionId || null });
    if (match?.selectionId) {
      setActiveSelectionId(match.selectionId);
      setRightTab("selection");
    } else {
      setActiveSelectionId(null);
    }
    setLinkIntent(true);
  };

  const handleHighlightClick = (selectionId) => {
    const target = resolvedSelections.find((item) => item.selectionId === selectionId);
    if (target?.resolved) {
      const anchor = getSelectionAnchor(scriptText, target.resolved.start, target.resolved.end);
      setPendingSelection({ ...anchor, selectionId });
    } else {
      const link = links.find((item) => item.selectionId === selectionId);
      if (!link) return;
      setPendingSelection({
        selectedText: link.selectedText,
        startOffset: link.startOffset,
        endOffset: link.endOffset,
        prefixContext: link.prefixContext,
        suffixContext: link.suffixContext,
        selectionId
      });
    }
    setActiveSelectionId(selectionId);
    setRightTab("selection");
    setLinkIntent(true);
  };

  const handleScriptUpdate = ({ text, html }) => {
    setScriptText(text);
    setScriptHtml(html);
    if (text !== scriptText || html !== scriptHtml) {
      setDirty(true);
    }
  };

  const refreshRecents = async () => {
    if (!window.scriptApp?.listProjects) return;
    try {
      const items = await window.scriptApp.listProjects();
      setRecents(Array.isArray(items) ? items : []);
    } catch (error) {
      logError("recents:refresh failed", error);
    }
  };

  const updateRecents = () => {
    refreshRecents();
  };

  const updateRecentsName = () => {
    refreshRecents();
  };

  useEffect(() => {
    if (!hasFileSystem) return;
    refreshRecents();
  }, [hasFileSystem]);

  useEffect(() => {
    setRecentsPage((page) => {
      const totalPages = Math.max(1, Math.ceil(recents.length / RECENTS_PAGE_SIZE));
      return Math.min(page, totalPages);
    });
  }, [recents.length]);


  const getProjectKey = (projectData) => {
    if (!projectData) return generateId("draft");
    return projectData.scriptPath || projectData.folder || projectData.name || generateId("draft");
  };

  const getScriptHtmlForProject = (projectData, textValue) => {
    if (projectData?.scriptHtml) return projectData.scriptHtml;
    return plainTextToHtml(textValue || "");
  };

  const startRenameProject = (key, currentName) => {
    setEditingProjectKey(key);
    setEditingProjectName(currentName || "Untitled");
  };

  const cancelRenameProject = () => {
    setEditingProjectKey(null);
    setEditingProjectName("");
  };

  const commitRenameProject = async () => {
    const key = editingProjectKey;
    if (!key) return;
    const nextName = editingProjectName.trim();
    if (!nextName) {
      cancelRenameProject();
      return;
    }

    const targetSnapshot = openProjects.find((item) => item.key === key);
    const targetProject = targetSnapshot?.project || (activeProjectKey === key ? project : null);
    if (!targetProject) {
      cancelRenameProject();
      return;
    }

    const canRenameOnDisk = targetProject.scriptPath && window.scriptApp?.renameProject;

    if (!canRenameOnDisk) {
      const updatedProject = { ...targetProject, name: nextName };
      setOpenProjects((prev) =>
        prev.map((item) =>
          item.key === key ? { ...item, project: { ...item.project, name: nextName } } : item
        )
      );

      if (activeProjectKey === key && project) {
        setProject(updatedProject);
        setDirty(true);
        updateRecentsName(updatedProject);
        if (updatedProject.folder && window.scriptApp?.saveProject) {
          try {
            await window.scriptApp.saveProject(
              { ...updatedProject, scriptHtml, links: linksWithBroken, assets },
              scriptText
            );
          } catch (error) {
            logError("Rename Project failed", error);
          }
        }
      } else if (targetSnapshot?.project?.folder && window.scriptApp?.saveProject) {
        const payload = {
          ...targetSnapshot.project,
          name: nextName,
          scriptHtml: targetSnapshot.scriptHtml || "",
          links: targetSnapshot.links || [],
          assets: targetSnapshot.assets || []
        };
        try {
          await window.scriptApp.saveProject(payload, targetSnapshot.scriptText || "");
          updateRecentsName(payload);
        } catch (error) {
          logError("Rename Project failed", error);
        }
      }

      cancelRenameProject();
      return;
    }

    try {
      const result = await window.scriptApp.renameProject(targetProject, nextName);
      if (!result?.project) {
        cancelRenameProject();
        return;
      }
      const renamedProject = result.project;
      const newKey = getProjectKey(renamedProject);

      setOpenProjects((prev) =>
        prev.map((item) =>
          item.key === key
            ? { ...item, key: newKey, project: { ...item.project, ...renamedProject } }
            : item
        )
      );

      if (activeProjectKey === key) {
        setActiveProjectKey(newKey);
        setProject(renamedProject);
      }
      updateRecents();
    } catch (error) {
      logError("Rename Project failed", error);
    }

    cancelRenameProject();
  };

  const upsertOpenProject = (snapshot) => {
    setOpenProjects((prev) => {
      const existingIndex = prev.findIndex((item) => item.key === snapshot.key);
      if (existingIndex === -1) {
        return [...prev, snapshot];
      }
      const next = [...prev];
      next[existingIndex] = { ...next[existingIndex], ...snapshot };
      return next;
    });
  };

  const loadProjectSnapshot = (snapshot) => {
    if (!snapshot) return;
    setProject(snapshot.project || null);
    setScriptText(snapshot.scriptText || "");
    setScriptHtml(snapshot.scriptHtml || "");
    setLinks(snapshot.links || []);
    setAssets(snapshot.assets || []);
    setAutosaveStatus(snapshot.autosaveStatus || "idle");
    setLastSavedAt(snapshot.lastSavedAt || null);
    setDirty(Boolean(snapshot.dirty));
    setActiveSelectionId(snapshot.activeSelectionId || null);
    setPendingSelection(snapshot.pendingSelection || null);
    setRightTab("selection");
    setLinkIntent(false);
    setView("editor");
  };

  const persistActiveProject = () => {
    if (!activeProjectKey || !project) return;
    upsertOpenProject({
      key: activeProjectKey,
      project,
      scriptText,
      scriptHtml,
      links,
      assets,
      autosaveStatus,
      lastSavedAt,
      dirty,
      activeSelectionId,
      pendingSelection
    });
  };

  const handleSwitchProject = (key) => {
    if (!key || key === activeProjectKey) {
      if (project) setView("editor");
      return;
    }
    persistActiveProject();
    const target = openProjects.find((item) => item.key === key);
    if (target) {
      setActiveProjectKey(key);
      loadProjectSnapshot(target);
    }
  };

  const resolveNewScriptRoot = async () => {
    let root = "";
    if (recents?.length) {
      const latest = recents[0];
      if (latest?.scriptPath) {
        root = window.scriptApp?.dirname ? window.scriptApp.dirname(latest.scriptPath) : "";
      } else if (latest?.folder) {
        root = latest.folder;
      }
    }
    if (!root) root = projectsRoot;
    if (!root) {
      root = await window.scriptApp?.selectProjectFolder();
    }
    return root || "";
  };

  const finalizeNewScript = async () => {
    const name = pendingScriptName.trim();
    if (!name) return;
    if (!pendingScriptRoot) return;
    try {
      const result = await window.scriptApp.createProject(pendingScriptRoot, name);
      if (!result?.project) {
        console.warn("[New Script] No project returned from createProject.");
        return;
      }
      setShowNewScriptModal(false);
      setPendingScriptName("");
      setPendingScriptRoot("");
      setProject(result.project);
      const nextScriptText = result.scriptText || "";
      setScriptText(nextScriptText);
      setScriptHtml(getScriptHtmlForProject(result.project, nextScriptText));
      setLinks(result.project.links || []);
      setAssets(result.project.assets || []);
      setView("editor");
      setDirty(false);
      setAutosaveStatus("idle");
      setLastSavedAt(null);
      const key = getProjectKey(result.project);
      setActiveProjectKey(key);
      upsertOpenProject({
        key,
        project: result.project,
        scriptText: nextScriptText,
        scriptHtml: getScriptHtmlForProject(result.project, nextScriptText),
        links: result.project.links || [],
        assets: result.project.assets || [],
        autosaveStatus: "idle",
        lastSavedAt: null,
        dirty: false,
        activeSelectionId: null,
        pendingSelection: null
      });
      updateRecents();
    } catch (error) {
      logError("New Script failed", error);
    }
  };

  const handleNewScript = async () => {
    try {
      if (!window.scriptApp?.createProject) {
        console.warn("[New Script] Filesystem bridge missing, opening draft mode.");
        const draft = createDraftProject();
        setProject(draft);
        setScriptText("");
        setScriptHtml("");
        setLinks([]);
        setAssets([]);
        setView("editor");
        setDirty(false);
        setAutosaveStatus("idle");
        setLastSavedAt(null);
        const key = getProjectKey(draft);
        setActiveProjectKey(key);
        upsertOpenProject({
          key,
          project: draft,
          scriptText: "",
          scriptHtml: "",
          links: [],
          assets: [],
          autosaveStatus: "idle",
          lastSavedAt: null,
          dirty: false,
          activeSelectionId: null,
          pendingSelection: null
        });
        return;
      }
      const root = await resolveNewScriptRoot();
      if (!root) {
        console.warn("[New Script] Folder selection canceled.");
        return;
      }
      setProjectsRoot(root);
      storeProjectsRoot(root);
      setPendingScriptRoot(root);
      setPendingScriptName(buildTimestampName());
      setShowNewScriptModal(true);
    } catch (error) {
      logError("New Script failed", error);
    }
  };

  const handleOpenProject = async () => {
    try {
      const scriptPath = await window.scriptApp?.openScriptFile();
      if (!scriptPath) {
        console.warn("[Open Project] Script selection canceled.");
        return;
      }
      const result = await window.scriptApp?.openProject(scriptPath);
      if (!result?.project) {
        console.warn("[Open Project] No project returned.");
        return;
      }
      if (result.project.folder) {
        setProjectsRoot(result.project.folder);
        storeProjectsRoot(result.project.folder);
      }
      setProject(result.project);
      const nextScriptText = result.scriptText || "";
      setScriptText(nextScriptText);
      setScriptHtml(getScriptHtmlForProject(result.project, nextScriptText));
      setLinks(result.project.links || []);
      setAssets(result.project.assets || []);
      setView("editor");
      setDirty(false);
      const key = getProjectKey(result.project);
      setActiveProjectKey(key);
      upsertOpenProject({
        key,
        project: result.project,
        scriptText: nextScriptText,
        scriptHtml: getScriptHtmlForProject(result.project, nextScriptText),
        links: result.project.links || [],
        assets: result.project.assets || [],
        autosaveStatus: "idle",
        lastSavedAt: null,
        dirty: false,
        activeSelectionId: null,
        pendingSelection: null
      });
      updateRecents();
    } catch (error) {
      logError("Open Project failed", error);
    }
  };

  const handleImportProject = async () => {
    setPendingImportFolder(projectsRoot || "");
    setPendingBundlePath("");
    setShowImportBundleModal(true);
  };

  const handlePickImportFolder = async () => {
    const folder = await window.scriptApp?.selectProjectFolder();
    if (folder) {
      setPendingImportFolder(folder);
    }
  };

  const handlePickBundleFile = async () => {
    const bundlePath = await window.scriptApp?.openProjectBundle();
    if (bundlePath) {
      setPendingBundlePath(bundlePath);
    }
  };

  const finalizeImportBundle = async () => {
    if (!pendingBundlePath || !pendingImportFolder) return;
    try {
      if (!window.scriptApp?.importProjectBundle) {
        console.warn("[Import Project] importProjectBundle bridge missing.");
        return;
      }
      const result = await window.scriptApp.importProjectBundle(
        pendingBundlePath,
        pendingImportFolder
      );
      if (!result?.project) {
        console.warn("[Import Project] No project returned from bundle import.");
        return;
      }
      setShowImportBundleModal(false);
      setPendingBundlePath("");
      setPendingImportFolder("");
      setProject(result.project);
      const nextScriptText = result.scriptText || "";
      setScriptText(nextScriptText);
      setScriptHtml(getScriptHtmlForProject(result.project, nextScriptText));
      setLinks(result.project.links || []);
      setAssets(result.project.assets || []);
      setView("editor");
      setDirty(false);
      const key = getProjectKey(result.project);
      setActiveProjectKey(key);
      if (result.project.folder) {
        setProjectsRoot(result.project.folder);
        storeProjectsRoot(result.project.folder);
      }
      upsertOpenProject({
        key,
        project: result.project,
        scriptText: nextScriptText,
        scriptHtml: getScriptHtmlForProject(result.project, nextScriptText),
        links: result.project.links || [],
        assets: result.project.assets || [],
        autosaveStatus: "idle",
        lastSavedAt: null,
        dirty: false,
        activeSelectionId: null,
        pendingSelection: null
      });
      updateRecents();
    } catch (error) {
      logError("Import Project failed", error);
    }
  };

  const handleOpenRecent = async (scriptPath) => {
    try {
      if (!scriptPath || !window.scriptApp?.openProject) return;
      const result = await window.scriptApp.openProject(scriptPath);
      if (!result?.project) {
        console.warn("[Open Recent] No project returned.", { scriptPath });
        return;
      }
      if (result.project.folder) {
        setProjectsRoot(result.project.folder);
        storeProjectsRoot(result.project.folder);
      }
      setProject(result.project);
      const nextScriptText = result.scriptText || "";
      setScriptText(nextScriptText);
      setScriptHtml(getScriptHtmlForProject(result.project, nextScriptText));
      setLinks(result.project.links || []);
      setAssets(result.project.assets || []);
      setView("editor");
      setDirty(false);
      const key = getProjectKey(result.project);
      setActiveProjectKey(key);
      upsertOpenProject({
        key,
        project: result.project,
        scriptText: nextScriptText,
        scriptHtml: getScriptHtmlForProject(result.project, nextScriptText),
        links: result.project.links || [],
        assets: result.project.assets || [],
        autosaveStatus: "idle",
        lastSavedAt: null,
        dirty: false,
        activeSelectionId: null,
        pendingSelection: null
      });
      updateRecents();
    } catch (error) {
      logError("Open Recent failed", error, { scriptPath });
    }
  };

  const handleDeleteProject = async (projectItem) => {
    if (!projectItem?.scriptPath || !window.scriptApp?.deleteProject) return;
    const name = projectItem.name || "Untitled";
    const confirmed = window.confirm(
      `Delete "${name}"? This removes the script file and its internal data.`
    );
    if (!confirmed) return;
    try {
      const success = await window.scriptApp.deleteProject(projectItem);
      if (!success) {
        console.warn("[Delete Project] deleteProject returned false.");
        return;
      }
      setOpenProjects((prev) =>
        prev.filter((item) => item.project?.scriptPath !== projectItem.scriptPath)
      );
      if (project?.scriptPath === projectItem.scriptPath) {
        setProject(null);
        setScriptText("");
        setScriptHtml("");
        setLinks([]);
        setAssets([]);
        setView("startup");
        setActiveProjectKey(null);
      }
      updateRecents();
    } catch (error) {
      logError("Delete Project failed", error, { folder: projectItem.folder });
    }
  };

  const handleChooseNewScriptFolder = async () => {
    const selected = await window.scriptApp?.selectProjectFolder();
    if (!selected) return;
    setPendingScriptRoot(selected);
    setProjectsRoot(selected);
    storeProjectsRoot(selected);
  };

  const handleCreateLink = async (payload) => {
    const baseSelection = payload?.selection || pendingSelection;
    if (!baseSelection || !project) return false;
    try {
      let selectionId = baseSelection.selectionId;
      if (!selectionId) selectionId = generateId("sel");

      let location = null;
      let assetType = null;
      if (payload.asset) {
        setAssets((prev) => [...prev, payload.asset]);
        location = payload.asset.path;
        assetType = payload.asset.type;
      } else if (payload.type === "file") {
        let sourcePath = payload.filePath;
        if (!sourcePath) {
          sourcePath = await window.scriptApp?.openAssetFile();
        }
        if (!sourcePath) {
          console.warn("[Create Link] Asset selection canceled.");
          return false;
        }
        const asset = await window.scriptApp?.addAsset(project.dataRoot, sourcePath);
        if (asset) {
          setAssets((prev) => [...prev, asset]);
          location = asset.path;
          assetType = asset.type;
        } else {
          console.warn("[Create Link] addAsset returned null.");
          return false;
        }
      }

      const newLink = {
        id: generateId("lnk"),
        selectionId,
        selectedText: baseSelection.selectedText,
        startOffset: baseSelection.startOffset,
        endOffset: baseSelection.endOffset,
        prefixContext: baseSelection.prefixContext,
        suffixContext: baseSelection.suffixContext,
        type: payload.type,
        title: payload.title || linkTypes[payload.type],
        note: payload.note || "",
        url: payload.url || "",
        location,
        assetType,
        status: "planned",
        createdAt: new Date().toISOString()
      };

      setLinks((prev) => [...prev, newLink]);
      setActiveSelectionId(selectionId);
      setRightTab("selection");
      setLinkIntent(true);
      setPendingSelection({
        ...baseSelection,
        selectionId
      });
      setDirty(true);
      return true;
    } catch (error) {
      logError("Create Link failed", error);
      return false;
    }
  };

  const handleExport = async (exportType, exportFolder) => {
    if (!project) return;
    if (exportType === "bundle") {
      try {
        if (dirty) {
          await saveProject();
        }
        const outPath = await window.scriptApp?.exportProjectBundle(project);
        if (outPath) {
          window.scriptApp?.revealInFolder(outPath);
        } else {
          console.warn("[Export] exportProjectBundle returned null.");
        }
      } catch (error) {
        logError("Export bundle failed", error);
      }
      return;
    }
    const payload = {
      project: {
        ...project,
        links: linksWithBroken,
        assets
      },
      scriptText,
      exportType,
      exportFolder
    };
    try {
      const outPath = await window.scriptApp?.exportProject(payload);
      if (outPath) {
        window.scriptApp?.revealInFolder(outPath);
      } else {
        console.warn("[Export] exportProject returned null.");
      }
    } catch (error) {
      logError("Export failed", error, { exportType, exportFolder });
    }
  };

  const handleRelinkAsset = async (linkId) => {
    try {
      const link = links.find((item) => item.id === linkId);
      if (!link || !project) return;
      const sourcePath = await window.scriptApp?.openAssetFile();
      if (!sourcePath) {
        console.warn("[Relink Asset] Asset selection canceled.");
        return;
      }
      const asset = await window.scriptApp?.addAsset(project.dataRoot, sourcePath);
      if (!asset) {
        console.warn("[Relink Asset] addAsset returned null.");
        return;
      }
      setAssets((prev) => [...prev, asset]);
      setLinks((prev) =>
        prev.map((item) =>
          item.id === linkId
            ? {
                ...item,
                location: asset.path,
                assetType: asset.type,
                missing: false
              }
            : item
        )
      );
      setDirty(true);
    } catch (error) {
      logError("Relink Asset failed", error, { linkId });
    }
  };

  const handleRepairAnchor = (selectionId) => {
    setRepairSelectionId(selectionId);
  };

  const applyAnchorRepair = () => {
    if (!repairSelectionId || !pendingSelection) return;
    setLinks((prev) =>
      prev.map((link) =>
        link.selectionId === repairSelectionId
          ? {
              ...link,
              selectedText: pendingSelection.selectedText,
              startOffset: pendingSelection.startOffset,
              endOffset: pendingSelection.endOffset,
              prefixContext: pendingSelection.prefixContext,
              suffixContext: pendingSelection.suffixContext
            }
          : link
      )
    );
    setActiveSelectionId(repairSelectionId);
    setRepairSelectionId(null);
    setDirty(true);
  };

  const updateLink = (id, updates) => {
    setLinks((prev) => prev.map((link) => (link.id === id ? { ...link, ...updates } : link)));
    setDirty(true);
  };

  const deleteLink = (id) => {
    setLinks((prev) => prev.filter((link) => link.id !== id));
    setDirty(true);
  };

  return (
    <div className={`app-shell ${view === "startup" ? "startup" : ""}`}>
      <div className="project-tabs-bar">
        <div className="project-tabs">
          {openProjects.map((item) => (
            <button
              key={item.key}
              className={`project-tab ${item.key === activeProjectKey ? "active" : ""}`}
              onClick={() => {
                if (editingProjectKey === item.key) return;
                handleSwitchProject(item.key);
              }}
              onDoubleClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                startRenameProject(item.key, item.project?.name);
              }}
            >
              <span className="tab-dot" aria-hidden="true" />
              {editingProjectKey === item.key ? (
                <input
                  ref={renameInputRef}
                  className="project-tab-input"
                  value={editingProjectName}
                  onChange={(event) => setEditingProjectName(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      commitRenameProject();
                    }
                    if (event.key === "Escape") {
                      event.preventDefault();
                      cancelRenameProject();
                    }
                  }}
                  onBlur={() => commitRenameProject()}
                  onMouseDown={(event) => event.stopPropagation()}
                  onClick={(event) => event.stopPropagation()}
                />
              ) : (
                <span className="tab-title">{item.project?.name || "Untitled"}</span>
              )}
            </button>
          ))}
          <button
            className="project-tab add"
            onClick={() => {
              persistActiveProject();
              setView("startup");
            }}
          >
            +
          </button>
        </div>
      </div>
      {view === "startup" && (
        <header className="app-titlebar startup">
          <div>
            <span className="app-badge">Offline</span>
            <span className="app-title">Script Writing + Reference Linking</span>
          </div>
        </header>
      )}

      {view === "startup" ? (
        <StartupScreen
          onNewScript={handleNewScript}
          onOpen={handleOpenProject}
          onImport={handleImportProject}
          onOpenRecent={handleOpenRecent}
          onDeleteProject={handleDeleteProject}
          hasFileSystem={hasFileSystem}
          appRoot={appRoot}
          projectsRoot={projectsRoot}
          recents={recents}
          recentsPage={recentsPage}
          onLoadMoreRecents={() => setRecentsPage((page) => page + 1)}
        />
      ) : (
        <EditorScreen
          project={project}
          scriptHtml={scriptHtml}
          onScriptUpdate={handleScriptUpdate}
          onSelectionChange={handleSelectionChange}
          rightTab={rightTab}
          onTabChange={setRightTab}
          onOpenExport={() => setShowExport(true)}
          onShareProject={() => handleExport("bundle")}
          selectionLinks={selectionLinks}
          allLinks={linksWithBroken}
          assets={assets}
          autosaveStatus={autosaveStatus}
          lastSavedAt={lastSavedAt}
          onUpdateLink={updateLink}
          onDeleteLink={deleteLink}
          onCreateLink={handleCreateLink}
          onCancelLink={() => {
            setLinkIntent(false);
            setRightTab("selection");
          }}
          linkIntent={linkIntent}
          activeSelection={pendingSelection}
          highlightRanges={highlightRanges}
          onHighlightClick={handleHighlightClick}
          theme={theme}
          onToggleTheme={() => setTheme(theme === "dark" ? "light" : "dark")}
          projectFolder={project?.folder || ""}
          projectDataRoot={project?.dataRoot || ""}
          editorKey={activeProjectKey}
        />
      )}

      {showExport && (
        <ExportModal
          onClose={() => setShowExport(false)}
          onExport={handleExport}
        />
      )}

      {repairSelectionId && (
        <RepairModal
          selection={pendingSelection}
          onClose={() => setRepairSelectionId(null)}
          onApply={applyAnchorRepair}
        />
      )}

      {showNewScriptModal && (
        <NewScriptModal
          name={pendingScriptName}
          folder={pendingScriptRoot}
          onNameChange={setPendingScriptName}
          onPickFolder={handleChooseNewScriptFolder}
          onClose={() => setShowNewScriptModal(false)}
          onCreate={finalizeNewScript}
        />
      )}
      {showImportBundleModal && (
        <ImportBundleModal
          folder={pendingImportFolder}
          bundlePath={pendingBundlePath}
          onPickFolder={handlePickImportFolder}
          onPickBundle={handlePickBundleFile}
          onClose={() => setShowImportBundleModal(false)}
          onImport={finalizeImportBundle}
        />
      )}
    </div>
  );
}

function StartupScreen({
  onNewScript,
  onOpen,
  onImport,
  onOpenRecent,
  onDeleteProject,
  hasFileSystem,
  appRoot,
  projectsRoot,
  recents,
  recentsPage,
  onLoadMoreRecents
}) {
  const rootLabel = appRoot || "the app data folder";
  const projectsLabel = projectsRoot || "Choose a folder to store your scripts.";
  return (
    <div className="startup-screen">
      <div className="startup-actions">
        <button className="action-card" onClick={onNewScript}>
          <span className="action-icon">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M12 5v14M5 12h14" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
          </span>
          <span className="action-title">Create new script</span>
        </button>
        <button className="action-card" onClick={onOpen} disabled={!hasFileSystem}>
          <span className="action-icon">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path
                d="M4 17V7a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2Z"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
                fill="none"
              />
            </svg>
          </span>
          <span className="action-title">Open script file</span>
        </button>
        <button className="action-card" onClick={onImport} disabled={!hasFileSystem}>
          <span className="action-icon">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path
                d="M12 4v10M8 10l4 4 4-4M6 20h12"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
                fill="none"
              />
            </svg>
          </span>
          <span className="action-title">Import project</span>
        </button>
      </div>

      <div className="startup-info">
        {hasFileSystem ? (
          <span>Scripts folder: {projectsLabel} | App data: {rootLabel}.</span>
        ) : (
          <span>Preview mode: run the app with Electron to enable file access.</span>
        )}
      </div>

      <section className="startup-recents">
        <div className="section-title">Scripts</div>
        {recents.length === 0 ? (
          <div className="recent-empty">No scripts yet.</div>
        ) : (
          <div className="recent-list">
            {recents.slice(0, recentsPage * RECENTS_PAGE_SIZE).map((item) => (
              <div key={item.id || item.scriptPath || item.folder} className="recent-item">
                <button
                  className="recent-open"
                  onClick={() => onOpenRecent(item.scriptPath || item.folder)}
                  disabled={!hasFileSystem}
                >
                  <div className="recent-left">
                    <span className="recent-icon" aria-hidden="true">
                      <svg viewBox="0 0 24 24">
                        <path
                          d="M12 7v5l3 2M12 3a9 9 0 1 0 9 9"
                          stroke="currentColor"
                          strokeWidth="1.6"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          fill="none"
                        />
                      </svg>
                    </span>
                    <span className="recent-name">{item.name || "Untitled"}</span>
                  </div>
                  <span className="recent-path">{item.scriptPath || item.folder}</span>
                </button>
                <button
                  className="recent-delete"
                  onClick={() => onDeleteProject?.(item)}
                  disabled={!hasFileSystem}
                >
                  Delete
                </button>
              </div>
            ))}
            {recents.length > recentsPage * RECENTS_PAGE_SIZE && (
              <button
                className="recent-load-more"
                onClick={onLoadMoreRecents}
              >
                Load more scripts
              </button>
            )}
          </div>
        )}
      </section>
    </div>
  );
}

function EditorScreen({
  project,
  scriptHtml,
  onScriptUpdate,
  onSelectionChange,
  rightTab,
  onTabChange,
  onOpenExport,
  onShareProject,
  selectionLinks,
  allLinks,
  assets,
  autosaveStatus,
  lastSavedAt,
  onUpdateLink,
  onDeleteLink,
  onCreateLink,
  onCancelLink,
  linkIntent,
  activeSelection,
  highlightRanges,
  onHighlightClick,
  theme,
  onToggleTheme,
  projectFolder,
  projectDataRoot,
  editorKey
}) {
  const statusLabel = autosaveStatus === "saving" ? "Saving..." : autosaveStatus === "saved" ? "Saved" : "Idle";
  const lastSavedLabel = lastSavedAt ? new Date(lastSavedAt).toLocaleTimeString() : "";
  const autosaveLabel = project?.autosave ? "Autosave On" : "Autosave Off";
  const projectFolderLabel = project?.folder ? project.folder : "Draft (not saved)";

  const editor = useEditor(
    {
      extensions: [
        StarterKit.configure({ history: true }),
        Underline,
        TextStyle,
        FontFamily,
        FontSize,
        TextAlign.configure({ types: ["heading", "paragraph"] }),
        Placeholder.configure({ placeholder: "Start writing your script here..." }),
        LinkHighlight
      ],
      content: scriptHtml || "<p></p>",
      editorProps: {
        attributes: {
          class: "script-prosemirror",
          spellcheck: "true"
        },
        handleClick: (_view, _pos, event) => {
          const target = event?.target;
          if (!(target instanceof HTMLElement)) return false;
          const hit = target.closest?.(".link-highlight");
          const selectionId = hit?.dataset?.selectionId;
          if (selectionId) {
            onHighlightClick?.(selectionId);
            return true;
          }
          return false;
        }
      },
      onUpdate: ({ editor }) => {
        onScriptUpdate?.({
          text: getPlainTextFromDoc(editor.state.doc),
          html: editor.getHTML()
        });
      },
      onSelectionUpdate: ({ editor }) => {
        const { from, to } = editor.state.selection;
        const text = getPlainTextFromDoc(editor.state.doc);
        onSelectionChange?.(getTextOffsetFromPos(editor.state.doc, from), getTextOffsetFromPos(editor.state.doc, to), text);
      }
    },
    [editorKey]
  );

  const [toolbarState, setToolbarState] = useState({
    fontFamily: DEFAULT_SCRIPT_FONT,
    fontSize: DEFAULT_FONT_SIZE,
    bold: false,
    italic: false,
    underline: false,
    align: "left"
  });

  useEffect(() => {
    if (!editor) return;
    const updateToolbarState = () => {
      const textStyle = editor.getAttributes("textStyle") || {};
      const fontFamily = textStyle.fontFamily || DEFAULT_SCRIPT_FONT;
      const fontSize = Number.parseInt(textStyle.fontSize || DEFAULT_FONT_SIZE, 10) || DEFAULT_FONT_SIZE;
      const align = editor.isActive({ textAlign: "center" })
        ? "center"
        : editor.isActive({ textAlign: "right" })
          ? "right"
          : "left";
      setToolbarState({
        fontFamily,
        fontSize,
        bold: editor.isActive("bold"),
        italic: editor.isActive("italic"),
        underline: editor.isActive("underline"),
        align
      });
    };
    updateToolbarState();
    editor.on("selectionUpdate", updateToolbarState);
    editor.on("transaction", updateToolbarState);
    return () => {
      editor.off("selectionUpdate", updateToolbarState);
      editor.off("transaction", updateToolbarState);
    };
  }, [editor]);

  useEffect(() => {
    if (!editor) return;
    editor.commands.setLinkHighlights(highlightRanges || []);
  }, [editor, highlightRanges]);

  useEffect(() => {
    if (!editor) return;
    const nextHtml = scriptHtml || "<p></p>";
    if (editor.getHTML() !== nextHtml) {
      editor.commands.setContent(nextHtml, false);
    }
  }, [editor, scriptHtml]);

  const clampFontSize = (value) => Math.min(48, Math.max(10, value));
  const applyFontSize = (value) => {
    if (!editor) return;
    const size = clampFontSize(value);
    editor.chain().focus().setFontSize(`${size}px`).run();
  };

  return (
    <div className="editor-shell">
      <div className="editor-toolbar">
        <div className="toolbar-left">
        </div>
        <div className="toolbar-right">
          <button className="primary" onClick={onShareProject}>
            Share
          </button>
          <button className="ghost" onClick={onOpenExport}>
            Export
          </button>
          <button
            className="ghost"
            onClick={onToggleTheme}
          >
            {theme === "dark" ? "Light Mode" : "Dark Mode"}
          </button>
          <span className="pill">{autosaveLabel}</span>
        </div>
      </div>

      <div className="editor-meta">
        <div>
          <strong>{project?.scriptFile || "script.txt"}</strong>
          <span> - Project Folder: {projectFolderLabel}</span>
        </div>
        <div className="meta-right">
          <span className="pill subtle">{statusLabel}</span>
          {lastSavedLabel && <span className="pill subtle">Last saved: {lastSavedLabel}</span>}
        </div>
      </div>

      <div className="editor-layout">
        <section className="script-panel">
          <div className="script-header">
            <h2>Script</h2>
            <div className="script-toolbar">
            <select
              className="script-font"
              value={toolbarState.fontFamily}
              onChange={(event) => {
                const value = event.target.value;
                if (!editor) return;
                editor.chain().focus().setFontFamily(value).run();
              }}
              disabled={!editor}
            >
              <option value="Georgia">Georgia</option>
              <option value="Times New Roman">Times New Roman</option>
              <option value="Garamond">Garamond</option>
              <option value="Arial">Arial</option>
              <option value="Helvetica">Helvetica</option>
              <option value="Courier New">Courier New</option>
            </select>
              <div className="script-size">
                <button
                  className="ghost"
                  onClick={() => applyFontSize(toolbarState.fontSize - 1)}
                  aria-label="Decrease font size"
                  disabled={!editor}
                >
                  -
                </button>
                <input
                  type="number"
                  min="10"
                  max="48"
                  value={toolbarState.fontSize}
                  onChange={(event) => {
                    const value = Number.parseInt(event.target.value, 10);
                    applyFontSize(Number.isNaN(value) ? DEFAULT_FONT_SIZE : value);
                  }}
                  disabled={!editor}
                />
                <button
                  className="ghost"
                  onClick={() => applyFontSize(toolbarState.fontSize + 1)}
                  aria-label="Increase font size"
                  disabled={!editor}
                >
                  +
                </button>
              </div>
              <button
                className={`ghost ${toolbarState.bold ? "active" : ""}`}
                onClick={() => editor?.chain().focus().toggleBold().run()}
                disabled={!editor}
              >
                B
              </button>
              <button
                className={`ghost ${toolbarState.italic ? "active" : ""}`}
                onClick={() => editor?.chain().focus().toggleItalic().run()}
                disabled={!editor}
              >
                I
              </button>
              <button
                className={`ghost ${toolbarState.underline ? "active" : ""}`}
                onClick={() => editor?.chain().focus().toggleUnderline().run()}
                disabled={!editor}
              >
                U
              </button>
              <select
                className="script-align"
                value={toolbarState.align}
                onChange={(event) => editor?.chain().focus().setTextAlign(event.target.value).run()}
                disabled={!editor}
              >
                <option value="left">Left</option>
                <option value="center">Center</option>
                <option value="right">Right</option>
              </select>
            </div>
          </div>

          <div className="script-editor">
            <EditorContent editor={editor} />
          </div>

          <div className="script-footer">
            <div className="status-line">
              <span className="status-text">Selection: {activeSelection?.startOffset ?? 0}-{activeSelection?.endOffset ?? 0}</span>
              <span className="status-text">Links: {allLinks.length}</span>
              
            </div>
          </div>
        </section>

        <aside className="reference-panel">
          {linkIntent ? (
            <LinkCreationPanel
              selection={activeSelection}
              selectionLinks={selectionLinks}
              projectDataRoot={projectDataRoot}
              onClose={onCancelLink}
              onCreate={onCreateLink}
              onDelete={onDeleteLink}
            />
          ) : (
            <>
              <div className="reference-tabs">
                <button
                  className={rightTab === "selection" ? "tab active" : "tab"}
                  onClick={() => onTabChange("selection")}
                >
                  Selection
                </button>
                <button
                  className={rightTab === "all" ? "tab active" : "tab"}
                  onClick={() => onTabChange("all")}
                >
                  All Links
                </button>
                <button
                  className={rightTab === "assets" ? "tab active" : "tab"}
                  onClick={() => onTabChange("assets")}
                >
                  Assets
                </button>
              </div>

              {rightTab === "selection" && (
                <SelectionPanel
                  links={selectionLinks}
                  projectDataRoot={projectDataRoot}
                  onUpdateLink={onUpdateLink}
                />
              )}
              {rightTab === "all" && <AllLinksPanel links={allLinks} />}
              {rightTab === "assets" && (
                <AssetsPanel assets={assets} projectDataRoot={projectDataRoot} />
              )}
            </>
          )}
        </aside>
      </div>
    </div>
  );
}

const inferPreviewKind = (link) => {
  const type = link.assetType || "";
  if (type === "images" || type === "sketches") return "image";
  if (type === "video") return "video";
  if (type === "audio") return "audio";
  if (link.location) {
    const lower = link.location.toLowerCase();
    if (/(png|jpg|jpeg|gif|webp|bmp)$/.test(lower)) return "image";
    if (/(mp4|mov|mkv|webm)$/.test(lower)) return "video";
    if (/(mp3|wav|aiff|m4a)$/.test(lower)) return "audio";
  }
  return "other";
};

function SelectionPanel({ links, projectDataRoot, onUpdateLink }) {
  return (
    <div className="panel-body">
      <div className="section-title">Linked to this selection</div>
      {links.length === 0 && <div className="empty-state">No links for this selection yet.</div>}
      {links.map((link) => (
        <div key={link.id} className="card">
          <div className="card-header">
            <span className="chip">{linkTypes[link.type] || "Link"}</span>
          </div>
          <div className="card-title">{link.title}</div>
          {link.note && <p className="card-note">{link.note}</p>}
          {link.url && <div className="card-meta">{link.url}</div>}
          {link.location && <div className="card-meta">{link.location}</div>}
          {link.location && (link.type === "file" || link.type === "sketch") && (
            <AssetPreview link={link} projectDataRoot={projectDataRoot} />
          )}
        </div>
      ))}
    </div>
  );
}

function AllLinksPanel({ links }) {
  return (
    <div className="panel-body">
      <div className="section-title">All Links</div>
      {links.length === 0 && <div className="empty-state">No links created yet.</div>}
      {links.map((link) => (
        <div key={link.id} className="list-row">
          <div>
            <div className="list-title">{link.title}</div>
            <div className="list-sub">{link.selectedText}</div>
          </div>
          <div className="list-meta">
          </div>
        </div>
      ))}
    </div>
  );
}

function AssetsPanel({ assets, projectDataRoot }) {
  return (
    <div className="panel-body">
      <div className="section-title">Asset Library</div>
      {assets.length === 0 && <div className="empty-state">No assets yet.</div>}
      <div className="asset-grid">
        {assets.map((asset) => (
          <div key={asset.id} className="asset-card">
            <AssetThumb asset={asset} projectDataRoot={projectDataRoot} />
            <div className="asset-name">{asset.name}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

function ExportModal({ onClose, onExport }) {
  const [type, setType] = useState("txt");
  const [folder, setFolder] = useState("");

  const handleSelectFolder = async () => {
    const selected = await window.scriptApp?.selectProjectFolder();
    if (selected) setFolder(selected);
  };

  return (
    <div className="modal-backdrop">
      <div className="modal">
        <header className="modal-header">
          <h2>Export Script</h2>
          <button className="ghost" onClick={onClose}>
            Close
          </button>
        </header>
        <div className="modal-body">
          <div className="export-options">
            <label className={`export-option ${type === "pdf" ? "active" : ""}`}>
              <span className="export-option-title">PDF</span>
              <input type="radio" name="export" checked={type === "pdf"} onChange={() => setType("pdf")} />
            </label>
            <label className={`export-option ${type === "docx" ? "active" : ""}`}>
              <span className="export-option-title">DOCX</span>
              <input type="radio" name="export" checked={type === "docx"} onChange={() => setType("docx")} />
            </label>
            <label className={`export-option ${type === "md" ? "active" : ""}`}>
              <span className="export-option-title">Markdown (MD)</span>
              <input type="radio" name="export" checked={type === "md"} onChange={() => setType("md")} />
            </label>
            <label className={`export-option ${type === "txt" ? "active" : ""}`}>
              <span className="export-option-title">Plain Text (TXT)</span>
              <input type="radio" name="export" checked={type === "txt"} onChange={() => setType("txt")} />
            </label>
            <label className={`export-option ${type === "link-report" ? "active" : ""}`}>
              <span className="export-option-title">Link Report Checklist</span>
              <input
                type="radio"
                name="export"
                checked={type === "link-report"}
                onChange={() => setType("link-report")}
              />
            </label>
            <label className={`export-option ${type === "bundle" ? "active" : ""}`}>
              <span className="export-option-title">Project Bundle (Share)</span>
              <input
                type="radio"
                name="export"
                checked={type === "bundle"}
                onChange={() => setType("bundle")}
              />
            </label>
          </div>
          {type !== "bundle" && (
            <div className="export-path">
              Export Folder:{" "}
              <button className="ghost" onClick={handleSelectFolder}>
                Select Folder
              </button>
              {folder && <span className="export-folder">{folder}</span>}
            </div>
          )}
        </div>
        <footer className="modal-footer">
          <button className="primary" onClick={() => onExport(type, folder)}>
            Export
          </button>
          <button className="ghost" onClick={onClose}>
            Cancel
          </button>
        </footer>
      </div>
    </div>
  );
}

function NewScriptModal({ name, folder, onNameChange, onPickFolder, onClose, onCreate }) {
  const inputRef = useRef(null);

  useEffect(() => {
    if (inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    }
  }, []);

  return (
    <div className="modal-backdrop">
      <div className="modal">
        <header className="modal-header">
          <h2>Create New Script</h2>
          <button className="ghost" onClick={onClose}>
            Close
          </button>
        </header>
        <div className="modal-body">
          <label className="full">
            Script name
            <input
              ref={inputRef}
              value={name}
              onChange={(event) => onNameChange(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  onCreate?.();
                }
              }}
              placeholder="e.g. Birds"
            />
          </label>
          <div className="export-path">
            Folder:{" "}
            <button className="ghost btn-compact" onClick={onPickFolder}>
              Choose Folder
            </button>
            {folder && <span className="export-folder">{folder}</span>}
          </div>
        </div>
        <footer className="modal-footer">
          <button className="primary" onClick={onCreate} disabled={!name.trim()}>
            Create
          </button>
          <button className="ghost" onClick={onClose}>
            Cancel
          </button>
        </footer>
      </div>
    </div>
  );
}

function ImportBundleModal({ folder, bundlePath, onPickFolder, onPickBundle, onClose, onImport }) {
  const bundleName = getBaseName(bundlePath);
  const ready = Boolean(folder && bundlePath);

  return (
    <div className="modal-backdrop">
      <div className="modal">
        <header className="modal-header">
          <h2>Import Project</h2>
          <button className="ghost" onClick={onClose}>
            Close
          </button>
        </header>
        <div className="modal-body">
          <div className="export-path">
            Save script to:{" "}
            <button className="ghost btn-compact" onClick={onPickFolder}>
              Choose Folder
            </button>
            {folder && <span className="export-folder">{folder}</span>}
          </div>
          <div className="export-path">
            Bundle file:{" "}
            <button className="ghost btn-compact" onClick={onPickBundle}>
              Choose Bundle
            </button>
            {bundleName && <span className="export-folder">{bundleName}</span>}
          </div>
        </div>
        <footer className="modal-footer">
          <button className="primary" onClick={onImport} disabled={!ready}>
            Import
          </button>
          <button className="ghost" onClick={onClose}>
            Cancel
          </button>
        </footer>
      </div>
    </div>
  );
}

function LinkCreationPanel({ selection, selectionLinks, projectDataRoot, onClose, onCreate, onDelete }) {
  const [tab, setTab] = useState("note");
  const [note, setNote] = useState("");
  const [url, setUrl] = useState("");
  const [pastedImage, setPastedImage] = useState(null);
  const [fileName, setFileName] = useState("");
  const [fileError, setFileError] = useState("");
  const canvasRef = useRef(null);
  const drawingRef = useRef(false);

  useEffect(() => {
    setTab("note");
    setNote("");
    setUrl("");
    setPastedImage(null);
    setFileName("");
    setFileError("");
  }, [selection]);

  useEffect(() => {
    const handler = (event) => {
      handlePaste(event);
    };
    window.addEventListener("paste", handler);
    return () => window.removeEventListener("paste", handler);
  }, []);

  const createAndClose = async (payload) => {
    if (!onCreate) return;
    const created = await onCreate({ ...payload, selection });
    if (created) {
      onClose?.();
    }
  };

  const handlePaste = async (event) => {
    if (!event.clipboardData?.items) return;
    const imageItem = Array.from(event.clipboardData.items).find((item) =>
      item.type.startsWith("image/")
    );
    if (!imageItem) return;
    const file = imageItem.getAsFile();
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      setPastedImage(reader.result);
      setFileName(file.name || "pasted-image.png");
      setTab("file");
      setFileError("");
    };
    reader.readAsDataURL(file);
  };

  const savePastedImage = async () => {
    if (!pastedImage || !projectDataRoot) return;
    setFileError("");
    let saveBlobFn = window.scriptApp?.saveBlob;

    if (!saveBlobFn) {
      setFileError("File system is not available. Restart the app.");
      return;
    }

    const asset = await saveBlobFn(projectDataRoot, {
      base64: pastedImage,
      folder: "images",
      filenameHint: fileName || `pasted-${Date.now()}.png`
    });

    if (asset && asset.path) {
      await createAndClose({ type: "file", asset, title: asset.name });
    } else {
      setFileError("Could not save pasted image. Try choosing a file instead.");
    }
  };

  const chooseFile = async () => {
    await createAndClose({ type: "file" });
  };

  const setupCanvas = (canvas) => {
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    ctx.lineWidth = 2;
    ctx.lineCap = "round";
    ctx.strokeStyle = "#2d2a26";
  };

  const startDraw = (event) => {
    if (!canvasRef.current) return;
    const rect = canvasRef.current.getBoundingClientRect();
    const ctx = canvasRef.current.getContext("2d");
    ctx.beginPath();
    ctx.moveTo(event.clientX - rect.left, event.clientY - rect.top);
    drawingRef.current = true;
  };

  const draw = (event) => {
    if (!drawingRef.current || !canvasRef.current) return;
    const rect = canvasRef.current.getBoundingClientRect();
    const ctx = canvasRef.current.getContext("2d");
    ctx.lineTo(event.clientX - rect.left, event.clientY - rect.top);
    ctx.stroke();
  };

  const endDraw = () => {
    drawingRef.current = false;
  };

  const clearSketch = () => {
    if (!canvasRef.current) return;
    const ctx = canvasRef.current.getContext("2d");
    ctx.clearRect(0, 0, canvasRef.current.width, canvasRef.current.height);
  };

  const saveSketch = async () => {
    if (!canvasRef.current || !projectDataRoot) return;
    const dataUrl = canvasRef.current.toDataURL("image/png");
    const asset = await window.scriptApp?.saveBlob(projectDataRoot, {
      base64: dataUrl,
      folder: "sketches",
      filenameHint: `sketch-${Date.now()}.png`
    });
    if (asset) {
      await createAndClose({ type: "sketch", asset, title: asset.name });
    }
  };

  if (!selection) {
    return (
      <div className="panel-body">
        <div className="empty-state">Select text in the script to start linking.</div>
      </div>
    );
  }
  const hasSelection = Boolean(selection?.selectedText);

  return (
    <div className="link-panel" onPaste={handlePaste}>
      <header className="link-panel-header">
        <div>
          <h3>Link Selection</h3>
          <div className="selection-preview">"{selection.selectedText}"</div>
        </div>
      </header>
      <div className="link-panel-body">
        <div className="modal-tabs">
          <button className={tab === "note" ? "tab active" : "tab"} onClick={() => setTab("note")}>Note</button>
          <button className={tab === "url" ? "tab active" : "tab"} onClick={() => setTab("url")}>URL</button>
          <button className={tab === "file" ? "tab active" : "tab"} onClick={() => setTab("file")}>File</button>
          <button className={tab === "sketch" ? "tab active" : "tab"} onClick={() => setTab("sketch")}>Sketch</button>
        </div>

        {tab === "note" && (
          <label className="full">
            <textarea value={note} onChange={(event) => setNote(event.target.value)} placeholder="Add your note" />
          </label>
        )}

        {tab === "url" && (
          <label className="full">
            <input value={url} onChange={(event) => setUrl(event.target.value)} placeholder="https://" />
          </label>
        )}

        {tab === "file" && (
          <div className="file-helper paste-zone" onPaste={handlePaste} tabIndex={0}>
            <p>Paste an image here (Cmd+V) or choose a file to attach.</p>
            {pastedImage && <img className="asset-preview" src={pastedImage} alt="Pasted preview" />}
            {fileError && <div className="file-error">{fileError}</div>}
            <div className="file-actions">
              <button className="ghost" onClick={chooseFile}>Choose File</button>
            </div>
          </div>
        )}

        {tab === "sketch" && (
          <div className="sketch-area">
            <canvas
              ref={(node) => {
                canvasRef.current = node;
                if (node) setupCanvas(node);
              }}
              className="sketch-canvas"
              width={520}
              height={220}
              onPointerDown={startDraw}
              onPointerMove={draw}
              onPointerUp={endDraw}
              onPointerLeave={endDraw}
            />
            <div className="sketch-actions">
              <button className="ghost" onClick={clearSketch}>Clear</button>
            </div>
          </div>
        )}

        <div className="link-panel-list">
          {selectionLinks?.length ? (
            selectionLinks.map((link) => (
              <div key={link.id} className="link-panel-item">
                <div className="link-panel-item-content">
                  <div className="link-panel-item-title">{link.title || linkTypes[link.type]}</div>
                  <div className="link-panel-item-meta">
                    {link.type === "url" && link.url}
                    {link.type === "note" && (link.note || "Note")}
                    {link.type === "file" && (link.location || link.assetType)}
                    {link.type === "sketch" && (link.location || "Sketch")}
                  </div>
                  {link.location && (link.type === "file" || link.type === "sketch") && (
                    <AssetPreview link={link} projectDataRoot={projectDataRoot} />
                  )}
                </div>
                <button className="ghost" onClick={() => onDelete(link.id)}>
                  Remove
                </button>
              </div>
            ))
          ) : (
            <div className="link-panel-empty">Nothing linked yet. Add as many items as you want.</div>
          )}
        </div>
      </div>
      <footer className="link-panel-footer">
        {tab === "note" && (
          <button className="primary" onClick={() => createAndClose({ type: "note", note })}>
            Add Note
          </button>
        )}
        {tab === "url" && (
          <button className="primary" onClick={() => createAndClose({ type: "url", url })}>
            Add Link
          </button>
        )}
        {tab === "file" && !pastedImage && (
          <button className="primary" onClick={chooseFile}>
            Add File
          </button>
        )}
        {tab === "file" && pastedImage && (
          <button className="primary" onClick={savePastedImage}>
            Add File
          </button>
        )}
        {tab === "sketch" && (
          <button className="primary" onClick={saveSketch}>
            Add Sketch
          </button>
        )}
        {hasSelection && (
          <button className="ghost" onClick={onClose}>
            Cancel
          </button>
        )}
      </footer>
    </div>
  );
}

function AssetPreview({ link, projectDataRoot }) {
  if (link.missing) {
    return <div className="preview-fallback">Missing asset</div>;
  }
  const previewUrl = window.scriptApp?.assetUrl?.(projectDataRoot, link.location);
  const kind = inferPreviewKind(link);

  if (!previewUrl) {
    return <div className="preview-fallback">Preview unavailable</div>;
  }

  if (kind === "image") {
    return <img className="asset-preview" src={previewUrl} alt={link.title} />;
  }

  if (kind === "video") {
    return <video className="asset-preview" src={previewUrl} controls />;
  }

  if (kind === "audio") {
    return <audio className="asset-preview" src={previewUrl} controls />;
  }

  return <div className="preview-fallback">File attached</div>;
}

function AssetThumb({ asset, projectDataRoot }) {
  const previewUrl = window.scriptApp?.assetUrl?.(projectDataRoot, asset.path);
  if (!previewUrl) {
    return <div className="asset-icon">{asset.type?.toUpperCase() || "FILE"}</div>;
  }

  if (asset.type === "images" || asset.type === "sketches") {
    return <img className="asset-thumb" src={previewUrl} alt={asset.name} />;
  }

  if (asset.type === "video") {
    return (
      <video className="asset-thumb" src={previewUrl} muted controls={false} />
    );
  }

  if (asset.type === "audio") {
    return <div className="asset-icon">AUDIO</div>;
  }

  return <div className="asset-icon">{asset.type?.toUpperCase() || "FILE"}</div>;
}

function RepairModal({ selection, onClose, onApply }) {
  return (
    <div className="modal-backdrop">
      <div className="modal">
        <header className="modal-header">
          <h2>Repair Link Anchor</h2>
          <button className="ghost" onClick={onClose}>
            Close
          </button>
        </header>
        <div className="modal-body">
          <p>
            Highlight the correct text in the script, then click "Apply Repair".
          </p>
          <div className="selection-preview">
            {selection?.selectedText ? `Current selection: \"${selection.selectedText}\"` : "No selection yet."}
          </div>
        </div>
        <footer className="modal-footer">
          <button className="primary" onClick={onApply} disabled={!selection?.selectedText}>
            Apply Repair
          </button>
          <button className="ghost" onClick={onClose}>
            Cancel
          </button>
        </footer>
      </div>
    </div>
  );
}
