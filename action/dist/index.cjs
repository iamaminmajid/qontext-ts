"use strict";

// action/main.ts
var import_promises2 = require("node:fs/promises");
var import_node_path2 = require("node:path");

// src/errors.ts
var QontextError = class extends Error {
  name = "QontextError";
};
var QontextApiError = class extends QontextError {
  name = "QontextApiError";
  status;
  code;
  detail;
  /** Quote this when contacting Qontext support. */
  requestId;
  errors;
  /** True when a write may have been applied anyway. Read the live state before trying again. */
  outcomeUnknown;
  /** The key sent with a create. Pass it back to retry the same action without duplicating it. */
  idempotencyKey;
  /** How long the API asked to wait, if it said. */
  retryAfterMs;
  constructor(status, body, request = { outcomeUnknown: false }) {
    const p = typeof body === "object" && body !== null ? body : {};
    const code = typeof p.code === "string" ? p.code : "unknown";
    const detail = typeof p.detail === "string" ? p.detail : `Request failed with status ${status}`;
    super(`${status} ${code}: ${detail}`);
    this.status = status;
    this.code = code;
    this.detail = detail;
    this.requestId = typeof p.requestId === "string" ? p.requestId : void 0;
    this.errors = Array.isArray(p.errors) ? p.errors : [];
    this.outcomeUnknown = request.outcomeUnknown;
    this.idempotencyKey = request.idempotencyKey;
    this.retryAfterMs = request.retryAfterMs;
  }
};
var QontextConnectionError = class extends QontextError {
  name = "QontextConnectionError";
  /** True for writes. The server may have applied it, so read the live state before trying again. */
  outcomeUnknown;
  /** The key sent with a create. Pass it back to retry the same action without duplicating it. */
  idempotencyKey;
  constructor(message, request, cause) {
    super(message, { cause });
    this.outcomeUnknown = request.outcomeUnknown;
    this.idempotencyKey = request.idempotencyKey;
  }
};

// src/retry.ts
var MAX_WAIT_MS = 6e4;
function retryDelay(safety, attempt, error) {
  if (safety === "write") return void 0;
  if (!error) return backoff(attempt);
  if (!isTransient(error, safety)) return void 0;
  const wait = error.retryAfterMs ?? backoff(attempt);
  return wait > MAX_WAIT_MS ? void 0 : wait;
}
function isTransient({ status, code }, safety) {
  if (status === 429 || status === 503) return true;
  if (safety === "read") return status >= 500;
  return code === "idempotency_conflict";
}
function backoff(attempt) {
  const ceiling = Math.min(500 * 2 ** attempt, 8e3);
  return ceiling / 2 + Math.random() * (ceiling / 2);
}
function parseRetryAfter(header) {
  if (!header) return void 0;
  const seconds = Number(header);
  const ms = Number.isFinite(seconds) ? seconds * 1e3 : Date.parse(header) - Date.now();
  return Number.isNaN(ms) ? void 0 : Math.max(ms, 0);
}

