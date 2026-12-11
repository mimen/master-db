import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import ts from "typescript";

export type TargetSpec = {
  file: string;
  runner: "bun" | "vitest";
  cwd: string;
  fastArgs: () => string[];
  fullArgs: () => string[];
};

export type Mutant = {
  id: number;
  file: string;
  line: number;
  col: number;
  operator: string;
  start: number;
  end: number;
  original: string;
  replacement: string;
};

type MutantResult = {
  mutant: Mutant;
  status: "killed" | "timeout" | "survived";
  stage: "fast" | "full";
  durationMs: number;
};

const ROOT = resolve(fileURLToPath(new URL("../../..", import.meta.url)));

function matchingTestFiles(dir: string, prefix: string): string[] {
  const full = join(ROOT, dir);
  if (!existsSync(full)) return [];
  return readdirSync(full)
    .filter((name) => name.startsWith(prefix) && name.endsWith(".test.ts"))
    .sort()
    .map((name) => join(dir, name));
}

const TARGETS: TargetSpec[] = [
  {
    file: "apps/imsg/server/bridge/outbox.ts",
    runner: "bun",
    cwd: "apps/imsg",
    fastArgs: () => [
      "test",
      "--bail=1",
      "--timeout",
      "2500",
      ...matchingTestFiles("apps/imsg/server/bridge", "outbox").map((p) => p.replace(/^apps\/imsg\//, "")),
    ],
    fullArgs: () => ["test", "--bail=1", "--timeout", "3000", "server/bridge/"],
  },
  {
    file: "apps/imsg/server/bridge/reconcile.ts",
    runner: "bun",
    cwd: "apps/imsg",
    fastArgs: () => [
      "test",
      "--bail=1",
      "--timeout",
      "2500",
      ...matchingTestFiles("apps/imsg/server/bridge", "reconcile").map((p) => p.replace(/^apps\/imsg\//, "")),
    ],
    fullArgs: () => ["test", "--bail=1", "--timeout", "3000", "server/bridge/"],
  },
  {
    file: "apps/imsg/server/bridge/retry.ts",
    runner: "bun",
    cwd: "apps/imsg",
    fastArgs: () => [
      "test",
      "--bail=1",
      "--timeout",
      "2500",
      ...matchingTestFiles("apps/imsg/server/bridge", "retry").map((p) => p.replace(/^apps\/imsg\//, "")),
    ],
    fullArgs: () => ["test", "--bail=1", "--timeout", "3000", "server/bridge/"],
  },
  {
    file: "apps/imsg/server/bridge/unread.ts",
    runner: "bun",
    cwd: "apps/imsg",
    fastArgs: () => [
      "test",
      "--bail=1",
      "--timeout",
      "2500",
      ...matchingTestFiles("apps/imsg/server/bridge", "unread").map((p) => p.replace(/^apps\/imsg\//, "")),
    ],
    fullArgs: () => ["test", "--bail=1", "--timeout", "3000", "server/bridge/"],
  },
  {
    file: "convex/identity/canonicalReconciliation.ts",
    runner: "vitest",
    cwd: ".",
    fastArgs: () => [
      "vitest",
      "run",
      "--bail=1",
      ...new Set([
        ...matchingTestFiles("convex/identity", "canonical"),
        ...matchingTestFiles("convex/identity", "cleanupPlan"),
        ...matchingTestFiles("convex/identity", "reconcileBatch"),
        ...matchingTestFiles("convex/identity", "sourceState"),
      ]),
    ],
    fullArgs: () => ["vitest", "run", "--bail=1", "convex/identity/"],
  },
];

function isInsideConsoleCall(node: ts.Node): boolean {
  let cur: ts.Node | undefined = node.parent;
  while (cur) {
    if (
      ts.isCallExpression(cur) &&
      ts.isPropertyAccessExpression(cur.expression) &&
      ts.isIdentifier(cur.expression.expression) &&
      cur.expression.expression.text === "console"
    ) {
      return true;
    }
    cur = cur.parent;
  }
  return false;
}

function isInsideValidatorDef(node: ts.Node): boolean {
  let cur: ts.Node | undefined = node.parent;
  while (cur) {
    if (
      ts.isCallExpression(cur) &&
      ts.isPropertyAccessExpression(cur.expression) &&
      ts.isIdentifier(cur.expression.expression) &&
      cur.expression.expression.text === "v"
    ) {
      return true;
    }
    cur = cur.parent;
  }
  return false;
}

function isSetIntervalDelayArg(node: ts.Node): boolean {
  let cur: ts.Node | undefined = node;
  while (cur && cur.parent) {
    if (
      ts.isCallExpression(cur.parent) &&
      ts.isIdentifier(cur.parent.expression) &&
      cur.parent.expression.text === "setInterval" &&
      cur.parent.arguments.length >= 2 &&
      cur.parent.arguments[1] === cur
    ) {
      return true;
    }
    cur = cur.parent;
  }
  return false;
}

function isStringLike(node: ts.Node): boolean {
  return (
    ts.isStringLiteral(node) ||
    ts.isNoSubstitutionTemplateLiteral(node) ||
    ts.isTemplateExpression(node)
  );
}

function isLastStatementInBlock(node: ts.Node): boolean {
  const parent = node.parent;
  if (!ts.isBlock(parent)) return false;
  return parent.statements[parent.statements.length - 1] === node;
}

export function generateMutants(relFile: string, sourceText: string): Mutant[] {
  const sf = ts.createSourceFile(relFile, sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const mutants: Mutant[] = [];
  let nextId = 1;

  const add = (operator: string, start: number, end: number, replacement: string): void => {
    const original = sourceText.slice(start, end);
    if (original === replacement) return;
    const { line, character } = sf.getLineAndCharacterOfPosition(start);
    mutants.push({
      id: nextId++,
      file: relFile,
      line: line + 1,
      col: character + 1,
      operator,
      start,
      end,
      original,
      replacement,
    });
  };

  const addSqlMutants = (node: ts.NoSubstitutionTemplateLiteral | ts.StringLiteral): void => {
    const raw = node.getText(sf);
    if (!/\bSELECT\b/i.test(raw) || !/\bWHERE\b/i.test(raw)) return;
    const baseOffset = node.getStart(sf);
    const sqlRules: Array<{ regex: RegExp; op: string; replacements: (m: string) => string[] }> = [
      { regex: /= 0\b/g, op: "SqlEqLiteral", replacements: () => ["= 1"] },
      { regex: /= 1\b/g, op: "SqlEqLiteral", replacements: () => ["= 0"] },
      { regex: / > /g, op: "SqlCompare", replacements: () => [" >= ", " < "] },
      { regex: / OR /g, op: "SqlLogical", replacements: () => [" AND "] },
      { regex: / AND /g, op: "SqlLogical", replacements: () => [" OR "] },
      { regex: /\bMIN\(/g, op: "SqlAggregate", replacements: () => ["MAX("] },
      { regex: /\bMAX\(/g, op: "SqlAggregate", replacements: () => ["MIN("] },
      { regex: /\bCOUNT\(\*\)/g, op: "SqlAggregate", replacements: () => ["(COUNT(*) - 1)"] },
    ];
    for (const rule of sqlRules) {
      let match: RegExpExecArray | null;
      while ((match = rule.regex.exec(raw)) !== null) {
        const start = baseOffset + match.index;
        const end = start + match[0].length;
        for (const rep of rule.replacements(match[0])) {
          add(rule.op, start, end, rep);
        }
      }
    }
  };

  const visit = (node: ts.Node): void => {
    if (
      ts.isImportDeclaration(node) ||
      ts.isExportDeclaration(node) ||
      ts.isTypeAliasDeclaration(node) ||
      ts.isInterfaceDeclaration(node) ||
      ts.isTypeNode(node)
    ) {
      return;
    }
    if (isInsideConsoleCall(node) || isInsideValidatorDef(node) || isSetIntervalDelayArg(node)) {
      return;
    }

    if (ts.isNoSubstitutionTemplateLiteral(node) || ts.isStringLiteral(node)) {
      addSqlMutants(node);
    }

    if (ts.isBinaryExpression(node)) {
      const op = node.operatorToken;
      const opStart = op.getStart(sf);
      const opEnd = op.getEnd();
      switch (op.kind) {
        case ts.SyntaxKind.EqualsEqualsEqualsToken:
          add("Equality", opStart, opEnd, "!==");
          break;
        case ts.SyntaxKind.ExclamationEqualsEqualsToken:
          add("Equality", opStart, opEnd, "===");
          break;
        case ts.SyntaxKind.EqualsEqualsToken:
          add("Equality", opStart, opEnd, "!=");
          break;
        case ts.SyntaxKind.ExclamationEqualsToken:
          add("Equality", opStart, opEnd, "==");
          break;
        case ts.SyntaxKind.LessThanToken:
          add("RelationalBoundary", opStart, opEnd, "<=");
          add("RelationalFlip", opStart, opEnd, ">=");
          break;
        case ts.SyntaxKind.LessThanEqualsToken:
          add("RelationalBoundary", opStart, opEnd, "<");
          add("RelationalFlip", opStart, opEnd, ">");
          break;
        case ts.SyntaxKind.GreaterThanToken:
          add("RelationalBoundary", opStart, opEnd, ">=");
          add("RelationalFlip", opStart, opEnd, "<=");
          break;
        case ts.SyntaxKind.GreaterThanEqualsToken:
          add("RelationalBoundary", opStart, opEnd, ">");
          add("RelationalFlip", opStart, opEnd, "<");
          break;
        case ts.SyntaxKind.AmpersandAmpersandToken:
          add("Logical", opStart, opEnd, "||");
          break;
        case ts.SyntaxKind.BarBarToken:
          add("Logical", opStart, opEnd, "&&");
          break;
        case ts.SyntaxKind.QuestionQuestionToken:
          add("NullishCoalesce", opStart, opEnd, "&&");
          break;
        case ts.SyntaxKind.PlusToken:
          if (!isStringLike(node.left) && !isStringLike(node.right)) {
            add("Arithmetic", opStart, opEnd, "-");
          }
          break;
        case ts.SyntaxKind.MinusToken:
          add("Arithmetic", opStart, opEnd, "+");
          break;
        case ts.SyntaxKind.AsteriskToken:
          add("Arithmetic", opStart, opEnd, "/");
          break;
        case ts.SyntaxKind.SlashToken:
          add("Arithmetic", opStart, opEnd, "*");
          break;
        case ts.SyntaxKind.AsteriskAsteriskToken:
          add("Arithmetic", opStart, opEnd, "*");
          break;
        case ts.SyntaxKind.PlusEqualsToken:
          if (!isStringLike(node.right)) {
            add("ArithmeticAssign", opStart, opEnd, "-=");
          }
          break;
        case ts.SyntaxKind.MinusEqualsToken:
          add("ArithmeticAssign", opStart, opEnd, "+=");
          break;
        default:
          break;
      }
    } else if (ts.isPrefixUnaryExpression(node)) {
      if (node.operator === ts.SyntaxKind.ExclamationToken) {
        add("UnaryNegation", node.getStart(sf), node.getEnd(), `(${node.operand.getText(sf)})`);
      } else if (node.operator === ts.SyntaxKind.PlusPlusToken) {
        add("Update", node.getStart(sf), node.getStart(sf) + 2, "--");
      } else if (node.operator === ts.SyntaxKind.MinusMinusToken) {
        add("Update", node.getStart(sf), node.getStart(sf) + 2, "++");
      }
    } else if (ts.isPostfixUnaryExpression(node)) {
      const opStart = node.operand.getEnd();
      const opEnd = node.getEnd();
      if (node.operator === ts.SyntaxKind.PlusPlusToken) {
        add("Update", opStart, opEnd, "--");
      } else if (node.operator === ts.SyntaxKind.MinusMinusToken) {
        add("Update", opStart, opEnd, "++");
      }
    } else if (node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword) {
      // Skip bare boolean literals inside `if (true)` or object property names.
      if (!ts.isPropertyName(node)) {
        add("BooleanLiteral", node.getStart(sf), node.getEnd(), node.kind === ts.SyntaxKind.TrueKeyword ? "false" : "true");
      }
    } else if (ts.isIfStatement(node)) {
      const condStart = node.expression.getStart(sf);
      const condEnd = node.expression.getEnd();
      add("ConditionalTrue", condStart, condEnd, "true");
      add("ConditionalFalse", condStart, condEnd, "false");
    } else if (ts.isWhileStatement(node)) {
      const condStart = node.expression.getStart(sf);
      const condEnd = node.expression.getEnd();
      add("LoopFalse", condStart, condEnd, "false");
    } else if (ts.isConditionalExpression(node)) {
      const condStart = node.condition.getStart(sf);
      const condEnd = node.condition.getEnd();
      add("TernaryTrue", condStart, condEnd, "true");
      add("TernaryFalse", condStart, condEnd, "false");
    } else if (ts.isThrowStatement(node)) {
      add("RemoveThrow", node.getStart(sf), node.getEnd(), "{}");
    } else if (ts.isReturnStatement(node) && !node.expression && !isLastStatementInBlock(node)) {
      add("RemoveEarlyReturn", node.getStart(sf), node.getEnd(), "{}");
    } else if (ts.isContinueStatement(node)) {
      add("ContinueToBreak", node.getStart(sf), node.getEnd(), "break;");
    } else if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const method = node.expression.name;
      const obj = node.expression.expression;
      if (method.text === "some") {
        add("MethodSwap", method.getStart(sf), method.getEnd(), "every");
      } else if (method.text === "every") {
        add("MethodSwap", method.getStart(sf), method.getEnd(), "some");
      } else if (ts.isIdentifier(obj) && obj.text === "Math" && method.text === "min") {
        add("MathSwap", method.getStart(sf), method.getEnd(), "max");
      } else if (ts.isIdentifier(obj) && obj.text === "Math" && method.text === "max") {
        add("MathSwap", method.getStart(sf), method.getEnd(), "min");
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(sf);
  return mutants;
}

function runSuite(target: TargetSpec, args: string[], timeoutMs: number): "pass" | "fail" | "timeout" {
  const cmd = target.runner === "bun" ? "bun" : "bunx";
  const res = spawnSync(cmd, args, {
    cwd: join(ROOT, target.cwd),
    stdio: "pipe",
    timeout: timeoutMs,
    env: { ...process.env, NO_COLOR: "1" },
  });
  if (res.error && "code" in res.error && res.error.code === "ETIMEDOUT") {
    return "timeout";
  }
  if (res.signal === "SIGTERM" || res.signal === "SIGKILL") {
    return "timeout";
  }
  return res.status === 0 ? "pass" : "fail";
}

function runTarget(target: TargetSpec, showSurvivors: boolean): {
  file: string;
  total: number;
  killed: number;
  timeout: number;
  survived: number;
  results: MutantResult[];
  baselineError: boolean;
} {
  const absFile = join(ROOT, target.file);
  const original = readFileSync(absFile, "utf8");
  const mutants = generateMutants(target.file, original);
  const fastArgs = target.fastArgs();
  const fullArgs = target.fullArgs();
  const fastTimeout = target.runner === "bun" ? 4_000 : 12_000;
  const fullTimeout = target.runner === "bun" ? 10_000 : 20_000;

  // Verify clean baseline passes before mutating.
  const baseFast = runSuite(target, fastArgs, fastTimeout * 2);
  if (baseFast !== "pass") {
    console.error(`ERROR: baseline fast tests failed for ${target.file} (${baseFast})`);
    return { file: target.file, total: mutants.length, killed: 0, timeout: 0, survived: mutants.length, results: [], baselineError: true };
  }

  let restored = true;
  const restore = (): void => {
    if (!restored) {
      writeFileSync(absFile, original, "utf8");
      restored = true;
    }
  };
  const onSignal = (): void => {
    restore();
    process.exit(130);
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);

  const results: MutantResult[] = [];
  try {
    for (const mutant of mutants) {
      const mutated = original.slice(0, mutant.start) + mutant.replacement + original.slice(mutant.end);
      const t0 = performance.now();
      restored = false;
      writeFileSync(absFile, mutated, "utf8");
      let outcome = runSuite(target, fastArgs, fastTimeout);
      let stage: "fast" | "full" = "fast";
      if (outcome === "pass") {
        stage = "full";
        outcome = runSuite(target, fullArgs, fullTimeout);
      }
      restore();
      const durationMs = Math.round(performance.now() - t0);
      const status = outcome === "fail" ? "killed" : outcome === "timeout" ? "timeout" : "survived";
      results.push({ mutant, status, stage, durationMs });
    }
  } finally {
    restore();
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
  }

  const killed = results.filter((r) => r.status === "killed").length;
  const timeout = results.filter((r) => r.status === "timeout").length;
  const survived = results.filter((r) => r.status === "survived").length;
  const rate = mutants.length > 0 ? (((killed + timeout) / mutants.length) * 100).toFixed(2) : "0.00";
  console.log(
    `file=${target.file} total=${mutants.length} killed=${killed} timeout=${timeout} survived=${survived} killRate=${rate}%`,
  );
  if (showSurvivors) {
    for (const r of results) {
      if (r.status === "survived") {
        const snippet = r.mutant.original.replace(/\s+/g, " ").slice(0, 60);
        const rep = r.mutant.replacement.replace(/\s+/g, " ").slice(0, 40);
        console.log(`  SURVIVED #${r.mutant.id} ${basename(dirname(target.file))}/${basename(target.file)}:${r.mutant.line}:${r.mutant.col} [${r.mutant.operator}] ${snippet} -> ${rep}`);
      }
    }
  }
  return { file: target.file, total: mutants.length, killed, timeout, survived, results, baselineError: false };
}

function main(): void {
  const args = process.argv.slice(2);
  let filterFile: string | null = null;
  let showSurvivors = false;
  let listOnly = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--file" && args[i + 1]) filterFile = args[++i];
    else if (args[i] === "--survivors") showSurvivors = true;
    else if (args[i] === "--list") listOnly = true;
  }

  const selected = filterFile
    ? TARGETS.filter((t) => t.file === filterFile || t.file.endsWith(filterFile))
    : TARGETS;
  if (!selected.length) {
    console.error(`No target matched --file ${filterFile}`);
    process.exit(1);
  }

  if (listOnly) {
    let total = 0;
    for (const t of selected) {
      const src = readFileSync(join(ROOT, t.file), "utf8");
      const m = generateMutants(t.file, src);
      total += m.length;
      console.log(`${t.file}: ${m.length} mutants`);
    }
    console.log(`total=${total}`);
    return;
  }

  let total = 0;
  let killed = 0;
  let timeout = 0;
  let survived = 0;
  let errors = 0;
  for (const target of selected) {
    const res = runTarget(target, showSurvivors);
    if (res.baselineError) {
      errors++;
      continue;
    }
    total += res.total;
    killed += res.killed;
    timeout += res.timeout;
    survived += res.survived;
  }

  const overall = total > 0 ? ((killed + timeout) / total) * 100 : 0;
  console.log(`errors=${errors} work=${total} killed=${killed} timeout=${timeout} survived=${survived}`);
  if (errors > 0) process.exit(1);
  console.log(overall.toFixed(2));
}

if (import.meta.main) {
  main();
}
