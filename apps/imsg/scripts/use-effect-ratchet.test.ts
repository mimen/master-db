/**
 * Deterministic ratchet on `useEffect` and `useLayoutEffect` calls in Comma (`apps/imsg/client/src`).
 *
 * Scans every non-test `.ts`/`.tsx` source file under `apps/imsg/client/src` via TypeScript's AST,
 * counting direct calls (`useEffect(...)`), namespace calls (`React.useEffect(...)`), and aliased
 * imports from `"react"`.
 *
 * Lower both the per-file ceiling and the total ceiling in every `[CUE]` PR. Files omitted from
 * `FILE_CEILINGS` have an implicit ceiling of 0, so eliminated effects cannot creep back in.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

export const CEILING_USE_EFFECT = 196;
export const CEILING_USE_LAYOUT_EFFECT = 8;

/**
 * Per-file ceiling table: `[useEffect, useLayoutEffect]`.
 * Every file absent from this table has ceiling `[0, 0]`.
 * Delete a file's entry once both counts reach 0.
 */
export const FILE_CEILINGS: Readonly<Record<string, readonly [useEffect: number, useLayoutEffect: number]>> = {
  "app/_layout.tsx": [1, 0],
  "app/agent.tsx": [1, 0],
  "components/agent/agent-input.tsx": [2, 0],
  "components/agent/agent-pane.tsx": [1, 0],
  "components/agent/agent-transcript.tsx": [3, 0],
  "components/agent/copy-button.tsx": [1, 0],
  "components/agent/question-card.tsx": [1, 0],
  "components/agent/use-live-follow.ts": [1, 0],
  "components/agent/use-pane-chat.ts": [2, 0],
  "components/bubble.tsx": [2, 0],
  "components/chat-info-content.tsx": [1, 0],
  "components/chat-row.tsx": [2, 0],
  "components/command-palette.tsx": [4, 0],
  "components/compose-sheet.tsx": [1, 0],
  "components/composer.tsx": [17, 0],
  "components/contacts-list-pane.tsx": [1, 0],
  "components/contacts-merge.tsx": [3, 0],
  "components/contacts-theme.tsx": [1, 0],
  "components/contacts-ui.tsx": [1, 0],
  "components/conversation-filters-panel.tsx": [1, 0],
  "components/conversation-list-pane.tsx": [11, 0],
  "components/conversations/use-conversation-list-keyboard.ts": [2, 0],
  "components/conversations/use-conversation-list-viewport.ts": [2, 0],
  "components/conversations/use-conversation-search.ts": [2, 0],
  "components/desktop-shell-provider.tsx": [8, 0],
  "components/desktop-split.tsx": [1, 0],
  "components/empty-state.tsx": [1, 0],
  "components/forward-content.tsx": [1, 0],
  "components/later-picker.tsx": [1, 0],
  "components/lazy-surfaces.tsx": [1, 0],
  "components/link-preview-card.tsx": [1, 0],
  "components/mail-workspace.tsx": [9, 0],
  "components/messages-workspace.tsx": [15, 0],
  "components/motion/blur-swap.tsx": [1, 1],
  "components/motion/collapse.tsx": [1, 0],
  "components/motion/liquid-tabs.tsx": [1, 0],
  "components/motion/morph-send-button.tsx": [3, 0],
  "components/motion/rolling-number.tsx": [2, 0],
  "components/new-chat-content.tsx": [3, 0],
  "components/overlay-shell.tsx": [1, 0],
  "components/palette/palette-list.tsx": [2, 0],
  "components/person-relationship.tsx": [1, 0],
  "components/release-update-banners.tsx": [1, 0],
  "components/schedule-editor.tsx": [1, 0],
  "components/search-content.tsx": [2, 0],
  "components/settings-content.tsx": [2, 0],
  "components/sidebar/sidebar-header.tsx": [1, 0],
  "components/state-strip.tsx": [1, 0],
  "components/suggestion-shelf.tsx": [5, 0],
  "components/tapback-tray.tsx": [3, 0],
  "components/thread-view.tsx": [12, 1],
  "components/today-header.tsx": [2, 0],
  "components/typing-indicator.tsx": [1, 0],
  "components/ui/dropdown.tsx": [4, 0],
  "hooks/use-agent-toasts.ts": [2, 0],
  "hooks/use-ai.ts": [1, 0],
  "hooks/use-airtable-search.ts": [1, 0],
  "hooks/use-chats.ts": [2, 0],
  "hooks/use-composer-draft.ts": [2, 0],
  "hooks/use-guest-lists.ts": [1, 0],
  "hooks/use-keyboard-height.ts": [1, 0],
  "hooks/use-message-window.ts": [2, 0],
  "hooks/use-messages.ts": [4, 0],
  "hooks/use-receive-sound.ts": [1, 0],
  "hooks/use-today.ts": [1, 0],
  "lib/app-badge.native.ts": [1, 0],
  "lib/app-badge.ts": [1, 0],
  "lib/convex-commands.ts": [1, 0],
  "lib/convex.fixture.ts": [2, 0],
  "lib/native-update.native.ts": [1, 0],
  "lib/pending-renames.ts": [1, 0],
  "lib/pending-scheduled.ts": [1, 0],
  "lib/pending-sends.ts": [1, 0],
  "lib/presence-api.ts": [1, 0],
  "lib/reanimated.web.tsx": [3, 3],
  "lib/toast.tsx": [4, 0],
  "lib/use-web-context-menu.ts": [1, 0],
  "lib/web-router/index.web.tsx": [3, 1],
  "lib/web-shims/audio.web.ts": [3, 0],
  "lib/web-shims/image.web.tsx": [0, 1],
  "lib/web-shims/safe-area.web.tsx": [0, 1],
  "lib/web-shims/video.web.tsx": [2, 0],
};

