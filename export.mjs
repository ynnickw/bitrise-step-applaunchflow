// ../../applaunchflow-action/src/main.mjs
import { randomUUID } from "node:crypto";
import { appendFile } from "node:fs/promises";
import { relative } from "node:path";

// ../../applaunchflow-action/src/client.mjs
import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
var REQUEST_TIMEOUT_MS = 6e4;
var DOWNLOAD_TIMEOUT_MS = 10 * 6e4;
var MAX_ATTEMPTS = 4;
var MAX_PACKAGE_BYTES = 2 * 1024 ** 3;
var ACTIVE = /* @__PURE__ */ new Set(["queued", "dispatching", "rendering"]);
var HELP = {
  401: "Check that the api-key input holds a current AppLaunchFlow API key.",
  403: "The API key needs permission to read and create exports, and the project must belong to its account.",
  404: "Check the project-id and variant-id inputs.",
  409: "This release-id was already used with other settings. Pick a new release-id."
};
var CODE_HELP = {
  missing_language: "Languages use the codes from AppLaunchFlow, for example en instead of en-US and de instead of de-DE."
};
var ApiError = class extends Error {
  constructor(status, problem) {
    const code = typeof problem?.code === "string" ? problem.code : "";
    const reason = problem?.detail || problem?.title || `Request failed with status ${status}`;
    const hint = code.startsWith("api_") ? "" : CODE_HELP[code] ?? HELP[status] ?? "";
    super([reason, hint].filter(Boolean).join(" "));
    this.status = status;
    this.code = code;
    this.requestId = problem?.requestId;
  }
};
function retryDelay(response, attempt, unit) {
  const header = Number(response?.headers.get("retry-after"));
  const seconds = Number.isFinite(header) && header > 0 ? header : 2 ** attempt;
  return Math.min(60, Math.max(1, seconds)) * unit;
}
function createClient({ apiKey, baseUrl: baseUrl2, secondMs = 1e3 }) {
  async function request(path, init = {}) {
    for (let attempt = 1; ; attempt++) {
      let response;
      try {
        response = await fetch(`${baseUrl2}/api/v1${path}`, {
          ...init,
          headers: {
            accept: "application/json",
            "user-agent": "applaunchflow-action/1",
            ...init.headers,
            authorization: `Bearer ${apiKey}`
          },
          redirect: "error",
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
        });
      } catch (error) {
        if (attempt >= MAX_ATTEMPTS)
          throw new Error("Could not reach AppLaunchFlow. Run the job again to continue this export.", {
            cause: error
          });
        await sleep(retryDelay(void 0, attempt, secondMs));
        continue;
      }
      if (response.ok) return (await response.json()).data;
      const retryable = response.status === 429 || response.status >= 500;
      if (retryable && attempt < MAX_ATTEMPTS) {
        await response.body?.cancel();
        await sleep(retryDelay(response, attempt, secondMs));
        continue;
      }
      throw new ApiError(response.status, await response.json().catch(() => null));
    }
  }
  return {
    createRender({ projectId, variantId, formats, languages, idempotencyKey }) {
      return request("/renders", {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": idempotencyKey },
        body: JSON.stringify({
          projectId,
          ...variantId ? { variantId } : {},
          formats,
          languages,
          package: "fastlane"
        })
      });
    },
    async waitForRender(id, { timeoutMs, onStatus }) {
      const deadline = Date.now() + timeoutMs;
      let last = "";
      while (true) {
        const render = await request(`/renders/${encodeURIComponent(id)}`);
        if (render.status !== last) onStatus?.(render.status);
        last = render.status;
        if (render.status === "succeeded") return render;
        if (!ACTIVE.has(render.status))
          throw new Error(
            `The export ended as ${render.status}${render.errorCode ? ` (${render.errorCode})` : ""}. Export ID: ${id}.`
          );
        if (Date.now() + 5 * secondMs > deadline)
          throw new Error(
            `The export is still running. Run the job again to continue it, or raise timeout-minutes. Export ID: ${id}.`
          );
        await sleep(5 * secondMs);
      }
    },
    getManifest(id) {
      return request(`/renders/${encodeURIComponent(id)}/manifest`);
    },
    async downloadPackage(id) {
      const { url, sha256, sizeBytes } = await request(`/renders/${encodeURIComponent(id)}/download`);
      if (!(sizeBytes > 0 && sizeBytes <= MAX_PACKAGE_BYTES))
        throw new Error("The export package has an unexpected size.");
      for (let attempt = 1; ; attempt++) {
        try {
          const response = await fetch(url, {
            redirect: "error",
            signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)
          });
          if (!response.ok) throw new Error(`status ${response.status}`);
          const data = Buffer.from(await response.arrayBuffer());
          if (data.length !== sizeBytes) throw new Error("wrong size");
          if (createHash("sha256").update(data).digest("hex") !== sha256) throw new Error("wrong checksum");
          return data;
        } catch (error) {
          if (attempt >= MAX_ATTEMPTS)
            throw new Error(`The export package could not be downloaded (${error.message}).`, { cause: error });
          await sleep(2 ** attempt * secondMs);
        }
      }
    }
  };
}

