/**
 * AI 题库服务（零依赖，Node 18+）
 *
 * 用途：把 OCS「题库配置（AnswererWrapper）」的请求转给大模型，让每道题都由 AI 根据
 * 题目 + 选项作答，再把答案按 OCS 需要的格式返回。
 *
 * 启动： node server.mjs      （或双击 start.cmd）
 * 接口： POST /search  { title, type, options }  ->  { code, question, answer, msg, cached }
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_PATH = path.join(__dirname, 'config.json');
const CACHE_PATH = path.join(__dirname, 'cache.json');

const config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
const PORT = Number(process.env.PORT || config.port || 8787);
/** 允许用环境变量临时切换（AI_PROVIDER=mock 可离线自检） */
const PROVIDER = String(process.env.AI_PROVIDER || config.provider || '').toLowerCase();

/* ------------------------------- 缓存 ------------------------------- */

let cache = {};
try {
	if (config.cache && fs.existsSync(CACHE_PATH)) cache = JSON.parse(fs.readFileSync(CACHE_PATH, 'utf8'));
} catch (e) {
	console.warn('[cache] 读取失败，忽略：', e.message);
}
let saveTimer = null;
function persistCache() {
	if (!config.cache) return;
	clearTimeout(saveTimer);
	saveTimer = setTimeout(() => {
		try {
			fs.writeFileSync(CACHE_PATH, JSON.stringify(cache, null, 2));
		} catch (e) {
			console.warn('[cache] 写入失败：', e.message);
		}
	}, 500);
}
const cacheKey = (q) => crypto.createHash('sha1').update(q).digest('hex').slice(0, 16);

/* ---------------------------- 题目预处理 ---------------------------- */

/** 去掉 【单选题】 之类的前缀和多余空白，避免污染提示词 */
function cleanTitle(title) {
	return String(title || '')
		.replace(/^\s*[【\[][^】\]]{1,8}[】\]]\s*/, '')
		.replace(/\s+/g, ' ')
		.trim();
}

/** 解析 "A. 选项内容\nB、选项内容" -> { A: '选项内容', ... } 与原始行数组 */
function parseOptions(options) {
	const lines = String(options || '')
		.split('\n')
		.map((s) => s.trim())
		.filter(Boolean);
	const map = {};
	for (const line of lines) {
		const m = line.match(/^([A-Za-z])\s*[.、．:：)）]\s*(.*)$/);
		if (m) map[m[1].toUpperCase()] = m[2].trim();
	}
	return { lines, map };
}

/* ------------------------------ 提示词 ------------------------------ */

const TYPE_TEXT = {
	single: '单选题（只有一个正确选项）',
	multiple: '多选题（可能有一个或多个正确选项）',
	judgement: '判断题（从选项中选出正确的一个）',
	completion: '填空题（没有选项，直接给出答案文本）'
};

function buildMessages({ title, type, options }) {
	const { lines } = parseOptions(options);
	const typeDesc = TYPE_TEXT[type] || '未知题型，按题目内容判断';

	const system = [
		'你是一个严谨的考试答题助手。',
		'你只会收到一道题目和它的选项，必须基于学科知识独立作答，不要臆造题目外的信息。',
		'最终只输出一个 JSON 对象，不要输出 markdown 代码块、不要输出解释。'
	].join('\n');

	const user = [
		`题型：${typeDesc}`,
		`题目：${title}`,
		lines.length ? `选项：\n${lines.join('\n')}` : '选项：（无，填空题）',
		'',
		'作答规则：',
		'1. 单选题/判断题：只选一个最正确的选项，输出该选项的字母。',
		'2. 多选题：列出所有正确选项的字母（按字母序）。',
		'3. 填空题：直接给出最终答案文本（尽量简短、与标准答案一致）。',
		'4. 如果题目或选项明显不完整、无法作答，letters 返回空数组，并在 reason 说明。',
		'',
		'输出格式：',
		'{"letters":["A"],"text":"","reason":"一句话理由"}',
		'- letters：正确选项字母数组（单选/判断仅 1 个，多选可多个，填空题可为空）',
		'- text：填空题答案；单选题可留空',
		'- reason：不超过 30 字'
	].join('\n');

	return [
		{ role: 'system', content: system },
		{ role: 'user', content: user }
	];
}

