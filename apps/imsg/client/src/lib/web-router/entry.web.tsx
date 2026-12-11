import "@expo/metro-runtime";
import { AppRegistry } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { installAsyncRequire } from "./async-require.web";

installAsyncRequire();

// Loaded after __loadBundleAsync is installed so module-level lazy-surface preloads resolve chunks.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const RootLayout = (require("../../app/_layout") as { default: React.ComponentType }).default;

function WebApp() {
  return (
    <SafeAreaProvider>
      <RootLayout />
    </SafeAreaProvider>
  );
}

AppRegistry.registerComponent("main", () => WebApp);
const rootTag = document.getElementById("root");
if (rootTag) {
  AppRegistry.runApplication("main", { rootTag });
}
