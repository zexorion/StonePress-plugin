const fs = require("fs");
const fsp = require("fs/promises");
const path = require("path");

if (typeof globalThis.window === "undefined") {
  globalThis.window = globalThis;
}

function normalizePath(p) {
  return String(p || "")
    .replace(/\\/g, "/")
    .replace(/\/+/g, "/")
    .replace(/^\/+/, "")
    .replace(/\/+$/, "");
}

class TAbstractFile {
  constructor(vault, filePath) {
    this.vault = vault;
    this.path = normalizePath(filePath);
    const parts = this.path.split("/");
    this.name = parts[parts.length - 1] || "";
    this.parent = null;
  }
}

class TFolder extends TAbstractFile {
  constructor(vault, folderPath) {
    super(vault, folderPath);
    this.children = [];
  }
  isRoot() {
    return this.path === "" || this.path === "/";
  }
}

class TFile extends TAbstractFile {
  constructor(vault, filePath, stat) {
    super(vault, filePath);
    this._updateNames(this.path);
    this.stat = stat || { ctime: Date.now(), mtime: Date.now(), size: 0 };
  }

  _updateNames(newPath) {
    this.path = normalizePath(newPath);
    const parts = this.path.split("/");
    this.name = parts[parts.length - 1] || "";
    const dotIdx = this.name.lastIndexOf(".");
    if (dotIdx > 0) {
      this.basename = this.name.slice(0, dotIdx);
      this.extension = this.name.slice(dotIdx + 1);
    } else {
      this.basename = this.name;
      this.extension = "";
    }
    const parentPath = parts.length > 1 ? parts.slice(0, -1).join("/") : "";
    this.parent = new TFolder(this.vault, parentPath);
  }
}

class FileSystemAdapter {
  constructor(basePath) {
    this.basePath = basePath;
  }

  getFullPath(normalizedPath) {
    const clean = normalizePath(normalizedPath);
    return path.join(this.basePath, clean);
  }

  async exists(normalizedPath) {
    try {
      await fsp.access(this.getFullPath(normalizedPath));
      return true;
    } catch {
      return false;
    }
  }

  async stat(normalizedPath) {
    try {
      const st = await fsp.stat(this.getFullPath(normalizedPath));
      return {
        type: st.isDirectory() ? "folder" : "file",
        ctime: Math.round(st.ctimeMs),
        mtime: Math.round(st.mtimeMs),
        size: st.size,
      };
    } catch {
      return null;
    }
  }

  async read(normalizedPath) {
    return await fsp.readFile(this.getFullPath(normalizedPath), "utf8");
  }

  async write(normalizedPath, data) {
    const full = this.getFullPath(normalizedPath);
    await fsp.mkdir(path.dirname(full), { recursive: true });
    await fsp.writeFile(full, data, "utf8");
  }

  async readBinary(normalizedPath) {
    const buf = await fsp.readFile(this.getFullPath(normalizedPath));
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  }

  async writeBinary(normalizedPath, data) {
    const full = this.getFullPath(normalizedPath);
    await fsp.mkdir(path.dirname(full), { recursive: true });
    await fsp.writeFile(full, Buffer.from(data));
  }

  async mkdir(normalizedPath) {
    await fsp.mkdir(this.getFullPath(normalizedPath), { recursive: true });
  }

