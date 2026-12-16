import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import ts from "typescript";

const CLIENT_ROOT = join(import.meta.dir, "../../..");
const APP_DIR = join(CLIENT_ROOT, "src/app");
const WEB_ROUTER_INDEX = join(import.meta.dir, "index.web.tsx");

const SCRIPT_EXT_RE = /\.(tsx|ts|jsx|js)$/;
const IGNORED_SUFFIX_RE = /\.(test|spec|native|ios|android)\.(tsx|ts|jsx|js)$/;
const WEB_PLATFORM_EXT_RE = /\.web\.(tsx|ts|jsx|js)$/;
const API_ROUTE_RE = /\+api\.(tsx|ts|jsx|js)$/;

interface DiscoveredAppRoutes {
  readonly routes: readonly string[];
  readonly groupLayouts: ReadonlySet<string>;
}

interface RouteParityResult {
  readonly missing: readonly string[];
  readonly stale: readonly string[];
}

function toPosix(filePath: string): string {
  return sep === "/" ? filePath : filePath.split(sep).join("/");
}

function discoverAppRoutes(appDir: string): DiscoveredAppRoutes {
  const routes = new Set<string>();
  const groupLayouts = new Set<string>();

  function walk(dir: string): void {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!entry.isFile()) continue;
      if (!SCRIPT_EXT_RE.test(entry.name)) continue;
      if (entry.name.endsWith(".d.ts")) continue;
      if (IGNORED_SUFFIX_RE.test(entry.name)) continue;
      if (API_ROUTE_RE.test(entry.name)) continue;

      const relDir = toPosix(relative(appDir, dir));
      const stem = entry.name
        .replace(WEB_PLATFORM_EXT_RE, "")
        .replace(SCRIPT_EXT_RE, "");

      if (stem === "_layout") {
        if (relDir !== "" && relDir.split("/").every((segment) => segment.startsWith("(") && segment.endsWith(")"))) {
          groupLayouts.add(relDir);
        }
        continue;
      }
      if (stem.startsWith("_") || stem.startsWith("+")) continue;

      routes.add(relDir ? `${relDir}/${stem}` : stem);
    }
  }

  walk(appDir);
  return {
    routes: [...routes].sort(),
    groupLayouts,
  };
}

function unwrapExpression(expr: ts.Expression): ts.Expression {
  let current = expr;
  while (
    ts.isAsExpression(current)
    || ts.isSatisfiesExpression(current)
    || ts.isParenthesizedExpression(current)
    || ts.isTypeAssertionExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

function extractObjectKeys(source: string, variableName: string): string[] {
  const sf = ts.createSourceFile("index.web.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let found: string[] | null = null;

  function visit(node: ts.Node): void {
    if (
      ts.isVariableDeclaration(node)
      && ts.isIdentifier(node.name)
      && node.name.text === variableName
      && node.initializer
    ) {
      const init = unwrapExpression(node.initializer);
      if (!ts.isObjectLiteralExpression(init)) {
        throw new Error(`${variableName} initializer is not an object literal`);
      }
      const keys: string[] = [];
      for (const prop of init.properties) {
        if (ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop) || ts.isMethodDeclaration(prop)) {
          const name = prop.name;
          if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name)) {
            keys.push(name.text);
          } else {
            throw new Error(`Unsupported computed key in ${variableName}: ${name.getText(sf)}`);
          }
        }
      }
      found = keys;
      return;
    }
    ts.forEachChild(node, visit);
  }

  visit(sf);
  if (!found) {
    throw new Error(`Could not find ${variableName} in web-router/index.web.tsx`);
  }
  return found;
}

function checkRouteParity(
  discovered: DiscoveredAppRoutes,
  stackRouteKeys: readonly string[],
  tabRouteKeys: readonly string[],
): RouteParityResult {
  const stackSet = new Set(stackRouteKeys);
  const tabSet = new Set(tabRouteKeys);
  const routeSet = new Set(discovered.routes);
  const missing: string[] = [];
  const stale: string[] = [];

  for (const route of discovered.routes) {
    if (route.startsWith("(tabs)/")) {
      const tabKey = route.slice("(tabs)/".length);
      const inTabs = stackSet.has("(tabs)") && tabSet.has(tabKey);
      if (!inTabs && !stackSet.has(route)) {
        missing.push(route);
      }
      continue;
    }
    const indexBase = route.endsWith("/index") ? route.slice(0, -"/index".length) : null;
    if (!stackSet.has(route) && !(indexBase !== null && stackSet.has(indexBase))) {
      missing.push(route);
    }
  }

  for (const key of stackRouteKeys) {
    if (discovered.groupLayouts.has(key)) continue;
    if (routeSet.has(key) || routeSet.has(`${key}/index`)) continue;
    stale.push(`STACK_ROUTES:${key}`);
  }

  for (const key of tabRouteKeys) {
    if (routeSet.has(`(tabs)/${key}`)) continue;
    stale.push(`TAB_ROUTES:${key}`);
  }

  return { missing, stale };
}

