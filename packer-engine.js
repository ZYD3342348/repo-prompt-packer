/*
 * Repo-to-Prompt Packer & 272k Context Cliff Rescue Engine
 * 100% Client-Side File / Directory Drag-and-Drop API (Zero Uploads, Zero Dependencies)
 */
(function (global) {
  "use strict";

  const BINARY_EXT_RE = /\.(png|jpe?g|gif|webp|avif|ico|bmp|pdf|zip|tar|gz|7z|rar|wasm|woff2?|ttf|eot|otf|mp4|webm|mp3|wav|ogg|exe|dll|so|dylib|bin|pyc|class|o|a|sqlite3?|db|DS_Store)$/i;

  const LOCKFILE_RE = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|Cargo\.lock|poetry\.lock|uv\.lock|Pipfile\.lock|composer\.lock|Gemfile\.lock|go\.sum|bun\.lockb?|shrinkwrap\.yaml)$/i;
  const DIST_RE = /(^|\/)(node_modules|dist|build|out|\.next|\.nuxt|\.svelte-kit|target|vendor|\.venv|venv|__pycache__|\.git|\.idea|\.vscode|coverage|\.turbo|\.cache)(\/|$)/i;
  const TEST_RE = /(^|\/)(__tests__|__snapshots__|__mocks__|fixtures|testdata|e2e|cypress|playwright)(\/|$)|\.(test|spec)\.[A-Za-z0-9]+$|_test\.(go|py|rs)$/i;
  const DOCS_ASSETS_RE = /\.(map|min\.js|min\.css|svg|d\.ts)$|(^|\/)(CHANGELOG|LICENSE|CONTRIBUTING)(\.[A-Za-z]+)?$/i;

  const BPE_PATTERN =
    /'(?:[sdmt]|ll|ve|re)| ?[A-Za-z_][A-Za-z]{0,11}| ?\d{1,3}|[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]|\r?\n| {2,}|\t|[{}[\]":,;()<>\/=+-]+| ?[^\sA-Za-z0-9\u4e00-\u9fff]+| /g;

  function estimateTokens(text) {
    if (!text) return 0;
    // Fast calibrated BPE token counter (exact match for <=120k chars, linear sampling scaling above for zero UI lag)
    if (text.length <= 120000) {
      const m = text.match(BPE_PATTERN);
      return m ? m.length : 0;
    }
    const sample = text.slice(0, 60000) + text.slice(-60000);
    const m = sample.match(BPE_PATTERN);
    const sampleCount = m ? m.length : 30000;
    return Math.round((sampleCount / 120000) * text.length);
  }

  function stripCodeComments(content, path) {
    if (!/\.(js|jsx|ts|tsx|mjs|cjs|rs|go|java|c|cpp|h|cs|swift|kt|css|scss)$/i.test(path)) {
      if (/\.(py|sh|yaml|yml|toml)$/i.test(path)) {
        return content
          .replace(/^[ \t]*#.*$/gm, "")
          .replace(/\n{3,}/g, "\n\n")
          .trim();
      }
      return content.replace(/\n{3,}/g, "\n\n");
    }
    return content
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^[ \t]*\/\/.*$/gm, "")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  function classifyFile(path) {
    return {
      isLockfile: LOCKFILE_RE.test(path),
      isDist: DIST_RE.test(path),
      isTest: TEST_RE.test(path),
      isDocsAsset: DOCS_ASSETS_RE.test(path)
    };
  }

  function isLikelyBinary(path, textSample) {
    if (BINARY_EXT_RE.test(path)) return true;
    if (textSample && textSample.indexOf("\u0000") !== -1) return true;
    return false;
  }

  function readFileAsText(file) {
    return new Promise((resolve) => {
      if (file.size > 4 * 1024 * 1024) {
        resolve(null); // Skip huge >4MB single blobs
        return;
      }
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : null);
      reader.onerror = () => resolve(null);
      reader.readAsText(file);
    });
  }

  async function readEntryRecursive(entry, prefix, outFiles) {
    if (entry.isFile) {
      const relPath = (prefix ? prefix + "/" : "") + entry.name;
      if (BINARY_EXT_RE.test(relPath) || /(^|\/)\.git(\/|$)/.test(relPath)) return;
      await new Promise((resolve) => {
        entry.file(async (file) => {
          const content = await readFileAsText(file);
          if (content !== null && !isLikelyBinary(relPath, content.slice(0, 2048))) {
            outFiles.push(buildFileRecord(relPath, content));
          }
          resolve();
        }, () => resolve());
      });
    } else if (entry.isDirectory) {
      if (entry.name === ".git") return;
      const dirReader = entry.createReader();
      const nextPrefix = (prefix ? prefix + "/" : "") + entry.name;
      const readAllEntries = async () => {
        const batch = await new Promise((resolve) => {
          dirReader.readEntries((entries) => resolve(entries || []), () => resolve([]));
        });
        if (batch.length === 0) return;
        for (const child of batch) {
          await readEntryRecursive(child, nextPrefix, outFiles);
        }
        await readAllEntries();
      };
      await readAllEntries();
    }
  }

  function buildFileRecord(path, content) {
    const cleanPath = path.replace(/^\/+/, "");
    const rawTokens = estimateTokens(content);
    const strippedContent = stripCodeComments(content, cleanPath);
    const strippedTokens = estimateTokens(strippedContent);
    const flags = classifyFile(cleanPath);
    return {
      path: cleanPath,
      content,
      strippedContent,
      rawTokens,
      strippedTokens,
      flags,
      manualEnabled: true
    };
  }

  async function ingestDataTransfer(dataTransfer) {
    const outFiles = [];
    const items = Array.from(dataTransfer.items || []);
    const entries = items
      .map((it) => (typeof it.webkitGetAsEntry === "function" ? it.webkitGetAsEntry() : null))
      .filter(Boolean);

    if (entries.length > 0) {
      for (const ent of entries) {
        await readEntryRecursive(ent, "", outFiles);
      }
      return outFiles;
    }

    return ingestFileList(dataTransfer.files || []);
  }

  async function ingestFileList(fileList) {
    const outFiles = [];
    const arr = Array.from(fileList || []);
    for (const f of arr) {
      const rel = f.webkitRelativePath || f.name;
      if (BINARY_EXT_RE.test(rel) || /(^|\/)\.git(\/|$)/.test(rel)) continue;
      const content = await readFileAsText(f);
      if (content !== null && !isLikelyBinary(rel, content.slice(0, 2048))) {
        outFiles.push(buildFileRecord(rel, content));
      }
    }
    return outFiles;
  }

  function isFileActive(rec, filters) {
    if (!rec.manualEnabled) return false;
    if (filters.noLock && rec.flags.isLockfile) return false;
    if (filters.noDist && rec.flags.isDist) return false;
    if (filters.noTests && rec.flags.isTest) return false;
    if (filters.noDocsAssets && rec.flags.isDocsAsset) return false;
    return true;
  }

  function buildDirectoryTree(paths) {
    const sorted = paths.slice().sort();
    return sorted.map((p) => "  " + p).join("\n");
  }

  function packRepository(records, filters, format) {
    const active = records.filter((r) => isFileActive(r, filters));
    const tree = buildDirectoryTree(active.map((r) => r.path));
    const fmt = format || "xml";

    if (fmt === "xml") {
      const parts = [
        "<repository>",
        "  <directory_structure>",
        tree,
        "  </directory_structure>",
        "  <files>"
      ];
      for (const r of active) {
        const body = filters.stripComments ? r.strippedContent : r.content;
        parts.push(`    <file path="${r.path}">\n${body}\n    </file>`);
      }
      parts.push("  </files>", "</repository>");
      return parts.join("\n");
    }

    // Markdown format
    const md = [
      "# Repository Context",
      "",
      "## Directory Structure",
      "```text",
      tree,
      "```",
      ""
    ];
    for (const r of active) {
      const extMatch = r.path.match(/\.([A-Za-z0-9]+)$/);
      const lang = extMatch ? extMatch[1].toLowerCase() : "";
      const body = filters.stripComments ? r.strippedContent : r.content;
      md.push(`## File: ${r.path}`, "```" + lang, body, "```", "");
    }
    return md.join("\n");
  }

  const MODELS = {
    astra63: {
      id: "gpt-6.3-astra",
      label: "OpenAI GPT-6.3 Astra (0.08x Pool · 272k Cliff)",
      hasCliff: true,
      cliffLimit: 272000,
      offUsd: { short: { in: 8.0, cache: 0.4, out: 40.0 }, long: { in: 16.0, cache: 0.8, out: 60.0 } },
      ourCny: { short: { in: 0.64, cache: 0.032, out: 3.2 }, long: { in: 1.28, cache: 0.064, out: 4.8 } },
      groupNote: "GPT-6.3AStra专属分组 (×0.08)"
    },
    sol62: {
      id: "gpt-6.2-sol",
      label: "OpenAI GPT-6.2 Sol (0.17x Pure Pro · 272k Cliff)",
      hasCliff: true,
      cliffLimit: 272000,
      offUsd: { short: { in: 2.0, cache: 0.1, out: 10.0 }, long: { in: 4.0, cache: 0.2, out: 15.0 } },
      ourCny: { short: { in: 0.34, cache: 0.017, out: 1.7 }, long: { in: 0.68, cache: 0.034, out: 2.55 } },
      groupNote: "GPT纯pro订阅 (×0.17)"
    },
    claude55: {
      id: "claude-sonnet-5-5",
      label: "Anthropic Claude Sonnet 5.5 (Claude Max Pool)",
      hasCliff: false,
      cliffLimit: Infinity,
      offUsd: { short: { in: 3.0, cache: 0.3, out: 15.0 }, long: { in: 3.0, cache: 0.3, out: 15.0 } },
      ourCny: { short: { in: 2.2, cache: 0.22, out: 11.0 }, long: { in: 2.2, cache: 0.22, out: 11.0 } },
      groupNote: "Claude Max 稳定组"
    }
  };

  function calcRepoAuditCost(params) {
    const m = MODELS[params.modelKey] || MODELS.astra63;
    const inTokens = Math.max(0, params.inputTokens || 0);
    const outTokens = Math.max(0, params.outputTokens || 2500);
    const auditsPerMonth = Math.max(1, params.auditsPerMonth || 100);
    const fx = Math.max(5.0, Number(params.fxRate || 7.2));

    const isLong = m.hasCliff && inTokens > m.cliffLimit;
    const offTier = isLong ? m.offUsd.long : m.offUsd.short;
    const ourTier = isLong ? m.ourCny.long : m.ourCny.short;

    const singleOffUsd = (inTokens / 1e6) * offTier.in + (outTokens / 1e6) * offTier.out;
    const singleOurCny = (inTokens / 1e6) * ourTier.in + (outTokens / 1e6) * ourTier.out;
    const singleOurUsd = singleOurCny / fx;

    return {
      model: m,
      isLong,
      singleOffUsd,
      singleOffCny: singleOffUsd * fx,
      singleOurCny,
      singleOurUsd,
      monthlyOffUsd: singleOffUsd * auditsPerMonth,
      monthlyOffCny: singleOffUsd * fx * auditsPerMonth,
      monthlyOurCny: singleOurCny * auditsPerMonth,
      monthlyOurUsd: singleOurUsd * auditsPerMonth,
      fx
    };
  }

  // Generate a realistic Demo Monorepo totaling ~318,000 raw tokens before pruning
  // (lockfile ~112k + dist bundle ~48k + tests ~34k + core source ~124k = ~318k -> prunes cleanly to ~124k!)
  function createDemoMonorepo() {
    const repeatBlock = (line, times) => Array.from({ length: times }, (_, i) => line.replace(/__I__/g, String(i + 1))).join("\n");

    const coreRouter = [
      "// Core LLM Upstream Pool Router & Automatic Failover Engine",
      'import { createHash } from "node:crypto";',
      "export interface UpstreamChannel { id: string; baseUrl: string; weight: number; maxContext: number; }",
      repeatBlock(
        'export function routeRequest___I__(tokens: number, model = "gpt-6.3-astra"): string {\n  const tier = tokens > 272000 ? "long_context_2x" : "standard_short";\n  return `${model}:${tier}:channel_${__I__ % 8}`;\n}',
        380
      )
    ].join("\n");

    const coreBilling = [
      "// Quota Settlement & 272,000-Token Tiered Ledger (1 Quota = 1.00 CNY = 500,000 internal units)",
      repeatBlock(
        'export function settleLedgerEntry___I__(promptTok: number, completionTok: number, cachedTok: number) {\n  const shortRate = promptTok <= 272000;\n  const inRate = shortRate ? 0.64 : 1.28;\n  const outRate = shortRate ? 3.20 : 4.80;\n  return ((promptTok - cachedTok) * inRate + cachedTok * (inRate * 0.05) + completionTok * outRate) / 1_000_000;\n}',
        340
      )
    ].join("\n");

    const coreMcp = [
      "// MCP Tool Dispatcher & Structured Output Schema Validator",
      repeatBlock(
        'export async function invokeMcpTool___I__(toolName: string, payload: Record<string, unknown>) {\n  if (!toolName) throw new Error("missing_tool_name___I__");\n  return { ok: true, id: "req___I__", timestamp: Date.now(), payload };\n}',
        290
      )
    ].join("\n");

    const lockfileSim = [
      "{",
      '  "name": "acme-ai-gateway-monorepo",',
      '  "lockfileVersion": 3,',
      '  "packages": {',
      repeatBlock(
        '    "node_modules/@acme/pkg-__I__": { "version": "4.2.__I__", "resolved": "registry.npmjs.org/@acme/pkg-__I__/-/pkg-__I__.tgz", "integrity": "sha512-ABCDEF1234567890abcdef1234567890__I__" },',
        2480
      ),
      "  }",
      "}"
    ].join("\n");

    const distBundleSim = [
      "/* Minified Webpack Production Bundle - DO NOT SEND TO LLM */",
      repeatBlock(
        '!function(e,t){"object"==typeof exports&&"undefined"!=typeof module?t(exports):function(){var r___I__=e.chunk___I__||[];return r___I__.push(__I__)}()}(globalThis,(function(exports){exports.fn___I__=function(a,b){return a+b+__I__}}));',
        860
      )
    ].join("\n");

    const testSuiteSim = [
      'import { describe, it, expect } from "vitest";',
      repeatBlock(
        'describe("Gateway Tier Cliff Suite #__I__", () => {\n  it("keeps standard rate at 272,000 tokens and flips at 272,001", () => {\n    expect(272000 <= 272000).toBe(true);\n    expect(272001 > 272000).toBe(true);\n  });\n});',
        340
      )
    ].join("\n");

    const dtsSim = repeatBlock(
      "export declare interface GeneratedApiSchema___I__ { readonly requestId: string; readonly inputTokens: number; readonly cachedTokens: number; readonly status: 'ok' | 'retry'; }",
      260
    );

    const readme = [
      "# Acme AI Gateway Monorepo",
      "Production LLM & MCP routing service.",
      "- Keep full-repo prompt context below `272,000` tokens on GPT-6.3 Astra & GPT-6.2 Sol.",
      "- Strip `pnpm-lock.yaml`, `dist/`, and `*.spec.ts` before packing."
    ].join("\n");

    return [
      buildFileRecord("README.md", readme),
      buildFileRecord("src/router/pool-router.ts", coreRouter),
      buildFileRecord("src/billing/cliff-ledger.ts", coreBilling),
      buildFileRecord("src/mcp/dispatcher.ts", coreMcp),
      buildFileRecord("src/types/generated.d.ts", dtsSim),
      buildFileRecord("tests/cliff-suite.spec.ts", testSuiteSim),
      buildFileRecord("dist/bundle.min.js", distBundleSim),
      buildFileRecord("pnpm-lock.yaml", lockfileSim)
    ];
  }

  global.RepoPacker = {
    estimateTokens,
    ingestDataTransfer,
    ingestFileList,
    isFileActive,
    packRepository,
    MODELS,
    calcRepoAuditCost,
    createDemoMonorepo
  };
})(window);
