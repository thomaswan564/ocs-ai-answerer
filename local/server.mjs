/**
 * OCS AI 题库 — 本地版（零依赖，Node 18+）
 *
 * 为 OCS 网课助手开发，遵循 AnswererWrapper 规范。
 * 启动后会自动打开浏览器控制台：http://127.0.0.1:8787
 *
 * 接口：
 *   GET  /                控制台页面
 *   GET  /api/config      读取配置（不含 apiKey）
 *   POST /api/config      保存配置
 *   POST /api/test        试答一题（不走缓存）
 *   POST /search          OCS 搜题
 *   GET  /health          健康检查
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { exec } from 'node:child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_PATH = path.join(__dirname, 'config.json');
const CACHE_PATH = path.join(__dirname, 'cache.json');
const PORT = Number(process.env.PORT || 8787);

const DEFAULT_SYSTEM_PROMPT = [
	'你是一个严谨的考试答题助手。',
	'你只会收到一道题目和它的选项，必须基于学科知识独立作答，不要臆造题目外的信息。',
	'如果题目来自高校思政课（如《思想道德与法治》），请按教材的规范表述判断。',
	'最终只输出一个 JSON 对象，不要输出 markdown 代码块、不要输出解释。'
].join('\n');

const DEFAULT_USER_TEMPLATE = [
	'题型：{{typeText}}',
	'题目：{{title}}',
	'选项：{{optionsBlock}}',
	'',
	'作答规则：',
	'1. 单选题/判断题：只选一个最正确的选项，输出该选项的字母。',
	'2. 多选题：列出所有正确选项的字母（按字母序）。',
	'3. 填空题：直接给出最终答案文本（尽量简短、与标准答案一致）。',
	'4. 如果题目或选项明显不完整，仍要给出最可能的答案，letters 不能为空。',
	'',
	'输出格式：',
	'{"letters":["A"],"text":"","reason":"一句话理由"}',
	'- letters：正确选项字母数组（单选/判断仅 1 个，多选可多个，填空题可为空）',
	'- text：填空题答案；单选题可留空',
	'- reason：不超过 30 字'
].join('\n');

const DEFAULT_CONFIG = {
	provider: 'external',
	baseURL: 'https://api.deepseek.com',
	model: 'deepseek-chat',
	apiKey: '',
	jsonMode: true,
	temperature: 0,
	maxTokens: 512,
	answerFormat: 'text',
	// 图片题：把 OCS 传来的图片交给视觉模型（OpenAI 相容的 vision 模型）
	visionEnabled: true,
	// 留空表示沿用 model；例如 gpt-4o-mini / glm-4v / qwen-vl-max
	visionModel: '',
	port: 8787,
	timeoutMs: 45000,
	cache: true,
	systemPrompt: DEFAULT_SYSTEM_PROMPT,
	userTemplate: DEFAULT_USER_TEMPLATE,
	openBrowser: true
};

const TYPE_TEXT = {
	single: '单选题（只有一个正确选项）',
	multiple: '多选题（可能有一个或多个正确选项）',
	judgement: '判断题（从选项中选出正确的一个）',
	completion: '填空题（没有选项，直接给出答案文本）'
};

/* ---------------------------- 配置 ---------------------------- */

let config = { ...DEFAULT_CONFIG };
function loadConfig() {
	try {
		if (fs.existsSync(CONFIG_PATH)) {
			// 去掉记事本可能写入的 BOM
			const raw = fs.readFileSync(CONFIG_PATH, 'utf8').replace(/^\uFEFF/, '');
			config = { ...DEFAULT_CONFIG, ...JSON.parse(raw) };
		}
	} catch (e) {
		console.warn('[config] 读取失败，使用默认值：', e.message);
	}
}
function saveConfig(patch) {
	const next = { ...config, ...patch };
	// 空字符串表示「不修改 API Key」
	if (patch && patch.apiKey === '') delete next.apiKey;
	config = { ...next };
	fs.writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2), 'utf8');
}
loadConfig();

/* ---------------------------- 缓存 ---------------------------- */

