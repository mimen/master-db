import "@expo/metro-runtime";
import { AppRegistry } from "react-native";
import { initialWindowMetrics, SafeAreaProvider } from "react-native-safe-area-context";

import { asyncRequireInstalled } from "./async-require.web";
import RootLayout from "../../app/_layout";

if (!asyncRequireInstalled) {
  throw new Error("Metro async chunk loader failed to initialize");
}

function WebApp() {
  return (
    <SafeAreaProvider initialMetrics={initialWindowMetrics}>
      <RootLayout />
    </SafeAreaProvider>
  );
}

AppRegistry.registerComponent("main", () => WebApp);
const rootTag = document.getElementById("root");
if (rootTag) {
  AppRegistry.runApplication("main", { rootTag });
}