describe("web-router route parity", () => {
  const webRouterSource = readFileSync(WEB_ROUTER_INDEX, "utf8");
  const stackKeys = extractObjectKeys(webRouterSource, "STACK_ROUTES");
  const tabKeys = extractObjectKeys(webRouterSource, "TAB_ROUTES");

  test("every screen route in src/app/ is accounted for in STACK_ROUTES or TAB_ROUTES with no stale entries", () => {
    expect(stackKeys.length).toBeGreaterThan(0);
    expect(tabKeys.length).toBeGreaterThan(0);

    const discovered = discoverAppRoutes(APP_DIR);
    expect(discovered.routes.length).toBeGreaterThan(0);

    const parity = checkRouteParity(discovered, stackKeys, tabKeys);
    expect(parity.missing).toEqual([]);
    expect(parity.stale).toEqual([]);
  });

  test("fails when a new screen route file is missing from STACK_ROUTES or TAB_ROUTES", () => {
    const tempApp = mkdtempSync(join(tmpdir(), "comma-route-parity-"));
    try {
      mkdirSync(join(tempApp, "(tabs)"), { recursive: true });
      mkdirSync(join(tempApp, "c"), { recursive: true });
      mkdirSync(join(tempApp, "drafts"), { recursive: true });
      mkdirSync(join(tempApp, "(modal)"), { recursive: true });

      // Existing registered routes + non-route files that must be ignored
      writeFileSync(join(tempApp, "_layout.tsx"), "export default function Root() { return null; }\n");
      writeFileSync(join(tempApp, "(tabs)/_layout.tsx"), "export default function Tabs() { return null; }\n");
      writeFileSync(join(tempApp, "(tabs)/index.tsx"), "export default function Home() { return null; }\n");
      writeFileSync(join(tempApp, "c/[conversationId].tsx"), "export default function Conv() { return null; }\n");
      writeFileSync(join(tempApp, "search.test.ts"), "export {};\n");
      writeFileSync(join(tempApp, "native-only.native.tsx"), "export default function NativeOnly() { return null; }\n");
      writeFileSync(join(tempApp, "README.md"), "# not a route\n");
      writeFileSync(join(tempApp, ".DS_Store"), "");

      // Unregistered routes across flat, dynamic, group, web-specific, and tab segments
      writeFileSync(join(tempApp, "notifications.tsx"), "export default function Notifications() { return null; }\n");
      writeFileSync(join(tempApp, "drafts/[id].tsx"), "export default function Draft() { return null; }\n");
      writeFileSync(join(tempApp, "(modal)/composer.tsx"), "export default function Composer() { return null; }\n");
      writeFileSync(join(tempApp, "desktop-only.web.tsx"), "export default function DesktopOnly() { return null; }\n");
      writeFileSync(join(tempApp, "(tabs)/calls.tsx"), "export default function Calls() { return null; }\n");

      const discovered = discoverAppRoutes(tempApp);
      const parity = checkRouteParity(discovered, stackKeys, tabKeys);

      expect(parity.missing).toEqual([
        "(modal)/composer",
        "(tabs)/calls",
        "desktop-only",
        "drafts/[id]",
        "notifications",
      ]);
    } finally {
      rmSync(tempApp, { recursive: true, force: true });
    }
  });

  test("flags stale entries in STACK_ROUTES and TAB_ROUTES when a route file is removed", () => {
    const discovered = discoverAppRoutes(APP_DIR);
    const parity = checkRouteParity(
      discovered,
      [...stackKeys, "removed-screen"],
      [...tabKeys, "removed-tab"],
    );

    expect(parity.missing).toEqual([]);
    expect(parity.stale).toEqual([
      "STACK_ROUTES:removed-screen",
      "TAB_ROUTES:removed-tab",
    ]);
  });
});