interface FileEffectCounts {
  useEffect: number[];
  useLayoutEffect: number[];
}

const CLIENT_SRC_ROOT = join(import.meta.dir, "../client/src");
const TEST_FILE_PATTERN = /(^|\/)__tests__\/|\.(test|spec)\.tsx?$/;

function collectSourceFiles(directory: string, out: string[] = []): string[] {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const fullPath = join(directory, entry.name);
    if (entry.isDirectory()) {
      collectSourceFiles(fullPath, out);
      continue;
    }
    if (!entry.isFile() || !/\.tsx?$/.test(entry.name) || entry.name.endsWith(".d.ts")) continue;
    const rel = relative(CLIENT_SRC_ROOT, fullPath).replaceAll("\\", "/");
    if (TEST_FILE_PATTERN.test(rel)) continue;
    out.push(rel);
  }
  return out;
}

export function countEffectsInSource(filePath: string, source: string): FileEffectCounts {
  const sf = ts.createSourceFile(
    filePath,
    source,
    ts.ScriptTarget.Latest,
    true,
    filePath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const useEffectNames = new Set<string>(["useEffect"]);
  const useLayoutEffectNames = new Set<string>(["useLayoutEffect"]);

  for (const statement of sf.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    if (!ts.isStringLiteral(statement.moduleSpecifier) || statement.moduleSpecifier.text !== "react") continue;
    const bindings = statement.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    for (const spec of bindings.elements) {
      const imported = spec.propertyName?.text ?? spec.name.text;
      if (imported === "useEffect") useEffectNames.add(spec.name.text);
      if (imported === "useLayoutEffect") useLayoutEffectNames.add(spec.name.text);
    }
  }

  const useEffect: number[] = [];
  const useLayoutEffect: number[] = [];

  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const expr = node.expression;
      const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
      if (ts.isIdentifier(expr)) {
        if (useEffectNames.has(expr.text)) useEffect.push(line);
        else if (useLayoutEffectNames.has(expr.text)) useLayoutEffect.push(line);
      } else if (ts.isPropertyAccessExpression(expr) && ts.isIdentifier(expr.name)) {
        if (expr.name.text === "useEffect") useEffect.push(line);
        else if (expr.name.text === "useLayoutEffect") useLayoutEffect.push(line);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);

  return { useEffect, useLayoutEffect };
}

describe("Comma client useEffect / useLayoutEffect ratchet", () => {
  const files = collectSourceFiles(CLIENT_SRC_ROOT).sort();
  const counts = new Map<string, FileEffectCounts>();
  let totalUseEffect = 0;
  let totalUseLayoutEffect = 0;

  for (const rel of files) {
    const measured = countEffectsInSource(rel, readFileSync(join(CLIENT_SRC_ROOT, rel), "utf8"));
    counts.set(rel, measured);
    totalUseEffect += measured.useEffect.length;
    totalUseLayoutEffect += measured.useLayoutEffect.length;
  }

  test("total ceilings match the sum of per-file ceilings", () => {
    let sumEffect = 0;
    let sumLayout = 0;
    for (const [file, [effectMax, layoutMax]] of Object.entries(FILE_CEILINGS)) {
      expect(effectMax + layoutMax, `${file} is at [0, 0] and should be removed from FILE_CEILINGS`).toBeGreaterThan(0);
      sumEffect += effectMax;
      sumLayout += layoutMax;
    }
    expect(sumEffect).toBe(CEILING_USE_EFFECT);
    expect(sumLayout).toBe(CEILING_USE_LAYOUT_EFFECT);
  });

  test("total useEffect and useLayoutEffect counts stay at or below ceiling", () => {
    expect(totalUseEffect).toBeLessThanOrEqual(CEILING_USE_EFFECT);
    expect(totalUseLayoutEffect).toBeLessThanOrEqual(CEILING_USE_LAYOUT_EFFECT);
  });

  test("no file exceeds its per-file effect ceiling", () => {
    const violations: string[] = [];
    for (const [file, measured] of counts) {
      const [maxEffect, maxLayout] = FILE_CEILINGS[file] ?? [0, 0];
      if (measured.useEffect.length > maxEffect) {
        violations.push(
          `${file}: useEffect ${measured.useEffect.length} > ceiling ${maxEffect} (lines ${measured.useEffect.join(", ")})`,
        );
      }
      if (measured.useLayoutEffect.length > maxLayout) {
        violations.push(
          `${file}: useLayoutEffect ${measured.useLayoutEffect.length} > ceiling ${maxLayout} (lines ${measured.useLayoutEffect.join(", ")})`,
        );
      }
    }
    expect(violations).toEqual([]);
  });

  test("detects aliased React effect imports", () => {
    const aliased = countEffectsInSource(
      "sample.tsx",
      `import React, { useEffect as fx, useLayoutEffect as lfx } from "react";
       export function C() { fx(() => {}, []); lfx(() => {}, []); React.useEffect(() => {}, []); return null; }`,
    );
    expect(aliased.useEffect.length).toBe(2);
    expect(aliased.useLayoutEffect.length).toBe(1);
  });
});
