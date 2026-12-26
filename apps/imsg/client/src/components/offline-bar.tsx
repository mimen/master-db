import Ionicons from "@expo/vector-icons/Ionicons";
import { StyleSheet, Text, View } from "react-native";
import { useTheme } from "@/hooks/use-theme";

interface OfflineBarProps {
  offline: boolean;
  /** Connected, but what is on screen is older than what the server has. Messages send as usual. */
  behind: boolean;
  empty: boolean;
}

/** Mounted empty, and one line for both, so a screen reader announces the text once when it arrives and once when it changes. */
export function OfflineBar({ offline, behind, empty }: OfflineBarProps): React.JSX.Element {
  const theme = useTheme();
  return (
    <View role="status" aria-live="polite">
      {(offline || behind) && (
        <View testID="offline-bar" style={[styles.bar, { backgroundColor: theme.backgroundElement }]}>
          <Ionicons aria-hidden name={offline ? "cloud-offline-outline" : "cloud-download-outline"} size={13} color={theme.textSecondary} />
          <Text style={[styles.text, { color: theme.textSecondary }]}>
            {!offline ? "Catching up. Newer messages may be missing." : empty ? "Offline. Reconnecting…" : "Offline. Messages send when you reconnect."}
          </Text>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { alignItems: "center", borderRadius: 8, flexDirection: "row", gap: 6, marginHorizontal: 4, marginVertical: 6, paddingHorizontal: 10, paddingVertical: 5 },
  text: { flex: 1, fontSize: 12, minWidth: 0 },
});
