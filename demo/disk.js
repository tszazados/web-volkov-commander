// @ts-check
/**
 * A bemutató lemeze: egy fájlrendszer az oldal memóriájában, a Node.js fs moduljának alakjában, mert a Go ezt használja.
 * Az oldal bezárásával elvész; a látogató gépéhez nem fér hozzá.
 */
(() => {
  const LIMIT = 64 * 1024 * 1024; // ugyanennyi a helper/system_js.go-ban
  const O = { O_WRONLY: 1, O_RDWR: 2, O_CREAT: 0o100, O_EXCL: 0o200, O_TRUNC: 0o1000, O_APPEND: 0o2000, O_DIRECTORY: 0o200000 };
  const KINDS = { dir: 0o040000, file: 0o100000, link: 0o120000 };
  /** @typedef {{ kind: "dir" | "file" | "link", id: number, mode: number, time: number, data: Uint8Array, size: number, items: Map<string, Entry>, target: string }} Entry */

  let used = 0;
  let nextId = 1;
  let nextHandle = 3;
  /** @type {Map<number, { entry: Entry, position: number, flags: number }>} */
  const handles = new Map();
  const EMPTY = new Uint8Array(0);

  /** @param {string} code @returns {never} */
  const fail = (code) => {
    throw Object.assign(new Error(code), { code });
  };
  /** @param {Entry["kind"]} kind @param {number} mode @returns {Entry} */
  const create = (kind, mode) => ({ kind, id: nextId++, mode: mode & 0o7777, time: Date.now(), data: EMPTY, size: 0, items: new Map(), target: "" });
  const root = create("dir", 0o755);

  /** @param {string} path @returns {string[]} */
  const parts = (path) => path.split("/").filter((part) => part !== "" && part !== ".");

  /** A tétel szülője és neve; a közbülső linkeket követi. @param {string} path @param {number} [depth] @returns {{ parent: Entry, name: string, trail: string[] }} */
  function locate(path, depth = 0) {
    if (depth > 20) fail("ELOOP");
    const names = parts(path);
    const stack = [root];
    const trail = /** @type {string[]} */ ([]);
    for (let i = 0; i < names.length - 1; i++) {
      if (names[i] === "..") {
        if (stack.length > 1) stack.pop(), trail.pop();
        continue;
      }
      const next = stack[stack.length - 1].items.get(names[i]) ?? fail("ENOENT");
      if (next.kind === "link") return locate(`${absolute(next.target, trail)}/${names.slice(i + 1).join("/")}`, depth + 1);
      if (next.kind !== "dir") fail("ENOTDIR");
      stack.push(next);
      trail.push(names[i]);
    }
    return { parent: stack[stack.length - 1], name: names.at(-1) ?? "", trail };
  }

  /** @param {string} target @param {string[]} trail */
  const absolute = (target, trail) => (target.startsWith("/") ? target : `/${trail.join("/")}/${target}`);

  /** @param {string} path @param {boolean} follow @param {number} [depth] @returns {Entry} */
  function find(path, follow, depth = 0) {
    if (depth > 20) fail("ELOOP");
    const { parent, name, trail } = locate(path);
    if (name === "") return root;
    if (name === "..") return find(`/${trail.slice(0, -1).join("/")}`, true);
    const entry = parent.items.get(name) ?? fail("ENOENT");
    return follow && entry.kind === "link" ? find(absolute(entry.target, trail), true, depth + 1) : entry;
  }

  /** @param {Entry} entry @param {number} size */
  function resize(entry, size) {
    if (size > entry.data.length) {
      const room = Math.max(size, Math.min(entry.data.length * 2, entry.data.length + 4 * 1024 * 1024), 256);
      if (used - entry.size + size > LIMIT) fail("ENOSPC");
      const data = new Uint8Array(room);
      data.set(entry.data.subarray(0, entry.size));
      entry.data = data;
    } else if (size < entry.size) {
      entry.data.fill(0, size, entry.size);
    }
    used += size - entry.size;
    entry.size = size;
    entry.time = Date.now();
  }

  /** @param {Entry} entry */
  const stat = (entry) => ({
    dev: 1, ino: entry.id, mode: KINDS[entry.kind] | entry.mode, nlink: 1, uid: 1000, gid: 1000, rdev: 0,
    size: entry.kind === "link" ? entry.target.length : entry.size, blksize: 4096, blocks: Math.ceil(entry.size / 512),
    atimeMs: entry.time, mtimeMs: entry.time, ctimeMs: entry.time, isDirectory: () => entry.kind === "dir",
  });

  /** @param {string} path @param {Entry} entry */
  function add(path, entry) {
    const { parent, name } = locate(path);
    if (name === "" || name === ".." || parent.items.has(name)) fail("EEXIST");
    parent.items.set(name, entry);
    parent.time = Date.now();
  }

  /** @param {string} path @param {(entry: Entry) => void} check */
  function remove(path, check) {
    const { parent, name } = locate(path);
    const entry = parent.items.get(name) ?? fail("ENOENT");
    check(entry);
    parent.items.delete(name);
    parent.time = Date.now();
    used -= entry.size;
  }

  /** @param {number} handle */
  const opened = (handle) => handles.get(handle) ?? fail("EBADF");
  const decoder = new TextDecoder();

  /** @type {Record<string, (...args: any[]) => unknown>} */
  const operations = {
    open(path, flags, mode) {
      let entry;
      try {
        entry = find(path, true);
        if (flags & O.O_CREAT && flags & O.O_EXCL) fail("EEXIST");
      } catch (error) {
        if (/** @type {any} */ (error).code !== "ENOENT" || !(flags & O.O_CREAT)) throw error;
        entry = create("file", mode & ~0o022);
        add(path, entry);
      }
      if (entry.kind === "dir" && flags & (O.O_WRONLY | O.O_RDWR)) fail("EISDIR");
      if (entry.kind !== "dir" && flags & O.O_DIRECTORY) fail("ENOTDIR");
      if (flags & O.O_TRUNC) resize(entry, 0);
      handles.set(nextHandle, { entry, position: 0, flags });
      return nextHandle++;
    },
    close(handle) {
      if (!handles.delete(handle)) fail("EBADF");
    },
    read(handle, buffer, offset, length, position) {
      const file = opened(handle);
      if (file.entry.kind === "dir") fail("EISDIR");
      const from = position ?? file.position;
      const count = Math.max(0, Math.min(length, file.entry.size - from));
      buffer.set(file.entry.data.subarray(from, from + count), offset);
      if (position === null || position === undefined) file.position += count;
      return count;
    },
    write(handle, buffer, offset, length, position) {
      if (handle === 1 || handle === 2) {
        console.log(decoder.decode(buffer.slice(offset, offset + length)).trimEnd());
        return length;
      }
      const file = opened(handle);
      if (!(file.flags & (O.O_WRONLY | O.O_RDWR))) fail("EBADF");
      const from = file.flags & O.O_APPEND ? file.entry.size : position ?? file.position;
      if (from + length > file.entry.size) resize(file.entry, from + length);
      file.entry.data.set(buffer.subarray(offset, offset + length), from);
      file.entry.time = Date.now();
      if (position === null || position === undefined) file.position = from + length;
      return length;
    },
    stat: (path) => stat(find(path, true)),
    lstat: (path) => stat(find(path, false)),
    fstat: (handle) => stat(opened(handle).entry),
    readdir(path) {
      const entry = find(path, true);
      if (entry.kind !== "dir") fail("ENOTDIR");
      return [...entry.items.keys()];
    },
    mkdir: (path, mode) => add(path, create("dir", mode & ~0o022)),
    rmdir: (path) => remove(path, (entry) => {
      if (entry.kind !== "dir") fail("ENOTDIR");
      if (entry.items.size) fail("ENOTEMPTY");
    }),
    unlink: (path) => remove(path, (entry) => {
      if (entry.kind === "dir") fail("EISDIR");
    }),
    rename(from, to) {
      const source = locate(from);
      const entry = source.parent.items.get(source.name) ?? fail("ENOENT");
      const target = locate(to);
      if (target.name === "" || target.name === "..") fail("EEXIST");
      if (entry.kind === "dir" && contains(entry, target.parent)) fail("EINVAL"); // mappát önmagába nem
      const old = target.parent.items.get(target.name);
      if (old === entry) return;
      if (old) {
        if (old.kind === "dir" && entry.kind !== "dir") fail("EISDIR");
        if (old.kind !== "dir" && entry.kind === "dir") fail("ENOTDIR");
        if (old.items.size) fail("ENOTEMPTY");
        used -= old.size;
      }
      source.parent.items.delete(source.name);
      target.parent.items.set(target.name, entry);
      source.parent.time = target.parent.time = Date.now();
    },
    chmod(path, mode) {
      find(path, true).mode = mode & 0o7777;
    },
    fchmod(handle, mode) {
      opened(handle).entry.mode = mode & 0o7777;
    },
    chown() {}, fchown() {}, lchown() {}, fsync() {},
    utimes(path, _accessed, modified) {
      find(path, true).time = modified * 1000;
    },
    truncate: (path, size) => resize(find(path, true), size),
    ftruncate: (handle, size) => resize(opened(handle).entry, size),
    readlink(path) {
      const entry = find(path, false);
      return entry.kind === "link" ? entry.target : fail("EINVAL");
    },
    symlink(target, path) {
      const entry = create("link", 0o777);
      entry.target = target;
      add(path, entry);
    },
    link: () => fail("EPERM"),
  };

  /** @param {Entry} folder @param {Entry} wanted @returns {boolean} */
  const contains = (folder, wanted) => folder === wanted || [...folder.items.values()].some((entry) => entry.kind === "dir" && contains(entry, wanted));

  /** @type {Record<string, unknown>} */
  const fs = { constants: O };
  for (const [name, work] of Object.entries(operations)) {
    fs[name] = (/** @type {any[]} */ ...args) => {
      const done = args.pop();
      let result;
      try {
        result = work(...args);
      } catch (error) {
        done(error);
        return;
      }
      done(null, result);
    };
  }

  /** A kész lemezkép (tar) kibontása. @param {Uint8Array} tar */
  function unpack(tar) {
    const text = (/** @type {number} */ from, /** @type {number} */ length) => decoder.decode(tar.subarray(from, from + length)).replace(/\0[^]*$/, "");
    const number = (/** @type {number} */ from, /** @type {number} */ length) => parseInt(text(from, length).trim() || "0", 8);
    let longName = "";
    const times = /** @type {[Entry, number][]} */ ([]);
    for (let at = 0; at + 512 <= tar.length && tar[at];) {
      const size = number(at + 124, 12);
      const type = String.fromCharCode(tar[at + 156]);
      const prefix = text(at + 345, 155);
      const name = longName || (prefix ? `${prefix}/` : "") + text(at, 100);
      longName = "";
      const data = tar.slice(at + 512, at + 512 + size);
      const kind = type === "5" ? "dir" : type === "2" ? "link" : type === "0" || type === "\0" ? "file" : null;
      if (type === "L") longName = decoder.decode(data).replace(/\0+$/, "");
      if (kind && parts(name).length) {
        const entry = create(kind, number(at + 100, 8));
        entry.time = number(at + 136, 12) * 1000;
        entry.data = data;
        entry.size = kind === "file" ? size : 0;
        entry.target = text(at + 157, 100);
        used += entry.size;
        add(`/${name}`, entry);
        times.push([entry, entry.time]); // a mappa ideje ne a kibontásáé legyen
      }
      at += 512 + Math.ceil(size / 512) * 512;
    }
    for (const [entry, time] of times) entry.time = time;
  }

  Object.assign(globalThis, {
    fs,
    demoDisk: { unpack },
    path: { resolve: (/** @type {string[]} */ ...names) => (names.at(-1)?.startsWith("/") ? names.at(-1) : `/${names.join("/")}`) },
    process: { getuid: () => 1000, getgid: () => 1000, geteuid: () => 1000, getegid: () => 1000, getgroups: () => [], pid: 1, ppid: 0, umask: () => 0o022, cwd: () => "/", chdir() {} },
  });
})();
