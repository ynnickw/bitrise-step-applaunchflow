import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { crc32, deflateRawSync } from "node:zlib";

export const PROJECT = "3f2b8c1e-5a47-4d0f-9b6e-2c7d1a9e4f30";
export const VARIANT = "7a1d2e3f-4b5c-4d6e-8f70-112233445566";
export const RENDER = "9c8b7a6d-5e4f-4a3b-9c2d-1e0f9a8b7c6d";
export const KEY = "alf_test_key";

export const sha256 = (data) => createHash("sha256").update(data).digest("hex");

export function zip(files, { mode = 0o100644, corrupt } = {}) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, data, stored] of files) {
    const nameBytes = Buffer.from(name);
    const packed = stored ? data : deflateRawSync(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(stored ? 0 : 8, 8);
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(stored ? 0 : 8, 10);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(corrupt === name ? data.length + 1 : data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE((mode << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBytes, packed);
    centrals.push(central, nameBytes);
    offset += 30 + nameBytes.length + packed.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

export const IMAGES = [
  ["fastlane/screenshots/en-US/01_APP_IPHONE_67.png", Buffer.from("ios one"), "ios", "ios.phone.6.9"],
  ["fastlane/screenshots/de-DE/01_APP_IPHONE_67.png", Buffer.from("ios zwei"), "ios", "ios.phone.6.9"],
  [
    "fastlane/metadata/android/en-US/images/phoneScreenshots/01_phoneScreenshots.png",
    Buffer.from("android one"),
    "android",
    "android.phone",
  ],
];

export function manifestFor(images = IMAGES) {
  return {
    schemaVersion: 1,
    valid: true,
    projectId: PROJECT,
    variantId: VARIANT,
    inputHash: "a".repeat(64),
    rendererVersion: "1",
    files: images.map(([path, data, platform, format], index) => ({
      path,
      width: 1320,
      height: 2868,
      locale: path.includes("de-DE") ? "de-DE" : "en-US",
      platform,
      format,
      screenId: `screen-${index}`,
      sha256: sha256(data),
      sizeBytes: data.length,
    })),
  };
}

export function packageFor(manifest, images = IMAGES, options) {
  return zip(
    [
      ["manifest.json", Buffer.from(JSON.stringify(manifest))],
      ["checksums.sha256", Buffer.from("")],
      ...images.map(([path, data], index) => [path, data, index === 0]),
    ],
    options,
  );
}

export async function startServer({ routes = {}, manifest = manifestFor(), archive } = {}) {
  const body = archive ?? packageFor(manifest);
  const calls = [];
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const call = {
      method: request.method,
      path: request.url,
      headers: request.headers,
      body: chunks.length ? JSON.parse(Buffer.concat(chunks)) : undefined,
    };
    calls.push(call);
    const seen = calls.filter((c) => c.path === call.path && c.method === call.method).length;
    const send = (status, value, headers = {}) => {
      response.writeHead(status, { "content-type": "application/json", ...headers });
      response.end(JSON.stringify(status < 300 ? { data: value, meta: { requestId: "req_test" } } : value));
    };
    const custom = routes[`${call.method} ${call.path}`]?.({ call, seen, send, response });
    if (custom) return;
    if (call.path === "/file.zip") {
      response.writeHead(200);
      return response.end(body);
    }
    if (call.headers.authorization !== `Bearer ${KEY}`)
      return send(401, { status: 401, code: "unauthorized", title: "Unauthorized" });
    const render = { id: RENDER, projectId: PROJECT, variantId: VARIANT, errorCode: null };
    if (call.method === "POST" && call.path === "/api/v1/renders")
      return send(202, { ...render, status: "queued" });
    if (call.path === `/api/v1/renders/${RENDER}`)
      return send(200, { ...render, status: ["queued", "rendering"][seen - 1] ?? "succeeded" });
    if (call.path === `/api/v1/renders/${RENDER}/manifest`) return send(200, manifest);
    if (call.path === `/api/v1/renders/${RENDER}/download`)
      return send(200, {
        url: `${base}/file.zip`,
        sha256: sha256(body),
        sizeBytes: body.length,
        expiresAt: "2026-12-24T00:00:00Z",
      });
    send(404, { status: 404, code: "not_found", title: "Not found" });
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, calls, close: () => new Promise((done) => server.close(done)) };
}