// ../../applaunchflow-action/src/inputs.mjs
import { createHash as createHash2 } from "node:crypto";
import { resolve, sep } from "node:path";
var FORMATS = [
  "ios.phone.6.9",
  "ios.phone.6.5",
  "ios.phone.6.3",
  "ios.phone.6.1",
  "ios.phone.duo-inner",
  "ios.phone.duo-outer",
  "ios.tablet.13",
  "ios.tablet.12.9",
  "ios.tablet.11",
  "ios.tablet.10.5",
  "android.phone",
  "android.tablet7",
  "android.tablet10"
];
var LANGUAGE = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,2}$/;
var UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
var DEFAULT_BASE_URL = "https://dashboard.applaunchflow.com";
function input(env, name) {
  return (env[`INPUT_${name.toUpperCase()}`] ?? "").trim();
}
function required(env, name) {
  const value = input(env, name);
  if (!value) throw new Error(`Set the "${name}" input.`);
  return value;
}
function list(value) {
  return [...new Set(value.split(/[\s,]+/).filter(Boolean))].sort();
}
function uuid(name, value) {
  if (!UUID.test(value))
    throw new Error(`"${name}" must be an AppLaunchFlow ID, for example 3f2b8c1e-5a47-4d0f-9b6e-2c7d1a9e4f30.`);
  return value.toLowerCase();
}
function baseUrl(env) {
  const value = (env.APPLAUNCHFLOW_BASE_URL ?? "").trim() || DEFAULT_BASE_URL;
  const url = new URL(value);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !local)
    throw new Error("APPLAUNCHFLOW_BASE_URL must use https.");
  return url.origin;
}
function readInputs(env) {
  const apiKey = required(env, "api-key");
  const projectId = uuid("project-id", required(env, "project-id"));
  const variant = input(env, "variant-id");
  const variantId = variant ? uuid("variant-id", variant) : void 0;
  const formats = list(required(env, "formats"));
  const unknown = formats.filter((format) => !FORMATS.includes(format));
  if (unknown.length)
    throw new Error(`Unknown format: ${unknown.join(", ")}. Use one of: ${FORMATS.join(", ")}.`);
  const languages = list(required(env, "languages"));
  const invalid = languages.filter((language) => !LANGUAGE.test(language));
  if (invalid.length)
    throw new Error(`Invalid language: ${invalid.join(", ")}. Use codes such as en, de or pt-BR.`);
  if (languages.length > 40) throw new Error("Export up to 40 languages at a time.");
  const timeoutMinutes = Number(input(env, "timeout-minutes") || 30);
  if (!Number.isFinite(timeoutMinutes) || timeoutMinutes < 1 || timeoutMinutes > 120)
    throw new Error('"timeout-minutes" must be between 1 and 120.');
  const workspace = resolve(env.GITHUB_WORKSPACE || process.cwd());
  const output = resolve(workspace, input(env, "output") || "store-screenshots");
  if (!output.startsWith(workspace + sep))
    throw new Error('"output" must be a folder inside the workspace.');
  const release = input(env, "release-id") || `run-${env.GITHUB_RUN_ID || "local"}`;
  const idempotencyKey = createHash2("sha256").update(
    JSON.stringify([
      env.GITHUB_REPOSITORY || "local",
      release,
      projectId,
      variantId ?? null,
      formats,
      languages
    ])
  ).digest("hex");
  return {
    apiKey,
    baseUrl: baseUrl(env),
    projectId,
    variantId,
    formats,
    languages,
    output,
    workspace,
    idempotencyKey,
    timeoutMs: timeoutMinutes * 6e4
  };
}

