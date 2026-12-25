const { expect, test } = require("bun:test");
const path = require("node:path");
const { getAsset } = require("metro/private/Assets");
const config = require("../metro.config");

test("the dev server serves the app's own assets and nothing beside the client folder", async () => {
  const get = (file) => getAsset(file, path.resolve(__dirname, ".."), config.watchFolders, null, config.resolver.assetExts);
  expect((await get("assets/images/android-icon-background.png")).length).toBeGreaterThan(0);
  await expect(get("../desktop/src-tauri/icons/128x128.png")).rejects.toThrow("cannot be found in the project root");
});