// src/http.ts
var Http = class {
  #apiKey;
  #baseUrl;
  #maxRetries;
  #timeoutMs;
  #fetch;
  constructor(options) {
    const apiKey = (options.apiKey ?? globalThis.process?.env?.QONTEXT_API_KEY)?.trim();
    if (!apiKey) throw new QontextError("Missing API key. Pass { apiKey } or set QONTEXT_API_KEY.");
    if (!/^[\x21-\x7e]+$/.test(apiKey)) {
      throw new QontextError("The API key contains spaces, line breaks or other invalid characters.");
    }
    this.#apiKey = apiKey;
    this.#baseUrl = (options.baseUrl ?? "https://api.qontext.ai/v1").replace(/\/+$/, "");
    this.#maxRetries = options.maxRetries ?? 3;
    this.#timeoutMs = options.timeoutMs ?? 3e4;
    this.#fetch = options.fetch ?? ((input2, init) => globalThis.fetch(input2, init));
  }
  async request(spec) {
    const url = new URL(this.#baseUrl + spec.path);
    for (const [key, value] of Object.entries(spec.query ?? {})) {
      if (value !== void 0) url.searchParams.set(key, String(value));
    }
    const headers = {
      Authorization: `Bearer ${this.#apiKey}`,
      Accept: "application/json"
    };
    if (spec.body !== void 0) headers["Content-Type"] = "application/json";
    const idempotencyKey = spec.safety === "keyed" ? spec.idempotencyKey ?? crypto.randomUUID() : void 0;
    if (idempotencyKey !== void 0) headers["Idempotency-Key"] = quoteKey(idempotencyKey);
    const lost = { outcomeUnknown: spec.safety !== "read", idempotencyKey };
    const body = spec.body === void 0 ? void 0 : JSON.stringify(spec.body);
    for (let attempt = 0; ; attempt++) {
      spec.signal?.throwIfAborted();
      const timeout = AbortSignal.timeout(this.#timeoutMs);
      const signal = spec.signal ? AbortSignal.any([spec.signal, timeout]) : timeout;
      const canRetry = attempt < this.#maxRetries;
      let response;
      let text;
      try {
        response = await this.#fetch(url, {
          method: spec.method,
          headers,
          body,
          signal,
          redirect: "manual"
          // following one can turn a POST into a GET that looks successful
        });
        text = await response.text();
      } catch (cause) {
        spec.signal?.throwIfAborted();
        const wait2 = canRetry ? retryDelay(spec.safety, attempt) : void 0;
        if (wait2 !== void 0) {
          await sleep(wait2, spec.signal);
          continue;
        }
        const reason = timeout.aborted ? `timed out after ${this.#timeoutMs}ms` : "failed";
        throw new QontextConnectionError(`${spec.method} ${spec.path} ${reason}`, lost, cause);
      }
      if (response.ok) {
        if (response.status === 204) return { status: 204, body: void 0 };
        const parsed = parseJson(text);
        if (parsed === void 0) {
          throw new QontextConnectionError(
            `${spec.method} ${spec.path} returned ${response.status} without valid JSON`,
            lost
          );
        }
        return { status: response.status, body: parsed };
      }
      const problem = parseJson(text);
      const code = problem?.code;
      const error = new QontextApiError(response.status, problem, {
        outcomeUnknown: spec.safety !== "read" && (response.status >= 500 || code === "idempotency_conflict"),
        idempotencyKey,
        retryAfterMs: parseRetryAfter(response.headers.get("Retry-After"))
      });
      const wait = canRetry ? retryDelay(spec.safety, attempt, error) : void 0;
      if (wait === void 0) throw error;
      await sleep(wait, spec.signal);
    }
  }
};
function quoteKey(key) {
  if (!/^[\x20-\x7e]{1,255}$/.test(key) || /["\\]/.test(key)) {
    throw new QontextError(
      "idempotencyKey must be 1 to 255 printable ASCII characters, without quotes or backslashes."
    );
  }
  return `"${key}"`;
}
function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return void 0;
  }
}
function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

// src/resources/collection.ts
var Collection = class {
  http;
  root;
  constructor(http, root) {
    this.http = http;
    this.root = root;
  }
  /** One page. Use `iterate` to walk all of them. */
  async list(params = {}, options = {}) {
    const { body } = await this.http.request({
      method: "GET",
      path: this.root,
      safety: "read",
      signal: options.signal,
      query: {
        limit: params.limit,
        cursor: params.cursor,
        path: params.path,
        path_prefix: params.pathPrefix,
        parent_id: params.parentId
      }
    });
    return body;
  }
  /** Every item across all pages, fetched as you go. */
  async *iterate(params = {}, options = {}) {
    let cursor = params.cursor;
    while (true) {
      const page = await this.list({ ...params, cursor }, options);
      yield* page.data;
      if (!page.hasMore) return;
      if (!page.nextCursor || page.nextCursor === cursor) {
        throw new QontextError(`${this.root} reported more results without a new cursor`);
      }
      cursor = page.nextCursor;
    }
  }
  async delete(id, options = {}) {
    await this.http.request({
      method: "DELETE",
      path: this.at(id),
      safety: "write",
      signal: options.signal
    });
  }
  rename(id, name, options = {}) {
    return this.patch(id, { name }, options);
  }
  /** Pass `null` to move to the root. */
  move(id, parentId, options = {}) {
    return this.patch(id, { parentId }, options);
  }
  /** An empty id would address the whole collection, and `..` would climb out of it. */
  at(id) {
    if (typeof id !== "string" || id.trim() === "" || id === "." || id === "..") {
      throw new QontextError(`Invalid id for ${this.root}: ${JSON.stringify(id)}`);
    }
    return `${this.root}/${encodeURIComponent(id)}`;
  }
  async patch(id, body, options) {
    const response = await this.http.request({
      method: "PATCH",
      path: this.at(id),
      safety: "write",
      body,
      signal: options.signal
    });
    return response.body;
  }
};

