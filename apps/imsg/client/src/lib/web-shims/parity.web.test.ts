import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import ts from "typescript";

const CLIENT_ROOT = join(import.meta.dir, "../../..");
const METRO_CONFIG_PATH = join(CLIENT_ROOT, "metro.config.js");
const CLIENT_SRC_DIR = join(CLIENT_ROOT, "src");

const SCRIPT_EXT_RE = /\.(tsx|ts|jsx|js)$/;
const IGNORED_FILE_RE = /\.(test|spec|native|ios|android)\.(tsx|ts|jsx|js)$/;
const WEB_FILE_RE = /\.web\.(tsx|ts|jsx|js)$/;
const RESOLVE_EXTS = [".ts", ".tsx", ".web.ts", ".web.tsx", ".js", ".jsx"];

interface ShimmedUsage {
  readonly pkg: string;
  readonly symbol: string;
  readonly form: "default" | "named" | "namespace" | "re-export" | "dynamic-import";
}

function toPosix(filePath: string): string {
  return sep === "/" ? filePath : filePath.split(sep).join("/");
}

function scriptKindFor(filePath: string): ts.ScriptKind {
  if (filePath.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (filePath.endsWith(".jsx")) return ts.ScriptKind.JSX;
  if (filePath.endsWith(".js") || filePath.endsWith(".mjs") || filePath.endsWith(".cjs")) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

function readWebShimsFromMetroConfig(metroConfigPath: string, clientRoot: string): Record<string, string> {
  const source = readFileSync(metroConfigPath, "utf8");
  const sf = ts.createSourceFile(metroConfigPath, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  let result: Record<string, string> | null = null;

  function resolveShimExpr(expr: ts.Expression): string {
    if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) {
      return resolve(clientRoot, expr.text);
    }
    if (
      ts.isCallExpression(expr)
      && ts.isPropertyAccessExpression(expr.expression)
      && ts.isIdentifier(expr.expression.expression)
      && expr.expression.expression.text === "path"
      && (expr.expression.name.text === "resolve" || expr.expression.name.text === "join")
      && expr.arguments.length >= 2
      && ts.isIdentifier(expr.arguments[0]!)
      && expr.arguments[0]!.text === "__dirname"
    ) {
      const parts: string[] = [];
      for (let i = 1; i < expr.arguments.length; i++) {
        const arg = expr.arguments[i]!;
        if (!ts.isStringLiteral(arg) && !ts.isNoSubstitutionTemplateLiteral(arg)) {
          throw new Error(`Unsupported dynamic path segment in webShims: ${arg.getText(sf)}`);
        }
        parts.push(arg.text);
      }
      return resolve(clientRoot, ...parts);
    }
    throw new Error(`Unsupported webShims value expression: ${expr.getText(sf)}`);
  }

  function visit(node: ts.Node): void {
    if (
      ts.isVariableDeclaration(node)
      && ts.isIdentifier(node.name)
      && node.name.text === "webShims"
      && node.initializer
      && ts.isObjectLiteralExpression(node.initializer)
    ) {
      const shims: Record<string, string> = {};
      for (const prop of node.initializer.properties) {
        if (!ts.isPropertyAssignment(prop)) continue;
        const name = prop.name;
        if (!ts.isStringLiteral(name) && !ts.isIdentifier(name) && !ts.isNoSubstitutionTemplateLiteral(name)) {
          throw new Error(`Unsupported webShims key: ${name.getText(sf)}`);
        }
        shims[name.text] = resolveShimExpr(prop.initializer);
      }
      result = shims;
      return;
    }
    ts.forEachChild(node, visit);
  }

  visit(sf);
  if (!result) {
    throw new Error(`Could not find webShims object in ${metroConfigPath}`);
  }
  return result;
}

function collectBindingNames(name: ts.BindingName, out: Set<string>): void {
  if (ts.isIdentifier(name)) {
    out.add(name.text);
    return;
  }
  if (ts.isObjectBindingPattern(name) || ts.isArrayBindingPattern(name)) {
    for (const el of name.elements) {
      if (ts.isBindingElement(el)) {
        collectBindingNames(el.name, out);
      }
    }
  }
}

function resolveRelativeModule(fromFile: string, specifier: string): string | null {
  if (!specifier.startsWith(".")) return null;
  const base = resolve(dirname(fromFile), specifier);
  if (existsSync(base) && SCRIPT_EXT_RE.test(base)) return base;
  for (const ext of RESOLVE_EXTS) {
    if (existsSync(`${base}${ext}`)) return `${base}${ext}`;
  }
  for (const ext of RESOLVE_EXTS) {
    const indexCandidate = join(base, `index${ext}`);
    if (existsSync(indexCandidate)) return indexCandidate;
  }
  return null;
}

function extractRuntimeExportsFromSource(
  source: string,
  filePath: string,
  resolveReExport?: (specifier: string) => ReadonlySet<string>,
): Set<string> {
  const sf = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true, scriptKindFor(filePath));
  const exports = new Set<string>();
  const localTypes = new Set<string>();
  const localValues = new Set<string>();

  for (const stmt of sf.statements) {
    if (ts.isInterfaceDeclaration(stmt) || ts.isTypeAliasDeclaration(stmt)) {
      localTypes.add(stmt.name.text);
    } else if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        collectBindingNames(decl.name, localValues);
      }
    } else if ((ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt) || ts.isEnumDeclaration(stmt)) && stmt.name) {
      localValues.add(stmt.name.text);
    } else if (ts.isImportDeclaration(stmt) && stmt.importClause && !stmt.importClause.isTypeOnly) {
      if (stmt.importClause.name) localValues.add(stmt.importClause.name.text);
      if (stmt.importClause.namedBindings) {
        if (ts.isNamespaceImport(stmt.importClause.namedBindings)) {
          localValues.add(stmt.importClause.namedBindings.name.text);
        } else {
          for (const el of stmt.importClause.namedBindings.elements) {
            if (!el.isTypeOnly) localValues.add(el.name.text);
          }
        }
      }
    }
  }

  for (const stmt of sf.statements) {
    const modifiers = ts.canHaveModifiers(stmt) ? ts.getModifiers(stmt) : undefined;
    const isExported = modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) ?? false;
    const isDefault = modifiers?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword) ?? false;
    const isAmbient = modifiers?.some((m) => m.kind === ts.SyntaxKind.DeclareKeyword) ?? false;

    if (ts.isExportAssignment(stmt)) {
      if (!stmt.isExportEquals) exports.add("default");
      continue;
    }

    if (ts.isExportDeclaration(stmt)) {
      if (stmt.isTypeOnly) continue;
      if (stmt.exportClause) {
        if (ts.isNamedExports(stmt.exportClause)) {
          for (const el of stmt.exportClause.elements) {
            if (el.isTypeOnly) continue;
            const localName = el.propertyName ? el.propertyName.text : el.name.text;
            if (!stmt.moduleSpecifier && localTypes.has(localName) && !localValues.has(localName)) {
              continue;
            }
            exports.add(el.name.text);
          }
        } else if (ts.isNamespaceExport(stmt.exportClause)) {
          exports.add(stmt.exportClause.name.text);
        }
      } else if (stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier) && resolveReExport) {
        for (const name of resolveReExport(stmt.moduleSpecifier.text)) {
          if (name !== "default") exports.add(name);
        }
      }
      continue;
    }

    if (!isExported || isAmbient) continue;

    if (isDefault) {
      exports.add("default");
      if ((ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt)) && stmt.name) {
        localValues.add(stmt.name.text);
      }
      continue;
    }

    if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        collectBindingNames(decl.name, exports);
      }
    } else if ((ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt) || ts.isEnumDeclaration(stmt)) && stmt.name) {
      exports.add(stmt.name.text);
    }
  }

  return exports;
}