/* ----------------------------- 模型调用 ----------------------------- */

function mockAnswer(type) {
	if (type === 'multiple') return { letters: ['A', 'C'], text: '', reason: 'mock 多选' };
	if (type === 'completion') return { letters: [], text: 'mock 填空答案', reason: 'mock 填空' };
	return { letters: ['A'], text: '', reason: 'mock 单选' };
}

function extractJson(text) {
	const raw = String(text || '').trim();
	const direct = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
	const candidate = direct ? direct[1].trim() : raw;
	try {
		return JSON.parse(candidate);
	} catch {}
	const start = candidate.indexOf('{');
	const end = candidate.lastIndexOf('}');
	if (start >= 0 && end > start) {
		try {
			return JSON.parse(candidate.slice(start, end + 1));
		} catch {}
	}
	return null;
}

async function askAI({ title, type, options }) {
	if (PROVIDER === 'mock') return mockAnswer(type);

	const apiKey = process.env.AI_API_KEY || config.apiKey;
	if (!apiKey) {
		throw new Error('未配置 API Key：请在 config.json 的 apiKey 里填入，或设置环境变量 AI_API_KEY');
	}

	const body = {
		model: config.model,
		temperature: config.temperature ?? 0,
		max_tokens: config.maxTokens ?? 300,
		messages: buildMessages({ title, type, options })
	};
	if (config.jsonMode) body.response_format = { type: 'json_object' };

	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), config.timeoutMs || 45000);
	let res;
	try {
		res = await fetch(`${String(config.baseURL).replace(/\/+$/, '')}/chat/completions`, {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json',
				Authorization: `Bearer ${apiKey}`
			},
			body: JSON.stringify(body),
			signal: controller.signal
		});
	} finally {
		clearTimeout(timer);
	}

	const text = await res.text();
	if (!res.ok) throw new Error(`AI 接口 ${res.status}：${text.slice(0, 200)}`);

	let data;
	try {
		data = JSON.parse(text);
	} catch {
		throw new Error(`AI 返回非 JSON：${text.slice(0, 200)}`);
	}
	const content = data?.choices?.[0]?.message?.content;
	const parsed = extractJson(content);
	if (!parsed) throw new Error(`无法解析模型输出：${String(content).slice(0, 200)}`);
	return parsed;
}

/* ----------------------------- 答案归一化 ----------------------------- */

const joinMulti = (list) => list.join('#');

