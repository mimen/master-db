import type { api as convexApi } from "@convex-api";
import { platformBadge } from "@shared/platform-profile";
import type { AccountId } from "@shared/types";
import { anyApi } from "convex/server";
import type { JSX } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { SourceIcon } from "@/components/service-label";
import { Radius, Space, Weight } from "@/constants/theme";
import { useColorScheme } from "@/hooks/use-color-scheme";
import { useTheme } from "@/hooks/use-theme";
import { useMinuteClock } from "@/lib/clock";
import { openExternalUrl } from "@/lib/external-link";
import { convexClient } from "@/lib/identity";
import { mailAccountIssue, type MailHealthAccount, type MailHealthIssue } from "@/lib/mail-health";
import { useRouteStatus } from "@/lib/presence-api";
import { showToast } from "@/lib/toast";

const googleAuthApi = anyApi.comma.googleAuth as unknown as typeof convexApi.comma.googleAuth;
const GMAIL_BADGE = platformBadge({ platform: "gmail", service: "Gmail" });

/**
 * Visible warning on the Mail screen whenever a connected Gmail mailbox needs reconnect
 * or has stopped syncing. Renders nothing when every mailbox is healthy.
 */
export function MailHealthBanner({
  accounts,
  wide,
}: {
  readonly accounts: readonly MailHealthAccount[] | undefined;
  readonly wide: boolean;
}): JSX.Element | null {
  const theme = useTheme();
  const dark = useColorScheme() === "dark";
  const now = useMinuteClock();

  const workspace = accounts?.find((account) => account.platform === "gmail" && account.gmailApp !== "personal");
  const personal = accounts?.find((account) => account.platform === "gmail" && account.gmailApp === "personal");

  // Fixed two-slot hook order: Comma connects at most one workspace and one personal Gmail mailbox.
  const workspaceStatus = useRouteStatus(
    workspace?.connected ? { platform: "gmail", accountId: workspace._id as AccountId } : null,
  );
  const personalStatus = useRouteStatus(
    personal?.connected ? { platform: "gmail", accountId: personal._id as AccountId } : null,
  );

  const issues = [
    mailAccountIssue(workspace, workspaceStatus, now),
    mailAccountIssue(personal, personalStatus, now),
  ].filter((issue): issue is MailHealthIssue => issue !== null);

  if (issues.length === 0) return null;

  const reconnect = (issue: MailHealthIssue): void => {
    const start = issue.gmailApp === "personal"
      ? convexClient.action(googleAuthApi.startGmailConnect, { app: "personal" })
      : convexClient.action(googleAuthApi.startGmailConnect, {});
    void start.then(
      (url) => openExternalUrl(url),
      () => showToast(`Couldn't start reconnecting ${issue.name}. Try again.`),
    );
  };

  return (
    <View
      testID="mail-health-banner"
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
      style={[styles.stack, wide ? styles.stackWide : styles.stackPhone]}
    >
      {issues.map((issue) => {
        const isError = issue.severity === "error";
        const tone = isError ? theme.destructive : theme.warning;
        const backgroundColor = isError
          ? (dark ? "rgba(255, 107, 94, 0.13)" : "rgba(196, 38, 27, 0.075)")
          : (dark ? "rgba(255, 159, 10, 0.13)" : "rgba(201, 52, 0, 0.075)");
        const borderColor = isError
          ? (dark ? "rgba(255, 107, 94, 0.24)" : "rgba(196, 38, 27, 0.16)")
          : (dark ? "rgba(255, 159, 10, 0.24)" : "rgba(201, 52, 0, 0.16)");
        const buttonHover = isError
          ? (dark ? "rgba(255, 107, 94, 0.20)" : "rgba(196, 38, 27, 0.12)")
          : (dark ? "rgba(255, 159, 10, 0.20)" : "rgba(201, 52, 0, 0.12)");
        return (
          <View
            key={issue.accountId}
            testID={`mail-health-row-${issue.personal ? "personal" : "auf"}`}
            style={[styles.card, { backgroundColor, borderColor }]}
          >
            <View style={styles.iconWrap}>
              <SourceIcon badge={GMAIL_BADGE} personal={issue.personal} size={15} decorative />
            </View>
            <View style={styles.copy}>
              <Text numberOfLines={1} style={[styles.name, { color: theme.text }]}>{issue.name}</Text>
              <Text numberOfLines={1} style={[styles.status, { color: tone }]}>{issue.status}</Text>
            </View>
            {issue.canReconnect ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Reconnect ${issue.name}`}
                onPress={() => reconnect(issue)}
                style={({ hovered, pressed }: { hovered?: boolean; pressed: boolean }) => [
                  styles.action,
                  { borderColor },
                  (hovered || pressed) && { backgroundColor: buttonHover },
                ]}
              >
                <Text style={[styles.actionText, { color: tone }]}>Reconnect</Text>
              </Pressable>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  stack: {
    gap: Space.sm,
  },
  stackWide: {
    paddingHorizontal: Space.md,
    paddingTop: Space.md,
    paddingBottom: Space.md,
  },
  stackPhone: {
    paddingHorizontal: Space.gutter,
    paddingTop: Space.md,
    paddingBottom: Space.md,
  },
  card: {
    flexDirection: "row",
    alignItems: "center",
    gap: Space.md,
    paddingHorizontal: Space.lg,
    paddingVertical: Space.md,
    borderRadius: Radius.md,
    borderWidth: StyleSheet.hairlineWidth,
  },
  iconWrap: {
    width: 20,
    alignItems: "center",
    justifyContent: "center",
  },
  copy: {
    flex: 1,
    minWidth: 0,
    gap: 1,
  },
  name: {
    fontSize: 13,
    lineHeight: 17,
    fontWeight: Weight.semibold,
  },
  status: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: Weight.regular,
    fontVariant: ["tabular-nums"],
  },
  action: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: Radius.sm,
    borderWidth: StyleSheet.hairlineWidth,
    flexShrink: 0,
  },
  actionText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: Weight.semibold,
  },
});
