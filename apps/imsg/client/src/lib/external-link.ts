import { Linking } from "react-native";
import { openExternalUrlWith } from "./external-link-policy";

/**
 * Open an allowed external URL outside the app. In the Tauri desktop shell,
 * `Linking.openURL` bottoms out in a `window.open` the WebView swallows, so
 * external links must route through the shell's opener first without falling
 * back if the shell rejects the URL.
 */
export const openExternalUrl = (url: string): Promise<void> => openExternalUrlWith(url, (target) => Linking.openURL(target));