// ../../applaunchflow-action/src/package.mjs
import { createHash as createHash3 } from "node:crypto";
import { mkdir, mkdtemp, readdir, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

// ../../applaunchflow-action/src/zip.mjs
import { inflateRawSync } from "node:zlib";
var END = 101010256;
var CENTRAL = 33639248;
var LOCAL = 67324752;
var SYMLINK = 40960;
var FILE_TYPE = 61440;
function damaged(detail) {
  return new Error(`The export package is damaged (${detail}). Run the workflow again.`);
}
function readZip(buffer, { maxEntries, maxEntryBytes }) {
  let end = buffer.length - 22;
  const lowest = Math.max(0, end - 65535);
  while (end >= lowest && buffer.readUInt32LE(end) !== END) end--;
  if (end < lowest || end < 0) throw damaged("no directory");
  const count = buffer.readUInt16LE(end + 10);
  if (count === 65535 || count > maxEntries) throw damaged("too many files");
  const entries = /* @__PURE__ */ new Map();
  let offset = buffer.readUInt32LE(end + 16);
  for (let index = 0; index < count; index++) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== CENTRAL)
      throw damaged("unreadable directory");
    const flags = buffer.readUInt16LE(offset + 8);
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const size = buffer.readUInt32LE(offset + 24);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const mode = buffer.readUInt32LE(offset + 38) >>> 16;
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.toString("utf8", offset + 46, offset + 46 + nameLength);
    offset += 46 + nameLength + extraLength + commentLength;
    if (name.endsWith("/")) continue;
    if (flags & 1) throw damaged("encrypted file");
    if ((mode & FILE_TYPE) === SYMLINK) throw damaged("link instead of file");
    if (entries.has(name)) throw damaged("duplicate file");
    if (size > maxEntryBytes) throw damaged("file too large");
    if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== LOCAL)
      throw damaged("missing file");
    const start = localOffset + 30 + buffer.readUInt16LE(localOffset + 26) + buffer.readUInt16LE(localOffset + 28);
    const packed = buffer.subarray(start, start + compressedSize);
    if (packed.length !== compressedSize) throw damaged("cut off");
    entries.set(name, () => {
      if (method !== 0 && method !== 8) throw damaged("unknown compression");
      const data = method === 0 ? packed : inflateRawSync(packed, { maxOutputLength: maxEntryBytes });
      if (data.length !== size) throw damaged("wrong file size");
      return data;
    });
  }
  return entries;
}