let cache = {};
try {
	if (config.cache && fs.existsSync(CACHE_PATH)) cache = JSON.parse(fs.readFileSync(CACHE_PATH, 'utf8'));
} catch {}
let saveTimer = null;
function persistCache() {
	if (!config.cache) return;
	clearTimeout(saveTimer);
	saveTimer = setTimeout(() => {
		try {
			fs.writeFileSync(CACHE_PATH, JSON.stringify(cache, null, 2));
		} catch {}
	}, 500);
}
const cacheKeyOf = (q) => crypto.createHash('sha1').update(q).digest('hex').slice(0, 16);

/* ---------------------------- 解析 ---------------------------- */

function cleanTitle(title) {
	return String(title || '')
		.replace(/^\s*[【\[][^】\]]{1,8}[】\]]\s*/, '')
		.replace(/\s+/g, ' ')
		.trim();
}

/** 把一行里的多个选项拆开（页面把选项渲染成一行时很常见） */
function splitOptionLines(raw) {
	let lines = String(raw || '')
		.replace(/\r/g, '')
		.split('\n')
		.map((s) => s.trim())
		.filter(Boolean);

	if (lines.length === 1) {
		const line = lines[0];
		if (/[A-Za-z]\s*[.、．:：)）]/.test(line)) {
			const parts = line
				.split(/(?=[A-Za-z]\s*[.、．:：)）])/)
				.map((s) => s.trim())
				.filter(Boolean);
			if (parts.length > 1) lines = parts;
		}
		if (lines.length === 1) {
			const byMultiSpace = line.split(/\s{2,}|\t/).map((s) => s.trim()).filter(Boolean);
			if (byMultiSpace.length > 1) {
				lines = byMultiSpace;
			} else {
				const chunks = line.split(/\s+/).map((s) => s.trim()).filter(Boolean);
				if (chunks.length > 1 && chunks.every((s) => s.length <= 12)) lines = chunks;
			}
		}
	}
	return lines;
}

function parseOptions(options) {
	const lines = splitOptionLines(options).filter(Boolean);
	const map = {};
	for (const line of lines) {
		const m = line.match(/^([A-Za-z])\s*[.、．:：)）]\s*(.*)$/);
		if (m) map[m[1].toUpperCase()] = m[2].trim();
	}
	// 选项没有字母前缀（例如「正确 / 错误」）时，按位置补上 A/B/C…
	const lettered = Object.keys(map).length > 0;
	if (!lettered) lines.forEach((line, i) => (map[String.fromCharCode(65 + i)] = line.trim()));
	return { lines, map, lettered };
}

function optionTextList(options) {
	return parseOptions(options).lines.map((l) => l.replace(/^[A-Za-z]\s*[.、．:：)）]\s*/, '').trim());
}

/** 图片题上限：最多 3 张、每张约 2MB */
const VISION_MAX_IMAGES = 3;
const VISION_MAX_BYTES = 2 * 1024 * 1024;

function normalizeImages(input) {
	let list = input;
	if (typeof list === 'string') {
		const s = list.trim();
		if (!s) return [];
		try {
			list = JSON.parse(s);
		} catch {
			list = [s];
		}
	}
	if (!Array.isArray(list)) return [];

	const out = [];
	for (const item of list) {
		if (out.length >= VISION_MAX_IMAGES) break;
		let url = '';
		if (typeof item === 'string') url = item.trim();
		else if (item && typeof item === 'object') {
			if (typeof item.data === 'string') {
				const mime = item.mime || item.mimeType || 'image/png';
				url = item.data.startsWith('data:') ? item.data : 'data:' + mime + ';base64,' + item.data;
			} else if (typeof item.url === 'string') url = item.url.trim();
			else if (typeof item.base64 === 'string') url = 'data:image/png;base64,' + item.base64;
		}
		if (!/^data:image\/(png|jpe?g|webp|gif);base64,/i.test(url)) continue;
		if (url.length * 0.75 > VISION_MAX_BYTES) continue;
		out.push(url);
	}
	return out;
}