  async list(normalizedPath) {
    const clean = normalizePath(normalizedPath);
    const full = this.getFullPath(clean);
    const entries = await fsp.readdir(full, { withFileTypes: true });
    const files = [];
    const folders = [];
    for (const entry of entries) {
      const rel = clean ? `${clean}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        folders.push(normalizePath(rel));
      } else if (entry.isFile()) {
        files.push(normalizePath(rel));
      }
    }
    return { files, folders };
  }
}

class FakeElement {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.classes = new Set();
    this.attrs = {};
    this.listeners = {};
    this.textContent = "";
    this.checked = false;
    this.disabled = false;
    this.focused = false;
    this.max = 1;
    this.value = 0;
  }

  empty() {
    this.children = [];
    this.textContent = "";
  }

  addClass(...cls) {
    for (const c of cls) {
      for (const part of String(c).split(/\s+/)) {
        if (part) this.classes.add(part);
      }
    }
  }

  removeClass(...cls) {
    for (const c of cls) {
      for (const part of String(c).split(/\s+/)) {
        this.classes.delete(part);
      }
    }
  }

  toggleClass(cls, force) {
    if (force) this.addClass(cls);
    else this.removeClass(cls);
  }

  hasClass(cls) {
    return this.classes.has(cls);
  }

  setText(text) {
    this.textContent = String(text);
  }

  setAttr(name, val) {
    this.attrs[name] = String(val);
  }

  createEl(tag, opts = {}) {
    const el = new FakeElement(tag);
    if (opts.cls) el.addClass(opts.cls);
    if (opts.text !== undefined) el.setText(opts.text);
    if (opts.type) el.setAttr("type", opts.type);
    this.children.push(el);
    return el;
  }

  createDiv(opts = {}) {
    return this.createEl("div", opts);
  }

  createSpan(opts = {}) {
    return this.createEl("span", opts);
  }

  addEventListener(event, fn) {
    if (!this.listeners[event]) this.listeners[event] = [];
    this.listeners[event].push(fn);
  }

  click() {
    if (this.disabled) return;
    for (const fn of this.listeners.click || []) fn({ target: this });
  }

  setChecked(val) {
    this.checked = Boolean(val);
    for (const fn of this.listeners.change || []) fn({ target: this });
  }

  focus() {
    this.focused = true;
    if (globalThis.activeDocument) {
      globalThis.activeDocument.activeElement = this;
    }
  }

  findAll(predicate) {
    const out = [];
    const walk = (node) => {
      if (predicate(node)) out.push(node);
      for (const child of node.children) walk(child);
    };
    walk(this);
    return out;
  }

  findOne(predicate) {
    return this.findAll(predicate)[0] || null;
  }
}

class Scope {
  constructor() {
    this.handlers = [];
  }
  register(modifiers, key, func) {
    const entry = { modifiers, key, func };
    this.handlers.push(entry);
    return entry;
  }
  _trigger(key, evt = {}) {
    let defaultPrevented = false;
    const event = {
      key,
      preventDefault() {
        defaultPrevented = true;
      },
      ...evt,
    };
    let lastResult = undefined;
    for (const h of this.handlers) {
      if (h.key === key) {
        lastResult = h.func(event);
      }
    }
    return { result: lastResult, defaultPrevented };
  }
}

class Modal {
  constructor(app) {
    this.app = app;
    this.modalEl = new FakeElement("div");
    this.titleEl = new FakeElement("div");
    this.contentEl = new FakeElement("div");
    this.scope = new Scope();
    this.isOpen = false;
  }
  open() {
    this.isOpen = true;
    if (Modal._onOpenHook) Modal._onOpenHook(this);
    this.onOpen();
  }
  close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.onClose();
  }
  onOpen() {}
  onClose() {}
}
Modal._onOpenHook = null;

class FuzzySuggestModal extends Modal {
  constructor(app) {
    super(app);
    this.placeholder = "";
  }
  setPlaceholder(text) {
    this.placeholder = text;
  }
  getItems() {
    return [];
  }
  getItemText(item) {
    return String(item);
  }
  onChooseItem() {}
}

class Notice {
  constructor(message, timeout) {
    this.message = message;
    this.timeout = timeout;
    Notice.history.push(message);
  }
}
Notice.history = [];

class Plugin {
  constructor(app, manifest) {
    this.app = app;
    this.manifest = manifest || { id: "stonepress" };
    this._data = null;
    this._statusBarItems = [];
  }
  addSettingTab() {}
  addCommand() {}
  registerEvent() {}
  addStatusBarItem() {
    const el = new FakeElement("div");
    el.addClass("status-bar-item");
    this._statusBarItems.push(el);
    return el;
  }
  registerDomEvent(el, event, callback) {
    el.addEventListener(event, callback);
  }
  async loadData() {
    return this._data;
  }
  async saveData(data) {
    this._data = data;
  }
}

class PluginSettingTab {
  constructor(app, plugin) {
    this.app = app;
    this.plugin = plugin;
    this.containerEl = new FakeElement("div");
  }
}

class Setting {
  constructor(containerEl) {
    this.settingEl = containerEl.createDiv({ cls: "setting-item" });
  }
  setName() { return this; }
  setDesc() { return this; }
  setHeading() { return this; }
  addDropdown(cb) { cb({ addOption() { return this; }, setValue() { return this; }, onChange() { return this; } }); return this; }
  addSlider(cb) { cb({ setLimits() { return this; }, setValue() { return this; }, setDynamicTooltip() { return this; }, onChange() { return this; } }); return this; }
  addText(cb) { cb({ setPlaceholder() { return this; }, setValue() { return this; }, onChange() { return this; } }); return this; }
  addTextArea(cb) { cb({ setPlaceholder() { return this; }, setValue() { return this; }, onChange() { return this; } }); return this; }
  addToggle(cb) { cb({ setValue() { return this; }, onChange() { return this; } }); return this; }
  addButton(cb) { cb({ buttonEl: new FakeElement("button"), setButtonText() { return this; }, setDisabled() { return this; }, onClick() { return this; } }); return this; }
}

function createMockApp(vaultRoot) {
  const adapter = new FileSystemAdapter(vaultRoot);
  const filesByPath = new Map();

  function refreshFilesFromDisk() {
    filesByPath.clear();
    const walk = (dir, relBase) => {
      if (!fs.existsSync(dir)) return;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name === ".obsidian" || entry.name === ".trash") continue;
          walk(full, rel);
        } else if (entry.isFile()) {
          const st = fs.statSync(full);
          const tf = new TFile(vault, rel, {
            ctime: Math.round(st.ctimeMs),
            mtime: Math.round(st.mtimeMs),
            size: st.size,
          });
          filesByPath.set(tf.path, tf);
        }
      }
    };
    walk(vaultRoot, "");
  }

  const vaultListeners = new Map();

  const vault = {
    configDir: ".obsidian",
    adapter,
    on(event, cb) {
      if (!vaultListeners.has(event)) vaultListeners.set(event, new Set());
      vaultListeners.get(event).add(cb);
      return { event, cb };
    },
    _trigger(event, ...args) {
      for (const cb of vaultListeners.get(event) || []) {
        cb(...args);
      }
    },
    getFiles() {
      return Array.from(filesByPath.values());
    },
    getAbstractFileByPath(p) {
      return filesByPath.get(normalizePath(p)) || null;
    },
    getRoot() {
      return new TFolder(vault, "");
    },
    async readBinary(file) {
      return await adapter.readBinary(file.path);
    },
    async modifyBinary(file, data) {
      await adapter.writeBinary(file.path, data);
      const st = await adapter.stat(file.path);
      if (st) {
        file.stat.size = st.size;
        file.stat.mtime = st.mtime;
      }
    },
    async cachedRead(file) {
      return await adapter.read(file.path);
    },
    _syncFileStat(file) {
      const full = adapter.getFullPath(file.path);
      if (fs.existsSync(full)) {
        const st = fs.statSync(full);
        file.stat.size = st.size;
        file.stat.mtime = Math.round(st.mtimeMs);
      }
    },
    _refreshFilesFromDisk: refreshFilesFromDisk,
    _registerFile(file) {
      filesByPath.set(file.path, file);
    },
  };

  const fileManager = {
    async renameFile(file, newPath) {
      const oldPath = file.path;
      const oldFull = adapter.getFullPath(oldPath);
      const normNew = normalizePath(newPath);
      const newFull = adapter.getFullPath(normNew);
      await fsp.mkdir(path.dirname(newFull), { recursive: true });
      await fsp.rename(oldFull, newFull);
      filesByPath.delete(oldPath);
      file._updateNames(normNew);
      const st = await adapter.stat(normNew);
      if (st) {
        file.stat.size = st.size;
        file.stat.mtime = st.mtime;
      }
      filesByPath.set(file.path, file);
    },
  };

  let layoutReady = true;
  const layoutReadyCallbacks = [];
  const markdownLeaves = [];

  function createMockEditor(initialContent) {
    let buffer = String(initialContent ?? "");
    const replaceRangeCalls = [];

    function offsetToPos(offset) {
      const clamped = Math.max(0, Math.min(offset, buffer.length));
      const before = buffer.slice(0, clamped);
      const lines = before.split("\n");
      return {
        line: lines.length - 1,
        ch: lines[lines.length - 1].length,
      };
    }

    function posToOffset(pos) {
      const lines = buffer.split("\n");
      let off = 0;
      const targetLine = Math.max(0, Math.min(pos.line, lines.length - 1));
      for (let i = 0; i < targetLine; i++) {
        off += lines[i].length + 1;
      }
      return off + Math.max(0, Math.min(pos.ch, lines[targetLine].length));
    }

    return {
      getValue() {
        return buffer;
      },
      setValue(val) {
        buffer = String(val);
      },
      offsetToPos,
      posToOffset,
      replaceRange(replacement, from, to) {
        const start = posToOffset(from);
        const end = to ? posToOffset(to) : start;
        replaceRangeCalls.push({ replacement, from, to, start, end });
        buffer = buffer.slice(0, start) + replacement + buffer.slice(end);
      },
      _replaceRangeCalls: replaceRangeCalls,
    };
  }

  const workspace = {
    getActiveFile() { return null; },
    on() { return {}; },
    getLeavesOfType(type) {
      return type === "markdown" ? [...markdownLeaves] : [];
    },
    _openMarkdownLeaf(file, initialEditorContent) {
      const editor = createMockEditor(initialEditorContent);
      const view = {
        file,
        editor,
        saveCount: 0,
        async save() {
          view.saveCount++;
          await adapter.write(file.path, editor.getValue());
          const st = await adapter.stat(file.path);
          if (st) {
            file.stat.size = st.size;
            file.stat.mtime = st.mtime;
          }
        },
      };
      const leaf = { view };
      markdownLeaves.push(leaf);
      return leaf;
    },
    _clearMarkdownLeaves() {
      markdownLeaves.length = 0;
    },
    onLayoutReady(cb) {
      if (layoutReady) {
        cb();
      } else {
        layoutReadyCallbacks.push(cb);
      }
    },
    _setLayoutReady(ready) {
      layoutReady = ready;
      if (ready) {
        while (layoutReadyCallbacks.length > 0) {
          layoutReadyCallbacks.shift()();
        }
      }
    },
  };

  const metadataCache = {
    resolvedLinks: {},
    getFirstLinkpathDest() { return null; },
  };

  return { vault, fileManager, workspace, metadataCache };
}

module.exports = {
  normalizePath,
  TAbstractFile,
  TFolder,
  TFile,
  FileSystemAdapter,
  Modal,
  FuzzySuggestModal,
  Notice,
  Plugin,
  PluginSettingTab,
  Setting,
  FakeElement,
  createMockApp,
};