function extractRuntimeExportsFromFile(filePath: string, visited = new Set<string>()): Set<string> {
  const canonical = resolve(filePath);
  if (visited.has(canonical)) return new Set();
  visited.add(canonical);

  const source = readFileSync(canonical, "utf8");
  return extractRuntimeExportsFromSource(source, canonical, (specifier) => {
    const target = resolveRelativeModule(canonical, specifier);
    return target ? extractRuntimeExportsFromFile(target, visited) : new Set();
  });
}

function isInsideTypeNode(node: ts.Node): boolean {
  let current: ts.Node | undefined = node.parent;
  while (current) {
    if (ts.isTypeNode(current)) return true;
    current = current.parent;
  }
  return false;
}

function extractShimmedUsages(
  source: string,
  filePath: string,
  shimmedPackages: ReadonlySet<string>,
): ShimmedUsage[] {
  const sf = ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, true, scriptKindFor(filePath));
  const usages: ShimmedUsage[] = [];
  const namespaceImports = new Map<string, string>();

  function collectDestructuredProps(pattern: ts.ObjectBindingPattern, pkg: string, form: ShimmedUsage["form"]): void {
    for (const el of pattern.elements) {
      if (el.dotDotDotToken) continue;
      if (el.propertyName) {
        if (ts.isIdentifier(el.propertyName) || ts.isStringLiteral(el.propertyName) || ts.isNoSubstitutionTemplateLiteral(el.propertyName)) {
          usages.push({ pkg, symbol: el.propertyName.text, form });
        }
      } else if (ts.isIdentifier(el.name)) {
        usages.push({ pkg, symbol: el.name.text, form });
      }
    }
  }

  function visitImportsAndExports(node: ts.Node): void {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const pkg = node.moduleSpecifier.text;
      const clause = node.importClause;
      if (shimmedPackages.has(pkg) && clause && !clause.isTypeOnly) {
        if (clause.name) {
          usages.push({ pkg, symbol: "default", form: "default" });
        }
        if (clause.namedBindings) {
          if (ts.isNamespaceImport(clause.namedBindings)) {
            namespaceImports.set(clause.namedBindings.name.text, pkg);
          } else if (ts.isNamedImports(clause.namedBindings)) {
            for (const el of clause.namedBindings.elements) {
              if (el.isTypeOnly) continue;
              const symbol = el.propertyName ? el.propertyName.text : el.name.text;
              usages.push({ pkg, symbol, form: "named" });
            }
          }
        }
      }
    } else if (
      ts.isExportDeclaration(node)
      && !node.isTypeOnly
      && node.moduleSpecifier
      && ts.isStringLiteral(node.moduleSpecifier)
      && node.exportClause
      && ts.isNamedExports(node.exportClause)
    ) {
      const pkg = node.moduleSpecifier.text;
      if (shimmedPackages.has(pkg)) {
        for (const el of node.exportClause.elements) {
          if (el.isTypeOnly) continue;
          const symbol = el.propertyName ? el.propertyName.text : el.name.text;
          usages.push({ pkg, symbol, form: "re-export" });
        }
      }
    } else if (
      ts.isVariableDeclaration(node)
      && ts.isObjectBindingPattern(node.name)
      && node.initializer
    ) {
      const awaited = ts.isAwaitExpression(node.initializer) ? node.initializer.expression : node.initializer;
      if (
        ts.isCallExpression(awaited)
        && awaited.expression.kind === ts.SyntaxKind.ImportKeyword
        && awaited.arguments.length === 1
        && ts.isStringLiteral(awaited.arguments[0]!)
        && shimmedPackages.has(awaited.arguments[0]!.text)
      ) {
        collectDestructuredProps(node.name, awaited.arguments[0]!.text, "dynamic-import");
      }
    }
    ts.forEachChild(node, visitImportsAndExports);
  }

  visitImportsAndExports(sf);

  if (namespaceImports.size > 0) {
    function visitNamespaceUsages(node: ts.Node): void {
      if (
        ts.isPropertyAccessExpression(node)
        && ts.isIdentifier(node.expression)
        && namespaceImports.has(node.expression.text)
        && !isInsideTypeNode(node)
      ) {
        usages.push({
          pkg: namespaceImports.get(node.expression.text)!,
          symbol: node.name.text,
          form: "namespace",
        });
      } else if (
        ts.isElementAccessExpression(node)
        && ts.isIdentifier(node.expression)
        && namespaceImports.has(node.expression.text)
        && (ts.isStringLiteral(node.argumentExpression) || ts.isNoSubstitutionTemplateLiteral(node.argumentExpression))
        && !isInsideTypeNode(node)
      ) {
        usages.push({
          pkg: namespaceImports.get(node.expression.text)!,
          symbol: node.argumentExpression.text,
          form: "namespace",
        });
      } else if (
        ts.isVariableDeclaration(node)
        && ts.isObjectBindingPattern(node.name)
        && node.initializer
        && ts.isIdentifier(node.initializer)
        && namespaceImports.has(node.initializer.text)
      ) {
        collectDestructuredProps(node.name, namespaceImports.get(node.initializer.text)!, "namespace");
      }
      ts.forEachChild(node, visitNamespaceUsages);
    }

    visitNamespaceUsages(sf);
  }

  return usages;
}

