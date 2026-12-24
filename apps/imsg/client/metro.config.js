const path = require("node:path");
const { getDefaultConfig } = require("expo/metro-config");
const { createDevRealDataMiddleware } = require("./scripts/dev-real-data-proxy");

// Production exports drop unused exports (about 65 KB brotli on web). Set here rather than in each
// build script because Expo reads these after loading this file; dev bundles ignore them.
process.env.EXPO_UNSTABLE_METRO_OPTIMIZE_GRAPH ??= "1";
process.env.EXPO_UNSTABLE_TREE_SHAKING ??= "1";

const config = getDefaultConfig(__dirname);

// Let Metro bundle files from ../shared (outside the client project root). Its dev server also serves
// any asset in these folders, so name only what the app needs.
config.watchFolders = [path.resolve(__dirname, "../shared")];

const webShims = {
  "react-native-reanimated": path.resolve(__dirname, "src/lib/reanimated.web.tsx"),
  "react-native-worklets": path.resolve(__dirname, "src/lib/worklets.web.ts"),
  "expo-router/entry": path.resolve(__dirname, "src/lib/web-router/entry.web.tsx"),
  "expo-router/entry-classic": path.resolve(__dirname, "src/lib/web-router/entry.web.tsx"),
  "expo-router": path.resolve(__dirname, "src/lib/web-router/index.web.tsx"),
  "expo-router/react-navigation": path.resolve(__dirname, "src/lib/web-router/react-navigation.web.tsx"),
  "react-native-svg": path.resolve(__dirname, "src/lib/web-shims/svg.web.tsx"),
  "expo-image": path.resolve(__dirname, "src/lib/web-shims/image.web.tsx"),
  "expo-video": path.resolve(__dirname, "src/lib/web-shims/video.web.tsx"),
  "expo-audio": path.resolve(__dirname, "src/lib/web-shims/audio.web.ts"),
  "expo-clipboard": path.resolve(__dirname, "src/lib/web-shims/clipboard.web.ts"),
  "expo-haptics": path.resolve(__dirname, "src/lib/web-shims/haptics.web.ts"),
  "expo-status-bar": path.resolve(__dirname, "src/lib/web-shims/status-bar.web.tsx"),
  "expo-linking": path.resolve(__dirname, "src/lib/web-shims/linking.web.ts"),
  "expo-file-system/legacy": path.resolve(__dirname, "src/lib/web-shims/file-system.web.ts"),
  "@expo/vector-icons/Ionicons": path.resolve(__dirname, "src/lib/web-shims/ionicons.web.tsx"),
  "expo-font": path.resolve(__dirname, "src/lib/web-shims/font.web.ts"),
  "react-native-safe-area-context": path.resolve(__dirname, "src/lib/web-shims/safe-area.web.tsx"),
  "expo-location": path.resolve(__dirname, "src/lib/web-shims/location.web.ts"),
  "expo-image-picker": path.resolve(__dirname, "src/lib/web-shims/image-picker.web.ts"),
  "expo-document-picker": path.resolve(__dirname, "src/lib/web-shims/document-picker.web.ts"),
};

const fixtures = process.env.IMSG_VISUAL_FIXTURE === "1"
  ? {
      [path.resolve(__dirname, "src/lib/identity.ts")]: path.resolve(__dirname, "src/lib/identity.fixture.ts"),
      [path.resolve(__dirname, "src/lib/convex-auth.tsx")]: path.resolve(__dirname, "src/lib/convex-auth.fixture.tsx"),
    }
  : null;

config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (platform === "web" && Object.hasOwn(webShims, moduleName)) {
    return context.resolveRequest(context, webShims[moduleName], platform);
  }
  if (fixtures && moduleName === "convex/react") {
    return context.resolveRequest(context, path.resolve(__dirname, "src/lib/convex.fixture.ts"), platform);
  }
  const resolved = context.resolveRequest(context, moduleName, platform);
  if (fixtures && resolved.type === "sourceFile" && Object.hasOwn(fixtures, resolved.filePath)) {
    return context.resolveRequest(context, fixtures[resolved.filePath], platform);
  }
  return resolved;
};

if (process.env.IMSG_DEV_DATA) {
  if (process.env.IMSG_DEV_DATA !== "real") {
    throw new Error(`Unsupported IMSG_DEV_DATA mode: ${process.env.IMSG_DEV_DATA}`);
  }
  const upstreamUrl = process.env.IMSG_DEV_UPSTREAM_URL;
  if (!upstreamUrl) throw new Error("IMSG_DEV_UPSTREAM_URL is required for real-data development");
  const enhanceMiddleware = config.server.enhanceMiddleware;
  config.server.enhanceMiddleware = (middleware, metroServer) => {
    const enhanced = enhanceMiddleware(middleware, metroServer);
    if (typeof enhanced !== "function") {
      throw new Error("Metro enhanceMiddleware returned a non-callable server");
    }
    return createDevRealDataMiddleware(enhanced, upstreamUrl);
  };
}

module.exports = config;