// src/resources/files.ts
var Files = class extends Collection {
  constructor(http) {
    super(http, "/files");
  }
  async get(id, options = {}) {
    const { body } = await this.http.request({
      method: "GET",
      path: this.at(id),
      safety: "read",
      signal: options.signal
    });
    return body;
  }
  /** The file at an exact path, or undefined if there is none this key can read. */
  async findByPath(path, options = {}) {
    for await (const file of this.iterate({ path }, options)) return file;
    return void 0;
  }
  /** With a `path`, missing parent folders are created too. Fails if the path already exists. */
  async create(params, options = {}) {
    const { body } = await this.http.request({
      method: "POST",
      path: this.root,
      safety: "keyed",
      body: params,
      idempotencyKey: options.idempotencyKey,
      signal: options.signal
    });
    return body;
  }
  /**
   * Replace a file's full content. `baseChangeId` must be the `lastChangeId` of the version
   * your content is based on, otherwise you can overwrite someone else's edit.
   */
  async replaceContent(id, params, options = {}) {
    const { status, body } = await this.http.request({
      method: "PUT",
      path: `${this.at(id)}/content`,
      safety: "write",
      body: params,
      signal: options.signal
    });
    if (status === 202) return { status: "in_review", change: body };
    const live = body;
    return { status: "live", file: live.file, content: live.content };
  }
  /**
   * Read, transform, write back against the version that was read.
   * Returns undefined, without writing, if the content did not change.
   */
  async edit(id, transform, options = {}) {
    const file = await this.get(id, options);
    const content = await transform(file.content, file);
    if (content === file.content) return void 0;
    return this.replaceContent(id, { baseChangeId: file.lastChangeId, content }, options);
  }
  setProtected(id, value, options = {}) {
    return this.patch(id, { protected: value }, options);
  }
};

// src/resources/folders.ts
var Folders = class extends Collection {
  constructor(http) {
    super(http, "/folders");
  }
  async get(id, options = {}) {
    const { body } = await this.http.request({
      method: "GET",
      path: this.at(id),
      safety: "read",
      signal: options.signal
    });
    return body;
  }
  /** With a `path`, missing parent folders are created too. Fails if the path already exists. */
  async create(params, options = {}) {
    const { body } = await this.http.request({
      method: "POST",
      path: this.root,
      safety: "keyed",
      body: params,
      idempotencyKey: options.idempotencyKey,
      signal: options.signal
    });
    return body;
  }
  /** Refuses a folder that is not empty unless `recursive` is set. */
  async delete(id, options = {}) {
    await this.http.request({
      method: "DELETE",
      path: this.at(id),
      safety: "write",
      query: { recursive: options.recursive },
      signal: options.signal
    });
  }
};

// src/resources/search.ts
var Search = class {
  #http;
  constructor(http) {
    this.#http = http;
  }
  /** By meaning. */
  semantic(params, options) {
    return this.#run("semantic", params, options);
  }
  /** By word match. */
  keyword(params, options) {
    return this.#run("keyword", params, options);
  }
  /** Meaning and words combined. */
  hybrid(params, options) {
    return this.#run("hybrid", params, options);
  }
  /** Case-sensitive RE2 pattern. Results are not ranked. */
  regex(params, options) {
    return this.#run("regex", params, options);
  }
  async #run(kind, params, options = {}) {
    const { body } = await this.#http.request({
      method: "POST",
      path: `/search/${kind}`,
      safety: "read",
      body: params,
      signal: options.signal
    });
    return body.data;
  }
};