function walkWebReachableFiles(srcDir: string, shimFiles: ReadonlySet<string>): string[] {
  const allScripts: string[] = [];

  function walk(dir: string): void {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!entry.isFile()) continue;
      if (!SCRIPT_EXT_RE.test(entry.name) || entry.name.endsWith(".d.ts")) continue;
      allScripts.push(full);
    }
  }

  walk(srcDir);
  const allScriptSet = new Set(allScripts);

  return allScripts.filter((file) => {
    if (IGNORED_FILE_RE.test(file)) return false;
    if (shimFiles.has(resolve(file))) return false;
    const rel = toPosix(relative(srcDir, file));
    if (rel.startsWith("lib/web-shims/") || rel.startsWith("lib/web-router/")) return false;
    // Skip files shadowed by a .web.* sibling since Metro resolves .web.* on web.
    if (!WEB_FILE_RE.test(file)) {
      const base = file.replace(SCRIPT_EXT_RE, "");
      if ([".ts", ".tsx", ".js", ".jsx"].some((ext) => allScriptSet.has(`${base}.web${ext}`))) {
        return false;
      }
    }
    return true;
  });
}

describe("web-shim export parity", () => {
  const webShims = readWebShimsFromMetroConfig(METRO_CONFIG_PATH, CLIENT_ROOT);
  const shimmedPackages = new Set(Object.keys(webShims));

  test("every webShims entry in metro.config.js resolves to an existing shim file", () => {
    expect(shimmedPackages.size).toBeGreaterThan(0);
    const missingFiles = Object.entries(webShims)
      .filter(([, shimPath]) => !existsSync(shimPath))
      .map(([pkg, shimPath]) => `${pkg} -> ${toPosix(relative(CLIENT_ROOT, shimPath))}`);
    expect(missingFiles).toEqual([]);
  });

  test("every runtime import from a shimmed package in web-reachable client src/ is exported by its shim", () => {
    const exportsByPkg = new Map<string, Set<string>>();
    for (const [pkg, shimPath] of Object.entries(webShims)) {
      exportsByPkg.set(pkg, extractRuntimeExportsFromFile(shimPath));
    }

    const shimFiles = new Set(Object.values(webShims).map((p) => resolve(p)));
    const webFiles = walkWebReachableFiles(CLIENT_SRC_DIR, shimFiles);
    expect(webFiles.length).toBeGreaterThan(0);

    const missing: string[] = [];
    let checkedUsages = 0;

    for (const file of webFiles) {
      const source = readFileSync(file, "utf8");
      const usages = extractShimmedUsages(source, file, shimmedPackages);
      for (const usage of usages) {
        checkedUsages += 1;
        const exported = exportsByPkg.get(usage.pkg)!;
        if (!exported.has(usage.symbol)) {
          const fileRel = toPosix(relative(CLIENT_ROOT, file));
          const shimRel = toPosix(relative(CLIENT_ROOT, webShims[usage.pkg]!));
          missing.push(`${fileRel}: missing ${usage.form} export "${usage.symbol}" from "${usage.pkg}" (shim: ${shimRel})`);
        }
      }
    }

    expect(checkedUsages).toBeGreaterThan(0);
    expect(missing).toEqual([]);
  });

  test("detects missing named, default, namespace, and re-exported imports while ignoring type-only imports", () => {
    const shimSource = `
      export type OnlyAType = { ok: boolean };
      export interface OnlyAnInterface { id: string }
      export function presentFn(): void {}
      const aliased = 1;
      export { aliased as presentAlias };
    `;
    const consumerSource = `
      import type { MissingTypeOnly } from "fake-pkg";
      import DefaultMissing, {
        type OnlyAType,
        type MissingInlineType,
        presentFn,
        presentAlias as localAlias,
        missingNamed,
        OnlyAnInterface,
      } from "fake-pkg";
      import * as FakeNs from "fake-pkg";
      export { missingReExport } from "fake-pkg";
      export type { MissingTypeReExport } from "fake-pkg";

      type CheckTypeQuery = typeof FakeNs.onlyInTypeQuery;
      const { missingDestructured } = FakeNs;
      FakeNs.presentFn();
      FakeNs.missingNsProp();
      void [DefaultMissing, presentFn, localAlias, missingNamed, OnlyAnInterface, missingDestructured];
      export type KeepTypes = MissingTypeOnly | OnlyAType | MissingInlineType | CheckTypeQuery;
    `;

    const exports = extractRuntimeExportsFromSource(shimSource, "fake-shim.ts");
    const usages = extractShimmedUsages(consumerSource, "consumer.ts", new Set(["fake-pkg"]));
    const missing = usages
      .filter((u) => !exports.has(u.symbol))
      .map((u) => `${u.form}:${u.symbol}`)
      .sort();

    expect(missing).toEqual([
      "default:default",
      "named:OnlyAnInterface",
      "named:missingNamed",
      "namespace:missingDestructured",
      "namespace:missingNsProp",
      "re-export:missingReExport",
    ]);
  });
});
