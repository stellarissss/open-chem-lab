#!/usr/bin/env node
/**
 * 范式红线 · ts-morph 精确 AST 强版本（W1/D1 的精确补强）。
 *
 * 为什么需要强版本
 * ----------------
 * Python 基线 `ast_paradigm.py` 用文本结构分析，能抓「写死结论量 / 预设配方」，
 * 但抓不到「结论量被拆拼成常量表达式」——如 `quality = 0.9 + 0.05`。
 * ts-morph 用真实 TypeScript AST，能判定「结论量变量被赋值为全字面量表达式」，
 * 这是文本正则做不到的。与基线互补，不替代（基线零依赖、本地可跑；本版本需 node_modules）。
 *
 * 判据（AST 级，非文本）
 * ----------------------
 * 1. 变量名含结论量词（purity/yield/conversion/quality/result/纯度/收率...）
 * 2. 初始化器是「全字面量表达式」（数字字面量 + 算术运算符 + 括号），无标识符/调用
 *    → 写死结论量（无论是否拆拼）
 * 豁免：0/1（初始化/恒等元）、带来源注释（source/derive/求解/来自/§）、
 *       非常量表达式（含变量/函数/属性访问）= 合法计算。
 *
 * 可证伪自检（--selfcheck）
 * ------------------------
 * - quality = 0.9 + 0.05 → 必须命中（拆拼写死）
 * - q = measured.a + measured.b → 不得命中（合法计算）
 * - volume = 0 → 不得命中（初始化）
 *
 * 运行：node tests/gates/ast_paradigm_tsmorph.mjs [--selfcheck|--report]
 */
import { Project, SyntaxKind } from 'ts-morph';
import { readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = fileURLToPath(new URL('.', import.meta.url));
const ROOT = join(__dirname, '..', '..');
const UI_SRC = join(ROOT, 'packages', 'web-ui', 'src');

const RESULT_WORD = /(purity|yield|conversion|quality|result|purity|纯度|收率|转化率)/i;
const ANCHOR = /source|derive|求解|来自|computed|ruleset|§|测试|fixture/i;
// 全字面量表达式：只含数字、算术运算符、括号、小数点、空白
const ALL_LITERAL_EXPR = /^[\d\s.+\-*/()]+$/;

function tsFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) out.push(...tsFiles(p));
    else if (/\.tsx?$/.test(name) && !/\.d\.ts$/.test(name)) out.push(p);
  }
  return out;
}

/** 初始化器是否为「全字面量表达式」（结论量被写死，包括拆拼）。 */
function isHardcodedConclusion(init) {
  if (!init) return false;
  if (init.getKind() === SyntaxKind.NumericLiteral) {
    const v = Number(init.getText());
    return v !== 0 && v !== 1; // 0/1 是初始化/恒等元
  }
  if (init.getKind() === SyntaxKind.BinaryExpression) {
    return ALL_LITERAL_EXPR.test(init.getText());
  }
  return false;
}

function scanSource(sf, filename, code) {
  const problems = [];
  sf.forEachDescendant((node) => {
    if (node.getKind() !== SyntaxKind.VariableDeclaration) return;
    const name = node.getNameNode().getText();
    if (!RESULT_WORD.test(name)) return;
    // 带来源注释豁免（取声明行及其上一行）
    const line = node.getStartLineNumber();
    const ctx = code.split('\n').slice(Math.max(0, line - 2), line).join('\n');
    if (ANCHOR.test(ctx)) return;
    if (isHardcodedConclusion(node.getInitializer())) {
      problems.push(`${filename}:${line} 写死结论量（AST 精确判定）：${name} = ${node.getInitializer().getText()}`);
    }
  });
  return problems;
}

function selfcheck() {
  const project = new Project({ useInMemoryFileSystem: true });
  const cases = [
    { code: 'export const quality = 0.9 + 0.05;\n', expect: true, name: '拆拼写死' },
    { code: 'export const purity = 0.95;\n', expect: true, name: '直接写死' },
    { code: 'export const q = measured.a + measured.b;\n', expect: false, name: '合法计算' },
    { code: 'export const volume = 0;\n', expect: false, name: '初始化' },
    { code: '// 来自求解 computed\nconst quality = 0.9 + 0.05;\n', expect: false, name: '带来源注释' },
  ];
  let ok = true;
  for (const c of cases) {
    const sf = project.createSourceFile(`probe-${c.name}.ts`, c.code, { overwrite: true });
    const got = scanSource(sf, `probe-${c.name}.ts`, c.code).length > 0;
    if (got !== c.expect) {
      console.error(`[ast-paradigm-tsmorph] 自检 FAIL：${c.name} 期望=${c.expect} 实际=${got}`);
      ok = false;
    }
  }
  if (ok) console.log('[ast-paradigm-tsmorph] 可证伪自检通过：拆拼/直接写死命中，合法计算/初始化/带来源注释豁免');
  return ok ? 0 : 1;
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--selfcheck')) return selfcheck();

  const project = new Project();
  const problems = [];
  for (const f of tsFiles(UI_SRC)) {
    const sf = project.addSourceFileAtPath(f);
    problems.push(...scanSource(sf, relative(ROOT, f), sf.getFullText()));
  }
  if (args.includes('--report')) {
    console.log(`[ast-paradigm-tsmorph] 扫描 ${tsFiles(UI_SRC).length} 个 TS 文件`);
    for (const p of problems) console.log(`[ast-paradigm-tsmorph] ${p}`);
  }
  if (problems.length) {
    console.error(`[ast-paradigm-tsmorph] FAIL：${problems.length} 处写死结论量（AST 精确判定）`);
    return 1;
  }
  console.log('[ast-paradigm-tsmorph] 通过：无 AST 级写死结论量（拆拼也算）');
  return 0;
}

process.exit(main());