function buildMessages(q, force) {
	const { lines } = parseOptions(q.options);
	const typeText = TYPE_TEXT[q.type] || '未知题型，按题目内容判断';
	const optionsBlock = lines.length ? `\n${lines.join('\n')}` : '（无，填空题）';
	let user = String(config.userTemplate || DEFAULT_USER_TEMPLATE)
		.split('{{typeText}}')
		.join(typeText)
		.split('{{title}}')
		.join(q.title)
		.split('{{optionsBlock}}')
		.join(optionsBlock)
		.split('{{type}}')
		.join(q.type || '')
		.split('{{options}}')
		.join(lines.join('\n'));
	if (force) {
		user += ['', '【重要】无论题目是否完整都必须给出答案：letters 至少包含一个选项字母，不能为空。'].join('\n');
	}

	const imgs = Array.isArray(q.images) ? q.images.filter(Boolean) : [];
	if (imgs.length) {
		user += ['', '【图片题】本题附有 ' + imgs.length + ' 张图片，请先仔细看图再作答；若图片内容与文字描述不一致，以图片为准。'].join('\n');
	}

	const system = { role: 'system', content: config.systemPrompt || DEFAULT_SYSTEM_PROMPT };
	if (!imgs.length) return [system, { role: 'user', content: user }];

	return [
		system,
		{ role: 'user', content: [{ type: 'text', text: user }, ...imgs.map((url) => ({ type: 'image_url', image_url: { url } }))] }
	];
}

function extractJson(text) {
	const raw = String(text || '').trim();
	const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
	const candidate = fenced ? fenced[1].trim() : raw;
	try {
		return JSON.parse(candidate);
	} catch {}
	const s = candidate.indexOf('{');
	const e = candidate.lastIndexOf('}');
	if (s >= 0 && e > s) {
		try {
			return JSON.parse(candidate.slice(s, e + 1));
		} catch {}
	}
	return null;
}

