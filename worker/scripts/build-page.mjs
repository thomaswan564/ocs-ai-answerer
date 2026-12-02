/**
 * 由 src/admin.src.html 生成 src/admin.page.js（Worker 以文本模块方式内联页面）。
 * 用法： node scripts/build-page.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const src = path.join(root, 'src', 'admin.src.html');
const out = path.join(root, 'src', 'admin.page.js');

const html = fs.readFileSync(src, 'utf8');
fs.writeFileSync(out, `// 由 admin.src.html 生成，请勿直接编辑\nexport default ${JSON.stringify(html)};\n`, 'utf8');
console.log(`generated ${path.relative(root, out)} (${html.length} chars)`);
