import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const IMSG_DIR = resolve(import.meta.dir, "..");
const PLUGIN_PATH = resolve(import.meta.dir, "device-copy-reads.js");

function runOxlint(filePath: string, configPath: string) {
  const proc = Bun.spawnSync(["bunx", "oxlint", "-c", configPath, filePath], {
    cwd: IMSG_DIR,
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    exitCode: proc.exitCode,
    output: new TextDecoder().decode(proc.stdout) + new TextDecoder().decode(proc.stderr),
  };
}

describe("device-copy-reads oxlint rule", () => {
  test("fails on disallowed screen reads and passes on clean screen code", () => {
    const dir = mkdtempSync(join(tmpdir(), "comma-oxlint-reads-"));
    try {
      const configPath = join(dir, ".oxlintrc.json");
      writeFileSync(
        configPath,
        JSON.stringify({
          jsPlugins: [PLUGIN_PATH],
          rules: { "device-copy-reads/no-direct-convex-reads": "error" },
        }),
      );

      const screenDir = join(dir, "client/src/components");
      mkdirSync(screenDir, { recursive: true });

      const badScreen = join(screenDir, "bad-screen.tsx");
      writeFileSync(
        badScreen,
        `import { useQuery } from "convex/react";
import { commaApi } from "@/lib/convex-api";
import { messageWindow } from "@/lib/history-api";
export function BadScreen({ id }: { id: string }) {
  const a = useQuery(commaApi.listConversations, {});
  const b = useQuery(commaApi.listMessages, { conversationId: id });
  const c = useQuery(commaApi.getConversation, { conversationId: id });
  const d = useQuery(messageWindow, { conversationId: id, around: 1 });
  return [a, b, c, d];
}
`,
      );
      const badResult = runOxlint(badScreen, configPath);
      expect(badResult.exitCode).not.toBe(0);
      expect(badResult.output).toContain("commaApi.listConversations");
      expect(badResult.output).toContain("commaApi.listMessages");
      expect(badResult.output).toContain("commaApi.getConversation");
      expect(badResult.output).toContain("messageWindow");

      const cleanScreen = join(screenDir, "clean-screen.tsx");
      writeFileSync(
        cleanScreen,
        `import { useChatDirectory, useConversation } from "@/hooks/use-chat-directory";
import type { messageWindow } from "@/lib/history-api";
export type WindowRef = typeof messageWindow;
export function CleanScreen({ id }: { id: string }) {
  const chats = useChatDirectory();
  const conv = useConversation(id as never);
  return { chats, conv };
}
`,
      );
      const cleanResult = runOxlint(cleanScreen, configPath);
      expect(cleanResult.exitCode, cleanResult.output).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