// src/client.ts
var Qontext = class {
  files;
  folders;
  search;
  constructor(options = {}) {
    const http = new Http(options);
    this.files = new Files(http);
    this.folders = new Folders(http);
    this.search = new Search(http);
  }
};

// action/repo.ts
var import_node_child_process = require("node:child_process");
var import_promises = require("node:fs/promises");
var import_node_path = require("node:path");
var import_node_util = require("node:util");
var exec = (0, import_node_util.promisify)(import_node_child_process.execFile);
async function readLocal(workspace, source) {
  const files = /* @__PURE__ */ new Map();
  const walk = async (relative) => {
    for (const entry of await (0, import_promises.readdir)((0, import_node_path.join)(workspace, source, relative), { withFileTypes: true })) {
      if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
      const path = import_node_path.posix.join(relative, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile() && path.endsWith(".md")) {
        files.set(path, await (0, import_promises.readFile)((0, import_node_path.join)(workspace, source, path), "utf8"));
      }
    }
  };
  await walk("");
  return files;
}
async function readBase(workspace, source, sha) {
  if (!sha || !/^[0-9a-f]{40,64}$/.test(sha) || /^0+$/.test(sha)) return void 0;
  const git = async (...args) => (await exec("git", args, { cwd: workspace, maxBuffer: 64 * 1024 * 1024 })).stdout;
  try {
    await git("cat-file", "-e", `${sha}^{commit}`);
  } catch {
    return void 0;
  }
  const files = /* @__PURE__ */ new Map();
  const prefix = source === "." ? "" : `${source}/`;
  const tree = await git("ls-tree", "-r", "-z", sha, "--", source === "." ? "." : prefix);
  for (const line of tree.split("\0")) {
    const tab = line.indexOf("	");
    if (tab < 0) continue;
    const [mode, , blob] = line.slice(0, tab).split(" ");
    const path = line.slice(tab + 1);
    const relative = path.slice(prefix.length);
    const hidden = relative.split("/").some((p) => p.startsWith(".") || p === "node_modules");
    if (!mode?.startsWith("100") || !relative.endsWith(".md") || hidden) continue;
    files.set(relative, await git("cat-file", "blob", blob));
  }
  return files;
}

// action/report.ts
var LABELS = [
  ["failed", "Failed"],
  ["in_review", "Needs review"],
  ["drifted", "Edited in Qontext, left alone"],
  ["merged", "Merged"],
  ["created", "Created"],
  ["updated", "Updated"],
  ["deleted", "Deleted"]
];
var MARKER = "<!-- qontext-ts:sync -->";
var MAX_ROWS = 200;
function render(entries, dryRun) {
  const lines = [MARKER, `### Qontext sync${dryRun ? " preview" : ""}`, ""];
  const rows = LABELS.flatMap(
    ([outcome, label]) => entries.filter((e) => e.outcome === outcome).map((e) => `| ${label} | ${cell(e.path)} | ${e.note ? cell(e.note) : ""} |`)
  );
  if (rows.length === 0) lines.push("Everything is up to date.");
  else {
    if (dryRun) lines.push("Nothing has been written yet. On merge:", "");
    lines.push("| Result | File | Note |", "| --- | --- | --- |", ...rows.slice(0, MAX_ROWS));
    if (rows.length > MAX_ROWS) lines.push("", `And ${rows.length - MAX_ROWS} more.`);
  }
  return lines.join("\n") + "\n";
}
function cell(text) {
  return "`" + text.replace(/[\r\n]+/g, " ").replace(/`/g, "'").replace(/\|/g, "\\|") + "`";
}
async function comment(target, pr, sha, body) {
  const call = async (method, path, payload) => {
    const response = await fetch(`${target.apiUrl}/repos/${target.repository}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${target.token}`,
        Accept: "application/vnd.github+json",
        "Content-Type": "application/json"
      },
      body: payload && JSON.stringify(payload),
      signal: AbortSignal.timeout(3e4)
    });
    if (!response.ok) throw new Error(`GitHub ${method} ${path} returned ${response.status}`);
    return await response.json();
  };
  const number = pr ?? (sha ? (await call("GET", `/commits/${sha}/pulls`))[0]?.number : void 0);
  if (!number) return false;
  for (let page = 1; ; page++) {
    const comments = await call(
      "GET",
      `/issues/${number}/comments?per_page=100&page=${page}`
    );
    const ours = comments.find((c) => c.body?.startsWith(MARKER));
    if (ours) {
      await call("PATCH", `/issues/comments/${ours.id}`, { body });
      return true;
    }
    if (comments.length < 100) break;
  }
  await call("POST", `/issues/${number}/comments`, { body });
  return true;
}

