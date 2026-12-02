import fs from 'node:fs';
import path from 'node:path';

const root = 'C:\\Users\\thoma\\Documents\\deepseek-harness\\default-workspace\\ocs-ai-answerer';
const srcDir = path.join(root, 'worker', 'src');
const outDir = path.join(root, 'dist');
fs.mkdirSync(outDir, { recursive: true });

const index = fs.readFileSync(path.join(srcDir, 'index.js'), 'utf8');
const page = fs.readFileSync(path.join(srcDir, 'admin.page.js'), 'utf8');

// 从 admin.page.js 里取出 `export default "..."` 的字符串
const m = page.match(/export default ([\s\S]*);\s*$/);
if (!m) throw new Error('cannot extract admin page string');
const pageLiteral = m[1].trim();

const importLine = "import ADMIN_HTML from './admin.page.js';";
if (!index.includes(importLine)) throw new Error('import line not found');

const bundled = index.replace(importLine, `const ADMIN_HTML = ${pageLiteral};`);
const header = `/*!
 * OCS AI 题库（ocs-ai-answerer）— 单文件 Worker 版本
 * 为 OCS 网课助手开发 · 遵循 AnswererWrapper 规范
 * https://github.com/thomaswan564/ocs-ai-answerer
 * 用法：Cloudflare Dashboard → Workers & Pages → Create → 粘贴本文件 → Deploy
 */\n`;

const out = path.join(outDir, 'ocs-ai-answerer.worker.js');
fs.writeFileSync(out, header + bundled, 'utf8');
console.log('built', out, (fs.statSync(out).size / 1024).toFixed(1) + ' KB');