function normalizeAnswer(parsed, { type, options }) {
	const { map } = parseOptions(options);
	let letters = Array.isArray(parsed.letters)
		? parsed.letters.map((x) => String(x).trim().toUpperCase()).filter(Boolean)
		: String(parsed.letters || '')
				.toUpperCase()
				.split(/[\s,，#]+/)
				.filter(Boolean);
	letters = [...new Set(letters)].sort();
	// 多选才保留多个，单选/判断只取第一个
	if (type !== 'multiple' && letters.length > 1) letters = letters.slice(0, 1);

	const text = String(parsed.text || '').trim();

	if (type === 'completion') {
		if (text) return text;
		return letters.map((l) => map[l]).filter(Boolean).join('#');
	}

	if (!letters.length) return text;

	if (config.answerFormat === 'text') {
		const list = letters.map((l) => map[l]).filter(Boolean);
		if (list.length) return joinMulti(list);
	}
	return joinMulti(letters);
}

/* ------------------------------- 服务 ------------------------------- */

function sendJson(res, status, payload) {
	const body = JSON.stringify(payload);
	res.writeHead(status, {
		'Content-Type': 'application/json; charset=utf-8',
		'Access-Control-Allow-Origin': '*',
		'Access-Control-Allow-Headers': '*',
		'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
		'Access-Control-Allow-Private-Network': 'true',
		'Cache-Control': 'no-store'
	});
	res.end(body);
}

function readBody(req) {
	return new Promise((resolve, reject) => {
		let raw = '';
		req.on('data', (chunk) => {
			raw += chunk;
			if (raw.length > 1_000_000) reject(new Error('请求体过大'));
		});
		req.on('end', () => resolve(raw));
		req.on('error', reject);
	});
}

const server = http.createServer(async (req, res) => {
	const url = new URL(req.url, `http://127.0.0.1:${PORT}`);

	if (req.method === 'OPTIONS') {
		res.writeHead(204, {
			'Access-Control-Allow-Origin': '*',
			'Access-Control-Allow-Headers': '*',
			'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
			'Access-Control-Allow-Private-Network': 'true',
			'Access-Control-Max-Age': '86400'
		});
		return res.end();
	}

	if (url.pathname === '/health') {
		return sendJson(res, 200, {
			code: 1,
			ok: true,
			provider: PROVIDER,
			model: config.model,
			apiKeyConfigured: Boolean(process.env.AI_API_KEY || config.apiKey),
			cacheSize: Object.keys(cache).length
		});
	}

	if (url.pathname !== '/search') return sendJson(res, 404, { code: 0, msg: 'Not Found' });

	let payload;
	try {
		const raw = await readBody(req);
		payload = raw ? JSON.parse(raw) : {};
	} catch (e) {
		return sendJson(res, 200, { code: 0, msg: '请求体不是合法 JSON：' + e.message });
	}

	const title = cleanTitle(payload.title ?? payload.question);
	const options = typeof payload.options === 'string' ? payload.options : JSON.stringify(payload.options ?? '');
	const type = String(payload.type || '').trim();
	const rawTitle = String(payload.title ?? payload.question ?? '');

	if (!title) return sendJson(res, 200, { code: 0, msg: '题目为空' });

	const key = cacheKey([title, type, options].join('|'));
	if (config.cache && cache[key]) {
		console.log(`[cache] ${title.slice(0, 40)}`);
		return sendJson(res, 200, { code: 1, question: rawTitle, answer: cache[key], cached: true });
	}

	const started = Date.now();
	try {
		const parsed = await askAI({ title, type, options });
		const answer = normalizeAnswer(parsed, { type, options });
		if (!answer) {
			const msg = parsed?.reason ? `AI 无法确定答案：${parsed.reason}` : 'AI 返回空答案';
			console.log(`[skip] ${title.slice(0, 40)} | ${msg}`);
			return sendJson(res, 200, { code: 0, msg });
		}
		if (config.cache) {
			cache[key] = answer;
			persistCache();
		}
		const ms = Date.now() - started;
		console.log(`[ok] ${ms}ms | ${title.slice(0, 40)} => ${answer}`);
		return sendJson(res, 200, { code: 1, question: rawTitle, answer, reason: parsed?.reason ?? '', cached: false });
	} catch (e) {
		console.log(`[err] ${title.slice(0, 40)} | ${e.message}`);
		return sendJson(res, 200, { code: 0, msg: 'AI 题库出错：' + e.message });
	}
});

server.listen(PORT, '127.0.0.1', () => {
	console.log('==============================================');
	console.log(' AI 题库服务已启动');
	console.log(`   地址：http://127.0.0.1:${PORT}`);
	console.log(`   模型：${PROVIDER} / ${config.model}`);
	console.log(`   API Key：${process.env.AI_API_KEY || config.apiKey ? '已配置' : '未配置（先用 AI_PROVIDER=mock 自检）'}`);
	console.log('   自检：http://127.0.0.1:' + PORT + '/health');
	console.log('==============================================');
});
