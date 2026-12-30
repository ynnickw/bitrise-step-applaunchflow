import { IMAGES, PROJECT, KEY, startServer } from "./helpers.mjs";
import { exportStore } from "./export.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
const server = await startServer();
const request = globalThis.fetch;
const folder = mkdtempSync(join(tmpdir(), "alf-smoke-"));
try {
  globalThis.fetch = (url, opts) => {
    const uri = new URL(url);
    assert.ok([server.base, "https://dashboard.applaunchflow.com"].includes(uri.origin));
    return request(server.base + uri.pathname + uri.search, opts);
  };
  await exportStore({ALF_API_KEY: KEY, ALF_PROJECT_ID: PROJECT, ALF_FORMATS: "ios.phone.6.9,android.phone", ALF_LANGUAGES: "en,de", ALF_RELEASE_ID:"smoke", BITRISE_SOURCE_DIR:folder, CM_BUILD_DIR:folder});
  for (const [path, data] of IMAGES) assert.deepEqual(readFileSync(join(folder,"store-screenshots",path)),data);
  console.log("Verified all fixture files.");
} finally {
  globalThis.fetch = request;
  await server.close();
  rmSync(folder, { recursive:true, force:true });
}