// action/sync.ts
var MAX_CONTENT = 51200;
async function sync(client, options) {
  const { local, base, dryRun } = options;
  const root = options.destination.replace(/\/+$/, "");
  const remote = /* @__PURE__ */ new Map();
  const listing = root ? { pathPrefix: root, limit: 1e3 } : { limit: 1e3 };
  for await (const file of client.files.iterate(listing)) remote.set(file.path, file);
  const folders = /* @__PURE__ */ new Map();
  const entries = [];
  const attempt = async (path, run) => {
    try {
      entries.push({ path, ...await run() });
    } catch (error) {
      if (error instanceof QontextApiError && error.status === 401) throw error;
      entries.push({ path, outcome: "failed", note: describe(error) });
    }
  };
  for (const [relative, content] of [...local].sort(([a], [b]) => a < b ? -1 : 1)) {
    const path = `${root}/${relative}`;
    await attempt(path, async () => {
      const file = remote.get(path);
      const before = base?.get(relative);
      if (file && before !== void 0 && same(before, content)) return { outcome: "unchanged" };
      if (content.length > MAX_CONTENT) {
        return { outcome: "failed", note: `${content.length} characters, the limit is ${MAX_CONTENT}` };
      }
      if (!file) {
        if (!dryRun) await client.files.create({ path, content });
        return { outcome: "created" };
      }
      const live = await client.files.get(file.id);
      if (same(live.content, content)) return { outcome: "unchanged" };
      const drifted = before === void 0 || !same(live.content, before);
      if (drifted && options.onDrift === "report") {
        return {
          outcome: "drifted",
          note: before === void 0 ? "Differs in Qontext, and there is no earlier repo version to compare with" : "Qontext has a version this repo has not seen"
        };
      }
      if (dryRun) {
        return await needsReview(client, live, folders) ? { outcome: "in_review", note: "Protected, will need review" } : { outcome: "updated" };
      }
      try {
        const result = await client.files.replaceContent(file.id, {
          baseChangeId: live.lastChangeId,
          content
        });
        if (result.status === "in_review") {
          const why = result.change.reason === "protected" ? "Protected" : "Conflicting edit";
          return { outcome: "in_review", note: `${why}, change ${result.change.id}` };
        }
        return same(result.content, content) ? { outcome: "updated" } : { outcome: "merged", note: "Combined with an edit made in Qontext at the same time" };
      } catch (error) {
        const unsure = error instanceof QontextConnectionError || error instanceof QontextApiError;
        if (!unsure || !error.outcomeUnknown) throw error;
        if (same((await client.files.get(file.id)).content, content)) return { outcome: "updated" };
        return {
          outcome: "failed",
          note: `${describe(error)}. The change is not live, but it may be waiting for review`
        };
      }
    });
  }
  if (options.deleteRemoved && base) {
    for (const [relative, before] of base) {
      const path = `${root}/${relative}`;
      const file = remote.get(path);
      if (local.has(relative) || !file) continue;
      await attempt(path, async () => {
        const live = await client.files.get(file.id);
        if (!same(live.content, before) && options.onDrift === "report") {
          return { outcome: "drifted", note: "Deleted in the repo, but Qontext has a newer version" };
        }
        if (await needsReview(client, live, folders)) {
          return { outcome: "failed", note: "Protected files cannot be deleted" };
        }
        if (!dryRun) await client.files.delete(file.id);
        return { outcome: "deleted" };
      });
    }
  }
  return entries;
}
async function needsReview(client, file, seen) {
  if (file.protected) return true;
  const parts = file.path.split("/").slice(1, -1);
  for (let depth = 1; depth <= parts.length; depth++) {
    const path = "/" + parts.slice(0, depth).join("/");
    let check = seen.get(path);
    if (!check) {
      check = client.folders.list({ path }).then((page) => page.data[0]?.protected === true);
      seen.set(path, check);
    }
    if (await check) return true;
  }
  return false;
}
function same(a, b) {
  const clean = (text) => text.replace(/\r\n/g, "\n").trimEnd();
  return clean(a) === clean(b);
}
function describe(error) {
  if (error instanceof QontextApiError) {
    return `${error.code}: ${error.detail}${error.requestId ? ` (request ${error.requestId})` : ""}`;
  }
  return error instanceof Error ? error.message : String(error);
}