function normalizeAnswer(parsed, q, format) {
	const { map, lettered, lines } = parseOptions(q.options);
	let letters = Array.isArray(parsed?.letters)
		? parsed.letters.map((x) => String(x).trim().toUpperCase()).filter(Boolean)
		: String(parsed?.letters || '')
				.toUpperCase()
				.split(/[\s,，#]+/)
				.filter(Boolean);
	letters = [...new Set(letters)].sort();
	if (q.type !== 'multiple' && letters.length > 1) letters = letters.slice(0, 1);
	const text = String(parsed?.text || '').trim();

	if (q.type === 'completion') return text || letters.map((l) => map[l]).filter(Boolean).join('#');

	// 判断题：有 A/B 字母回字母（OCS 按序号对应最稳），没有字母回文字
	if (q.type === 'judgement') {
		// 显式要求文字（answerFormat=text）时优先回文字
		if (answerFormat !== 'text' && lettered && letters.length) return letters.join('#');
		const byLetters = letters.map((l) => map[l]).filter(Boolean).join('#');
		if (byLetters) return byLetters;
		if (text) return text;
		const l = letters[0];
		if (l === 'A') return '正确';
		if (l === 'B') return '错误';
		return '';
	}

	if (!letters.length) return text;
	// 选项本身没有字母前缀时（地图站常见），回文字，避免 OCS 无法按字母匹配
	if (format === 'text' || !lettered) {
		const list = letters.map((l) => map[l]).filter(Boolean);
		if (list.length) return list.join('#');
	}
	return letters.join('#');
}

/* ---------------------------- 模型 ---------------------------- */

function mockAnswer(type) {
	if (type === 'multiple') return { letters: ['A', 'C'], text: '', reason: 'mock 多选' };
	if (type === 'completion') return { letters: [], text: 'mock 填空', reason: 'mock 填空' };
	return { letters: ['A'], text: '', reason: 'mock 单选' };
}

async function askModel(q, force = false) {
	if (String(config.provider).toLowerCase() === 'mock') return mockAnswer(q.type);
	if (!config.apiKey) throw new Error('未配置 API Key：请在控制台填写');

	const baseURL = String(config.baseURL || 'https://api.deepseek.com').replace(/\/+$/, '');
	const hasImages = Array.isArray(q.images) && q.images.length > 0;
	const body = {
		model: (hasImages && config.visionModel) || config.model || 'deepseek-chat',
		temperature: Number(config.temperature ?? 0),
		max_tokens: Number(config.maxTokens || 512),
		messages: buildMessages(q, force)
	};
	if (config.jsonMode) body.response_format = { type: 'json_object' };

	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), Number(config.timeoutMs || 45000));
	let res;
	try {
		res = await fetch(`${baseURL}/chat/completions`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.apiKey}` },
			body: JSON.stringify(body),
			signal: controller.signal
		});
	} finally {
		clearTimeout(timer);
	}
	const text = await res.text();
	if (!res.ok) throw new Error(`AI 接口 ${res.status}：${text.slice(0, 160)}`);
	let data;
	try {
		data = JSON.parse(text);
	} catch {
		throw new Error(`AI 返回非 JSON：${text.slice(0, 160)}`);
	}
	// 推理型模型可能只给 reasoning_content
	const msg = data?.choices?.[0]?.message;
	const content = msg?.content || msg?.reasoning_content || '';
	const parsed = extractJson(content);
	if (!parsed) throw new Error('无法解析模型输出：' + String(content).slice(0, 120));
	return parsed;
}

/** 三层保底：强制重问 → 默认选项 → 填空占位 */
async function answerQuestion(q) {
	if (Array.isArray(q.images) && q.images.length && config.visionEnabled === false) q = { ...q, images: [] };
	const format = config.answerFormat || 'text';
	let parsed = await askModel(q);
	let answer = normalizeAnswer(parsed, q, format);
	let note = '';

	if (!answer) {
		try {
			parsed = await askModel(q, true);
			answer = normalizeAnswer(parsed, q, format);
			if (answer) note = '（强制作答）';
		} catch {}
	}
	if (!answer) {
		const letters = Object.keys(parseOptions(q.options).map);
		if (letters.length) {
			answer = format === 'text' ? optionTextList(q.options)[0] || letters[0] : letters[0];
			note = '（模型未作答，已取默认选项，请自行核对）';
		} else if (q.type === 'completion') {
			answer = String(parsed?.text || '').trim() || '（未能确定）';
			note = '（模型未作答，已给占位答案，请自行核对）';
		}
	}
	return { answer, reason: [parsed?.reason || '', note].filter(Boolean).join(' ') };
}

/* ---------------------------- 控制台页面 ---------------------------- */

const CONSOLE_HTML = String.raw`<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>OCS AI 题库 · 本地控制台</title>
<style>
:root{--bg:#0f1115;--card:#171a21;--card2:#1d212a;--line:#2a2f3a;--text:#e6e9ef;--muted:#98a1b3;--accent:#4f8cff;--ok:#37d67a}
*{box-sizing:border-box}body{margin:0;background:radial-gradient(1200px 600px at 20% -10%,#1b2434 0%,var(--bg) 60%);color:var(--text);font:14px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif;padding:26px 16px 60px}
.wrap{max-width:980px;margin:0 auto}header{display:flex;justify-content:space-between;align-items:center;margin-bottom:16px}
h1{font-size:20px;margin:0}h1 span{color:var(--muted);font-size:13px;font-weight:400;margin-left:8px}
.status{font-size:12px;color:var(--muted)}.dot{display:inline-block;width:8px;height:8px;border-radius:50%;background:var(--ok);margin-right:6px}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:14px}.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:16px}
.card.wide{grid-column:1/-1}.card h2{font-size:14px;margin:0 0 12px;color:#cfd6e4}
label{display:block;font-size:12px;color:var(--muted);margin:10px 0 4px}label:first-of-type{margin-top:0}
input,select,textarea{width:100%;background:var(--card2);color:var(--text);border:1px solid var(--line);border-radius:8px;padding:9px 10px;font:inherit;outline:none}
input:focus,select:focus,textarea:focus{border-color:var(--accent)}
textarea{min-height:110px;resize:vertical;font-family:ui-monospace,Consolas,monospace;font-size:12.5px}
.row{display:flex;gap:10px}.row>*{flex:1}
button{background:var(--accent);color:#fff;border:0;border-radius:8px;padding:9px 16px;font:inherit;font-weight:600;cursor:pointer}
.btns{display:flex;gap:10px;align-items:center;margin-top:14px;flex-wrap:wrap}
.hint{font-size:12px;color:var(--muted);margin-top:6px}pre{background:#0b0d12;border:1px solid var(--line);border-radius:8px;padding:12px;overflow:auto;font-size:12px;max-height:320px;margin:12px 0 0}
.switch{display:flex;align-items:center;gap:8px;font-size:13px;color:var(--text);margin-top:12px}.switch input{width:16px;height:16px;accent-color:var(--accent)}
@media(max-width:820px){.grid{grid-template-columns:1fr}}
</style></head>
<body><div class="wrap">
<header><h1>OCS AI 题库 <span>本地版 · 127.0.0.1:8787</span></h1><div class="status"><span class="dot"></span><span id="status">已连接</span></div></header>
<div class="grid">
 <div class="card"><h2>模型来源</h2>
  <label>接口地址（OpenAI 兼容）</label><input id="baseURL" placeholder="https://api.deepseek.com"/>
  <label>模型名</label><input id="model" placeholder="deepseek-chat"/>
  <label>API Key</label><input id="apiKey" type="password" placeholder="留空表示不修改已保存的 Key"/>
  <label class="switch"><input id="jsonMode" type="checkbox"/> 要求模型输出 JSON</label>
  <label class="switch"><input id="mock" type="checkbox"/> 模拟模式（不调用模型，用于验证链路）</label>
  <div class="hint" id="keyState"></div>
 </div>
 <div class="card"><h2>生成参数</h2>
  <label>最大输出 tokens</label><input id="maxTokens" type="number" min="64" max="4096" step="64"/>
  <label>temperature</label><input id="temperature" type="number" min="0" max="2" step="0.1"/>
  <label>答案格式</label><select id="answerFormat"><option value="letter">letter（回选项字母）</option><option value="text">text（回选项文字）</option></select>
  <label class="switch"><input id="cache" type="checkbox"/> 启用答案缓存</label>
  <label class="switch"><input id="openBrowser" type="checkbox"/> 启动时自动打开浏览器</label>
 </div>
 <div class="card wide"><h2>提示词 <span class="hint">占位符：{{title}} {{optionsBlock}} {{typeText}} {{type}}</span></h2>
  <label>System Prompt</label><textarea id="systemPrompt"></textarea>
  <label>User Template</label><textarea id="userTemplate" style="min-height:190px"></textarea>
  <div class="btns"><button id="saveBtn">保存配置</button><span class="hint" id="saveState"></span></div>
 </div>
 <div class="card wide"><h2>试答</h2>
  <div class="row"><div style="flex:2"><label>题目</label><input id="testTitle" placeholder="例：个人理想与社会理想的关系实质上是（ ）"/></div>
  <div style="flex:1"><label>题型</label><select id="testType"><option value="single">单选</option><option value="multiple">多选</option><option value="judgement">判断</option><option value="completion">填空</option></select></div></div>
  <label>选项（每行一个）</label><textarea id="testOptions" style="min-height:90px"></textarea>
  <div class="btns"><button id="testBtn">开始试答</button><span class="hint" id="testState"></span></div>
  <pre id="testOut" style="display:none"></pre>
 </div>
 <div class="card wide"><h2>题库配置（复制到 OCS）</h2>
  <div class="row" style="align-items:end"><div style="flex:0 0 260px"><label>请求方式</label><select id="wrapperType"><option value="gm">GM_xmlhttpRequest（推荐）</option><option value="fetch">fetch</option></select></div>
  <button id="copyBtn" style="flex:0 0 auto">复制配置</button><span class="hint" id="copyState"></span></div>
  <pre id="wrapperOut" style="max-height:240px"></pre>
  <div class="hint">粘贴到：OCS → 用户脚本 → 设置 → 答题 → 题库配置</div>
 </div>
</div></div>
<script>
const $=id=>document.getElementById(id);
let cfg=null;
async function api(path,opt){const r=await fetch(path,{headers:{'Content-Type':'application/json'},...opt});const d=await r.json().catch(()=>({code:0,msg:'HTTP '+r.status}));if(!r.ok)throw new Error(d.msg||('HTTP '+r.status));return d;}
function fill(c){cfg=c;$('baseURL').value=c.baseURL||'';$('model').value=c.model||'';$('apiKey').value='';$('jsonMode').checked=!!c.jsonMode;$('mock').checked=String(c.provider)==='mock';$('maxTokens').value=c.maxTokens;$('temperature').value=c.temperature;$('answerFormat').value=c.answerFormat;$('cache').checked=c.cache!==false;$('openBrowser').checked=c.openBrowser!==false;$('systemPrompt').value=c.systemPrompt||'';$('userTemplate').value=c.userTemplate||'';$('keyState').textContent=c.hasApiKey?'已保存 API Key（留空则不修改）':'尚未保存 API Key';renderWrapper();}
function collect(){const p={provider:$('mock').checked?'mock':'external',baseURL:$('baseURL').value.trim(),model:$('model').value.trim(),jsonMode:$('jsonMode').checked,maxTokens:Number($('maxTokens').value)||512,temperature:Number($('temperature').value)||0,answerFormat:$('answerFormat').value,cache:$('cache').checked,openBrowser:$('openBrowser').checked,systemPrompt:$('systemPrompt').value,userTemplate:$('userTemplate').value};const k=$('apiKey').value.trim();if(k)p.apiKey=k;return p;}
function buildWrapper(type){const url=location.origin+'/search';const handler="return (res) => { if (typeof res === 'string') { try { res = JSON.parse(res); } catch (e) { return ['AI题库返回非JSON：' + String(res).slice(0, 80), undefined]; } } if (!res) return undefined; if (res.code === 1 && res.answer) return [res.question || undefined, res.answer]; return [res.msg || 'AI题库请求失败', undefined]; };";return JSON.stringify([{name:'AI 题库（本地）',homepage:location.origin+'/health',url,method:'post',contentType:'json',type:type==='gm'?'GM_xmlhttpRequest':'fetch',headers:{'Content-Type':'application/json'},data:{title:'\${title}',type:'\${type}',options:'\${options}'},handler}],null,2);}
function renderWrapper(){$('wrapperOut').textContent=buildWrapper($('wrapperType').value);}
async function load(){const d=await api('/api/config');fill(d.config);}
async function save(){$('saveBtn').disabled=true;$('saveState').textContent='保存中…';try{const d=await api('/api/config',{method:'POST',body:JSON.stringify(collect())});fill(d.config);$('saveState').textContent='已保存 '+new Date().toLocaleTimeString();}catch(e){$('saveState').textContent='保存失败：'+e.message;}finally{$('saveBtn').disabled=false;}}
async function test(){$('testBtn').disabled=true;$('testState').textContent='请求中…';$('testOut').style.display='none';try{const d=await api('/api/test',{method:'POST',body:JSON.stringify({title:$('testTitle').value,type:$('testType').value,options:$('testOptions').value})});$('testState').textContent=d.code===1?('OK · '+d.ms+'ms'):'失败';$('testOut').textContent=JSON.stringify(d,null,2);$('testOut').style.display='block';}catch(e){$('testState').textContent='失败：'+e.message;}finally{$('testBtn').disabled=false;}}
async function copy(){try{await navigator.clipboard.writeText(buildWrapper($('wrapperType').value));$('copyState').textContent='已复制';}catch(e){$('copyState').textContent='复制失败，请手动全选';}setTimeout(()=>$('copyState').textContent='',2500);}
$('saveBtn').onclick=save;$('testBtn').onclick=test;$('copyBtn').onclick=copy;$('wrapperType').onchange=renderWrapper;
load().catch(e=>{$('status').textContent='加载失败：'+e.message;});
</script></body></html>`;

/* ---------------------------- HTTP ---------------------------- */

const CORS = {
	'Access-Control-Allow-Origin': '*',
	'Access-Control-Allow-Headers': '*',
	'Access-Control-Allow-Methods': 'POST, GET, OPTIONS'
};

function sendJson(res, status, payload) {
	res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...CORS });
	res.end(JSON.stringify(payload));
}

function readBody(req) {
	return new Promise((resolve, reject) => {
		let raw = '';
		req.on('data', (c) => {
			raw += c;
			if (raw.length > 1_000_000) reject(new Error('请求体过大'));
		});
		req.on('end', () => resolve(raw));
		req.on('error', reject);
	});
}

function parseParams(url, rawBody) {
	const out = {};
	for (const [k, v] of url.searchParams) out[k] = v;
	if (rawBody) {
		try {
			Object.assign(out, JSON.parse(rawBody));
		} catch {
			try {
				for (const [k, v] of new URLSearchParams(rawBody)) out[k] = v;
			} catch {}
		}
	}
	return out;
}

const server = http.createServer(async (req, res) => {
	const url = new URL(req.url, `http://127.0.0.1:${PORT}`);

	if (req.method === 'OPTIONS') {
		res.writeHead(204, CORS);
		return res.end();
	}

	if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
		res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
		return res.end(CONSOLE_HTML);
	}

	if (url.pathname === '/health') {
		return sendJson(res, 200, {
			code: 1,
			ok: true,
			provider: config.provider,
			model: config.model,
			apiKeyConfigured: Boolean(config.apiKey),
			cacheSize: Object.keys(cache).length
		});
	}

	if (url.pathname === '/api/config') {
		if (req.method === 'GET') {
			const { apiKey, ...rest } = config;
			return sendJson(res, 200, { code: 1, config: { ...rest, hasApiKey: Boolean(apiKey) } });
		}
		if (req.method === 'POST') {
			const patch = JSON.parse((await readBody(req)) || '{}');
			saveConfig(patch);
			const { apiKey, ...rest } = config;
			return sendJson(res, 200, { code: 1, config: { ...rest, hasApiKey: Boolean(apiKey) } });
		}
		return sendJson(res, 405, { code: 0, msg: 'Method Not Allowed' });
	}

	if (url.pathname === '/api/test' && req.method === 'POST') {
		const body = JSON.parse((await readBody(req)) || '{}');
		const title = cleanTitle(body.title);
		if (!title) return sendJson(res, 200, { code: 0, msg: '题目为空' });
		const started = Date.now();
		try {
			const { answer, reason } = await answerQuestion({
				title,
				type: String(body.type || 'single'),
				options: String(body.options || ''),
				images: normalizeImages(body.images)
			});
			return sendJson(res, 200, { code: 1, question: title, answer, reason, ms: Date.now() - started });
		} catch (e) {
			return sendJson(res, 200, { code: 0, msg: '试答失败：' + e.message });
		}
	}

	if (url.pathname === '/search') {
		const raw = await readBody(req);
		const params = parseParams(url, raw);
		if (req.method === 'HEAD' || (req.method === 'GET' && !params.title && !params.question)) {
			return sendJson(res, 200, { code: 1, ok: true });
		}
		const rawTitle = String(params.title ?? params.question ?? '');
		const title = cleanTitle(rawTitle);
		if (!title) return sendJson(res, 200, { code: 0, msg: '题目为空：没收到 title 参数' });

		const q = {
			title,
			type: String(params.type || '').trim(),
			options: typeof params.options === 'string' ? params.options : JSON.stringify(params.options ?? ''),
			images: normalizeImages(params.images ?? params.image ?? params.pics)
		};
		const hasImages = q.images.length > 0;
		const key = cacheKeyOf(['v3', config.answerFormat, title, q.type, q.options].join('|'));
		if (config.cache && cache[key] && !hasImages) {
			return sendJson(res, 200, { code: 1, question: rawTitle, answer: cache[key], cached: true });
		}
		try {
			const { answer, reason } = await answerQuestion(q);
			if (!answer) return sendJson(res, 200, { code: 0, msg: reason || 'AI 返回空答案' });
			if (config.cache && !hasImages) {
				cache[key] = answer;
				persistCache();
			}
			return sendJson(res, 200, { code: 1, question: rawTitle, answer, reason, cached: false });
		} catch (e) {
			return sendJson(res, 200, { code: 0, msg: 'AI 题库出错：' + e.message });
		}
	}

	return sendJson(res, 404, { code: 0, msg: 'Not Found' });
});

server.listen(PORT, '127.0.0.1', () => {
	const url = `http://127.0.0.1:${PORT}/`;
	console.log('==============================================');
	console.log(' OCS AI 题库（本地版）已启动');
	console.log(' 控制台：' + url);
	console.log(' 模型：' + config.provider + ' / ' + config.model);
	console.log(' API Key：' + (config.apiKey ? '已配置' : '未配置（请在控制台填写）'));
	console.log('==============================================');
	if (config.openBrowser !== false) {
		const cmd = process.platform === 'win32' ? `start "" "${url}"` : process.platform === 'darwin' ? `open "${url}"` : `xdg-open "${url}"`;
		exec(cmd, () => {});
	}
});