// ../../applaunchflow-action/src/package.mjs
var MAX_IMAGE_BYTES = 10 * 1024 * 1024;
var MAX_ENTRIES = 802;
var EXTRA_FILES = ["manifest.json", "checksums.sha256"];
var IMAGE_PATH = /^fastlane\/(?:screenshots\/[A-Za-z0-9-]+|metadata\/android\/[A-Za-z0-9-]+\/images\/(?:phoneScreenshots|sevenInchScreenshots|tenInchScreenshots))\/[A-Za-z0-9_.-]+\.png$/;
async function assertFree(output) {
  const existing = await readdir(output).catch((error) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  if (existing.length)
    throw new Error(`The folder ${output} already has files in it. Choose another "output" folder.`);
}
function verifyFiles(archive, manifest) {
  const listed = new Set(manifest.files.map((file) => file.path));
  if (listed.size !== manifest.files.length) throw new Error("The export lists the same screenshot twice.");
  for (const name of archive.keys())
    if (!listed.has(name) && !EXTRA_FILES.includes(name))
      throw new Error(`The export holds a file that is not listed: ${name}`);
  return manifest.files.map((file) => {
    if (!IMAGE_PATH.test(file.path) || file.path.includes(".."))
      throw new Error(`The export holds an unexpected path: ${file.path}`);
    const read = archive.get(file.path);
    if (!read) throw new Error(`The export is missing ${file.path}.`);
    const data = read();
    if (data.length !== file.sizeBytes || createHash3("sha256").update(data).digest("hex") !== file.sha256)
      throw new Error(`${file.path} does not match its checksum.`);
    return { path: file.path, data };
  });
}
async function savePackage(buffer, manifest, output) {
  if (manifest?.schemaVersion !== 1 || manifest.valid !== true || !manifest.files?.length)
    throw new Error("The export did not pass its own checks. Open the project in AppLaunchFlow and try again.");
  await assertFree(output);
  const archive = readZip(buffer, { maxEntries: MAX_ENTRIES, maxEntryBytes: MAX_IMAGE_BYTES });
  const files = verifyFiles(archive, manifest);
  await mkdir(dirname(output), { recursive: true });
  const staging = await mkdtemp(join(dirname(output), `.${basename(output)}-`));
  try {
    for (const { path, data } of files) {
      const target = join(staging, path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, data);
    }
    await writeFile(join(staging, "manifest.json"), `${JSON.stringify(manifest, null, 2)}
`);
    await rm(output, { recursive: true, force: true });
    await rename(staging, output);
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
  const has = (prefix) => files.some((file) => file.path.startsWith(prefix));
  return {
    count: files.length,
    iosPath: has("fastlane/screenshots/") ? join(output, "fastlane/screenshots") : "",
    androidPath: has("fastlane/metadata/android/") ? join(output, "fastlane/metadata/android") : ""
  };
}

// ../../applaunchflow-action/src/main.mjs
function escape(value) {
  return String(value).replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
}
async function setOutputs(env, values) {
  if (!env.GITHUB_OUTPUT) return;
  const lines = Object.entries(values).map(([name, value]) => {
    const marker = `end-${randomUUID()}`;
    return `${name}<<${marker}
${value}
${marker}
`;
  });
  await appendFile(env.GITHUB_OUTPUT, lines.join(""));
}
function summary(manifest, folder) {
  const rows = /* @__PURE__ */ new Map();
  for (const file of manifest.files) {
    const key = `${file.platform === "android" ? "Google Play" : "App Store"} | ${file.format} | ${file.locale}`;
    rows.set(key, (rows.get(key) ?? 0) + 1);
  }
  return [
    `### ${manifest.files.length} store screenshots exported`,
    "",
    "| Store | Size | Language | Screenshots |",
    "| --- | --- | --- | --- |",
    ...[...rows].map(([key, count]) => `| ${key} | ${count} |`),
    "",
    `Saved in \`${folder}\`.`,
    ""
  ].join("\n");
}
async function run(env, { log = console.log, secondMs } = {}) {
  const secret = (env["INPUT_API-KEY"] ?? "").trim();
  if (secret) log(`::add-mask::${escape(secret)}`);
  const inputs = readInputs(env);
  const client = createClient({ apiKey: inputs.apiKey, baseUrl: inputs.baseUrl, secondMs });
  const created = await client.createRender(inputs);
  log(`Export ${created.id} started.`);
  await setOutputs(env, { "render-id": created.id });
  const render = await client.waitForRender(created.id, {
    timeoutMs: inputs.timeoutMs,
    onStatus: (status) => log(`Status: ${status}`)
  });
  const manifest = await client.getManifest(render.id);
  if (manifest.projectId !== inputs.projectId || inputs.variantId && manifest.variantId !== inputs.variantId)
    throw new Error("The export belongs to another project or screenshot set.");
  const saved = await savePackage(await client.downloadPackage(render.id), manifest, inputs.output);
  const folder = relative(inputs.workspace, inputs.output);
  await setOutputs(env, {
    "screenshot-count": saved.count,
    "output-path": inputs.output,
    "ios-path": saved.iosPath,
    "android-path": saved.androidPath
  });
  if (env.GITHUB_STEP_SUMMARY) await appendFile(env.GITHUB_STEP_SUMMARY, summary(manifest, folder));
  log(`Saved ${saved.count} screenshots in ${folder}.`);
  return saved;
}

// ci/export.mjs
import { randomUUID as randomUUID2 } from "node:crypto";
import { execFileSync } from "node:child_process";
async function exportStore(env, log = console.log) {
  const saved = await run(
    {
      "INPUT_API-KEY": env.ALF_API_KEY,
      "INPUT_PROJECT-ID": env.ALF_PROJECT_ID,
      INPUT_LANGUAGES: env.ALF_LANGUAGES,
      INPUT_FORMATS: env.ALF_FORMATS,
      "INPUT_RELEASE-ID": env.ALF_RELEASE_ID || env.BITRISE_BUILD_SLUG || env.CM_BUILD_ID || randomUUID2(),
      "INPUT_VARIANT-ID": env.ALF_VARIANT_ID,
      GITHUB_WORKSPACE: env.BITRISE_SOURCE_DIR || env.CM_BUILD_DIR || process.cwd()
    },
    {
      log: (line) => {
        if (!line.startsWith("::add-mask::")) log(line);
      }
    }
  );
  return saved;
}
if (typeof import.meta.main !== "boolean")
  throw Error("Install Node.js 24.2 or later to run this export");
if (import.meta.main) {
  try {
    const result = await exportStore(process.env);
    if (process.env.BITRISE_BUILD_SLUG)
      for (const [key, value] of Object.entries({
        ALF_IOS_PATH: result.iosPath,
        ALF_ANDROID_PATH: result.androidPath
      })) {
        execFileSync("envman", ["add", "--key", key, "--value", value]);
      }
  } catch (e) {
    console.error(
      "AppLaunchFlow export failed.",
      String(e.message).replaceAll(
        process.env.ALF_API_KEY || "missing-key",
        "[redacted]"
      )
    );
    process.exitCode = 1;
  }
}
export {
  exportStore
};