// action/main.ts
var env = process.env;
var input = (name) => (env[`INPUT_${name.toUpperCase()}`] ?? "").trim();
function flag(name) {
  const value = input(name).toLowerCase() || "false";
  if (value !== "true" && value !== "false") throw new Error(`${name} must be true or false`);
  return value === "true";
}
function log(level, message) {
  const safe = message.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
  console.log(`::${level}::${safe}`);
}
async function main() {
  const apiKey = input("api-key");
  if (!apiKey) throw new Error("api-key is empty. Secrets are not available to pull requests from forks.");
  const source = import_node_path2.posix.normalize(input("source") || "docs").replace(/\/+$/, "");
  if (source.startsWith("/") || source.split("/").includes("..")) {
    throw new Error("source must be a folder inside the repository");
  }
  const destination = import_node_path2.posix.normalize(input("destination") || "/docs");
  if (!destination.startsWith("/")) throw new Error("destination must start with /");
  const onDrift = input("on-drift") || "report";
  if (onDrift !== "report" && onDrift !== "overwrite") {
    throw new Error("on-drift must be report or overwrite");
  }
  const dryRun = flag("dry-run");
  const deleteRemoved = flag("delete");
  const event = env.GITHUB_EVENT_PATH ? JSON.parse(await (0, import_promises2.readFile)(env.GITHUB_EVENT_PATH, "utf8")) : {};
  const workspace = env.GITHUB_WORKSPACE ?? process.cwd();
  const baseSha = event.pull_request?.base?.sha ?? event.before;
  const local = await readLocal(workspace, source);
  const base = await readBase(workspace, source, baseSha);
  if (baseSha && !/^0+$/.test(baseSha) && !base) {
    log("warning", "The previous commit is not in this checkout, so changed files will be reported instead of updated. Set fetch-depth: 0 on actions/checkout.");
  }
  const client = new Qontext({ apiKey, baseUrl: input("base-url") || void 0 });
  const entries = await sync(client, { local, base, destination, dryRun, deleteRemoved, onDrift });
  const report = render(entries, dryRun);
  console.log(report);
  if (env.GITHUB_STEP_SUMMARY) await (0, import_promises2.appendFile)(env.GITHUB_STEP_SUMMARY, report);
  const count = (...outcomes) => entries.filter((e) => outcomes.includes(e.outcome)).length;
  if (env.GITHUB_OUTPUT) {
    await (0, import_promises2.appendFile)(env.GITHUB_OUTPUT, [
      `created=${count("created")}`,
      `updated=${count("updated", "merged")}`,
      `in-review=${count("in_review")}`,
      `drifted=${count("drifted")}`,
      `failed=${count("failed")}`
    ].join("\n") + "\n");
  }
  const token = input("github-token");
  if (token && env.GITHUB_REPOSITORY && entries.some((e) => e.outcome !== "unchanged")) {
    try {
      await comment(
        { apiUrl: env.GITHUB_API_URL ?? "https://api.github.com", repository: env.GITHUB_REPOSITORY, token },
        event.pull_request?.number,
        env.GITHUB_SHA,
        report
      );
    } catch (error) {
      log("warning", `Could not comment on the pull request: ${error.message}`);
    }
  }
  if (count("failed") > 0) {
    log("error", `${count("failed")} file(s) failed to sync`);
    process.exitCode = 1;
  }
}
main().catch((error) => {
  log("error", error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
