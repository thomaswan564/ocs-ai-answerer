/**
 * OCS AI 题库 Worker（含网页设定台）
 *
 * 路由：
 *   GET  /            设定台（前端页面，见 admin.html）
 *   GET  /api/settings 读取目前设定（需 token）
 *   POST /api/settings 储存设定（需 token）
 *   POST /api/test     用目前设定试答一题（需 token，不走快取）
 *   POST /search       正式搜题（OCS 用）
 *   GET  /health       健康检查
 *   GET  /last         最近一次请求（排查用）
 *
 * 设定存于 KV（binding: OCS_SETTINGS），未设定时用 wrangler.toml 的 [vars] 预设值。
 */
import ADMIN_HTML from './admin.page.js';

const TYPE_TEXT = {
	single: '单选题（只有一个正确选项）',
	multiple: '多选题（可能有一个或多个正确选项）',
	judgement: '判断题（从选项中选出正确的一个）',
	completion: '填空题（没有选项，直接给出答案文本）'
};

const DEFAULT_SYSTEM_PROMPT = [
	'你是一个严谨的考试答题助手。',
	'你只会收到一道题目和它的选项，必须基于学科知识独立作答，不要臆造题目外的信息。',
	'如果题目来自高校思政课（如《思想道德与法治》），请按教材的规范表述判断。',
	'【读图规则】题目或选项里的图片可能是公式/表达式截图、函数图像、几何图或表格，不一定是普通照片。',
	'- 公式/表达式图：逐字符转写为 LaTeX（含上下标、分式、根号、积分、极限、导数、矩阵），再据此计算；不要把公式当成「无法辨认的图像」。',
	'- 函数/坐标图：读取坐标轴、刻度、关键点、曲线单调性、渐近线等，再求切线/法线/极限等。',
	'- 多张图片按出现顺序对应 [图片1]、[图片2]…；题目中若有图片链接，也按顺序对应附加图片。',
	'- 禁止用「无法辨认图片」「看不清」作为不答的理由：必须写出最可能的读法并完成作答。',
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
	'4. 如果题目或选项明显不完整、无法作答，letters 返回空数组，并在 reason 说明。',
	'5. 含图片的数学题：先识别图片中的表达式/坐标/图形信息并转写为文字或 LaTeX，再计算；不能用「图片看不出来」代替作答。',
	'',
	'输出格式：',
	'{"letters":["A"],"text":"","reason":"一句话理由"}',
	'- letters：正确选项字母数组（单选/判断仅 1 个，多选可多个，填空题可为空）',
	'- text：填空题答案；单选题可留空',
	'- reason：不超过 30 字'
].join('\n');

const MODEL_OPTIONS = [
	'@cf/qwen/qwen3.8-27b',
	'@cf/meta/llama-3.3-70b-instruct-fp8-fast',
	'@cf/meta/llama-4-scout-17b-16e-instruct',
	'@cf/mistralai/mistral-small-3.1-24b-instruct',
	'@cf/openai/gpt-oss-120b',
	'@cf/openai/gpt-oss-20b',
	'@cf/google/gemma-4-26b-a4b-it',
	'@cf/qwen/qwen2.5-coder-32b-instruct'
];

/* ------------------------------ 工具 ------------------------------ */

function hash(str) {
	let h = 0x811c9dc5;
	for (let i = 0; i < str.length; i++) {
		h ^= str.charCodeAt(i);
		h = Math.imul(h, 0x01000193) >>> 0;
	}
	return h.toString(16).padStart(8, '0');
}

function corsHeaders(request) {
	const origin = request.headers.get('Origin');
	const reqHeaders = request.headers.get('Access-Control-Request-Headers');
	return {
		...(origin ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' } : { 'Access-Control-Allow-Origin': '*' }),
		'Access-Control-Allow-Credentials': 'true',
		'Access-Control-Allow-Headers': reqHeaders || '*',
		'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
		'Access-Control-Allow-Private-Network': 'true',
		'Access-Control-Max-Age': '86400'
	};
}

function json(body, status = 200, cors = {}) {
	return new Response(JSON.stringify(body ?? null), {
		status,
		headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...cors }
	});
}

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
		// 形如 "A.甲 B.乙 C.丙 D.丁"（字母前缀连在一行）
		if (/[A-Za-z]\s*[.、．:：)）]/.test(line)) {
			const parts = line
				.split(/(?=[A-Za-z]\s*[.、．:：)）])/)
				.map((s) => s.trim())
				.filter(Boolean);
			if (parts.length > 1) lines = parts;
		}
		// 形如 "肉类 电子产品 水果刀 化妆品"（无字母、空格分隔）
		if (lines.length === 1) {
			const byMultiSpace = line.split(/\s{2,}|\t/).map((s) => s.trim()).filter(Boolean);
			if (byMultiSpace.length > 1) {
				lines = byMultiSpace;
			} else {
				const chunks = line.split(/\s+/).map((s) => s.trim()).filter(Boolean);
				// 每段都很短（中文选项常见）才认为是多个选项，避免误拆长句子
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
	// 选项没有字母前缀（如「正确 / 错误」）时按位置补 A/B/C…
	const lettered = Object.keys(map).length > 0;
	if (!lettered) lines.forEach((line, i) => (map[String.fromCharCode(65 + i)] = line.trim()));
	return { lines, map, lettered };
}

/** 图片题上限：最多 3 张、每张约 2MB（base64 长度按 0.75 折算） */
const VISION_MAX_IMAGES = 3;
const VISION_MAX_BYTES = 2 * 1024 * 1024;

/** 把 OCS 传来的 images 统一成 data URL 阵列；不合法或过大的直接忽略 */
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
		if (typeof item === 'string') {
			url = item.trim();
		} else if (item && typeof item === 'object') {
			if (typeof item.data === 'string') {
				const mime = item.mime || item.mimeType || 'image/png';
				url = item.data.startsWith('data:') ? item.data : 'data:' + mime + ';base64,' + item.data;
			} else if (typeof item.url === 'string') {
				url = item.url.trim();
			} else if (typeof item.base64 === 'string') {
				url = 'data:image/png;base64,' + item.base64;
			}
		}
		if (!/^data:image\/(png|jpe?g|webp|gif);base64,/i.test(url)) continue;
		if (url.length * 0.75 > VISION_MAX_BYTES) continue;
		out.push(url);
	}
	return out;
}

/** 从题目／选项文字里找出图片网址（OCS 未开图片题优化时，图片会以 URL 形式留在文字中） */
function extractImageUrls(text) {
	const s = String(text || '');
	const re = /https?:\/\/[^\s"'<>()]+?\.(?:png|jpe?g|webp|gif)(?:\?[^\s"'<>()]*)?/gi;
	const found = s.match(re) || [];
	const out = [];
	for (const u of found) {
		const clean = u.replace(/[.,;:]+$/, '');
		if (!out.includes(clean)) out.push(clean);
		if (out.length >= VISION_MAX_IMAGES) break;
	}
	return out;
}

/** 阻挡内网位址，避免 SSRF */
function isSafeImageUrl(raw) {
	try {
		const u = new URL(raw);
		if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
		const host = u.hostname.toLowerCase();
		if (host === 'localhost' || host.endsWith('.local')) return false;
		if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
			const [a, b] = host.split('.').map(Number);
			if (a === 10 || a === 127 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254)) {
				return false;
			}
		}
		return true;
	} catch {
		return false;
	}
}

/** 伺服器端抓图 → data URL；失败回 null（不影响文字作答） */
async function fetchImageAsDataUrl(raw) {
	if (!isSafeImageUrl(raw)) return null;
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), 6000);
	try {
		// 部分图床（超星等）会检查 Referer；带上同网域或常见来源
		const referer = (() => {
			try {
				const h = new URL(raw).hostname;
				if (h.endsWith('chaoxing.com')) return 'https://mooc1.chaoxing.com/';
				return new URL(raw).origin + '/';
			} catch {
				return '';
			}
		})();
		const res = await fetch(raw, {
			signal: controller.signal,
			headers: {
				'User-Agent':
					'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
				Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
				'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
				Referer: referer
			}
		});
		if (!res.ok) {
			console.log('[image] fetch failed', res.status, raw.slice(0, 120));
			return null;
		}
		const type = (res.headers.get('content-type') || '').toLowerCase();
		if (!type.startsWith('image/')) return null;
		const buf = await res.arrayBuffer();
		if (buf.byteLength > VISION_MAX_BYTES) return null;
		const bytes = new Uint8Array(buf);
		let binary = '';
		const chunk = 0x8000;
		for (let i = 0; i < bytes.length; i += chunk) {
			binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
		}
		return 'data:' + type.split(';')[0] + ';base64,' + btoa(binary);
	} catch {
		return null;
	} finally {
		clearTimeout(timer);
	}
}

/** 没有 images 时，尝试从题目／选项内的图片网址补救（最多 2 张） */
async function resolveImagesFromText(q) {
	if (Array.isArray(q.images) && q.images.length) return q.images;
	const urls = extractImageUrls([q.title, q.options].filter(Boolean).join('\n')).slice(0, 2);
	if (!urls.length) return [];
	const results = await Promise.all(urls.map((u) => fetchImageAsDataUrl(u)));
	return results.filter(Boolean);
}

/** 音频上限 8MB */
const AUDIO_MAX_BYTES = 8 * 1024 * 1024;

/** 从文字中找出音频网址 */
function extractAudioUrls(text) {
	const s = String(text || '');
	const re = /https?:\/\/[^\s"'<>()]+?\.(?:mp3|wav|m4a|ogg|aac|flac|opus|webm)(?:\?[^\s"'<>()]*)?/gi;
	// 「音频 <url>」标记：不管有没有副档名都收（超星 status 链接可能没有 .mp3）
	const marked = (s.match(/音[频頻]\s*(https?:\/\/[^\s"'<>]+)/gi) || []).map((m) => m.replace(/^音[频頻]\s*/i, ''));
	const found = (s.match(re) || []).concat(marked);
	const out = [];
	for (const u of found) {
		const clean = u.replace(/[.,;:]+$/, '');
		if (!out.includes(clean)) out.push(clean);
		if (out.length >= 1) break;
	}
	return out;
}

/** 抓音频并转成 base64 */
async function fetchAudioBase64(raw) {
	if (!isSafeImageUrl(raw)) return null;
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), 12000);
	try {
		const res = await fetch(raw, {
			signal: controller.signal,
			headers: {
				'User-Agent':
					'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
				Accept: 'audio/*,*/*;q=0.8',
				Referer: (() => {
					try {
						return new URL(raw).origin + '/';
					} catch {
						return '';
					}
				})()
			}
		});
		if (!res.ok) {
			console.log('[audio] fetch failed', res.status, raw.slice(0, 120));
			return null;
		}
		const buf = await res.arrayBuffer();
		if (buf.byteLength > AUDIO_MAX_BYTES) return null;
		const bytes = new Uint8Array(buf);
		let binary = '';
		const chunk = 0x8000;
		for (let i = 0; i < bytes.length; i += chunk) {
			binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
		}
		const mime = (res.headers.get('content-type') || 'audio/mpeg').split(';')[0].trim().toLowerCase();
		return { b64: btoa(binary), mime };
	} catch {
		return null;
	} finally {
		clearTimeout(timer);
	}
}

/** base64 → Uint8Array */
function base64ToBytes(b64) {
	const bin = atob(b64);
	const bytes = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
	return bytes;
}

/** mime → 副档名（OpenAI Whisper 依副档名判断格式，错副档名会回 400） */
function audioExt(mime) {
	const m = String(mime || '').toLowerCase();
	if (m.includes('wav')) return { ext: 'wav', type: 'audio/wav' };
	if (m.includes('mpeg') || m.includes('mp3')) return { ext: 'mp3', type: 'audio/mpeg' };
	if (m.includes('ogg')) return { ext: 'ogg', type: 'audio/ogg' };
	if (m.includes('mp4') || m.includes('m4a')) return { ext: 'm4a', type: 'audio/mp4' };
	if (m.includes('webm')) return { ext: 'webm', type: 'audio/webm' };
	if (m.includes('flac')) return { ext: 'flac', type: 'audio/flac' };
	if (m.includes('aac')) return { ext: 'aac', type: 'audio/aac' };
	return { ext: 'mp3', type: 'audio/mpeg' };
}

/** 用外部 OpenAI 相容的 /audio/transcriptions 转录 */
async function transcribeExternal(settings, base64, mime) {
	const base = String(settings.asrBaseURL || 'https://api.openai.com/v1').replace(/\/+$/, '');
	const bytes = base64ToBytes(base64);
	const fmt = audioExt(mime);
	const form = new FormData();
	form.append('model', settings.asrModel || 'whisper-1');
	form.append('file', new Blob([bytes], { type: fmt.type }), 'audio.' + fmt.ext);
	if (settings.asrLanguage) form.append('language', settings.asrLanguage);

	const res = await fetch(base + '/audio/transcriptions', {
		method: 'POST',
		headers: { Authorization: 'Bearer ' + settings.asrApiKey },
		body: form
	});
	const raw = await res.text();
	if (!res.ok) throw new Error('ASR ' + res.status + '：' + raw.slice(0, 160));
	let data = null;
	try {
		data = JSON.parse(raw);
	} catch {}
	if (data && typeof data.text === 'string') return data.text.trim();
	return String(raw || '').trim();
}

/** 转录：有外部 ASR key 就用外部，否则用 Workers AI Whisper */
async function transcribeAudio(settings, base64, mime) {
	if (settings.asrApiKey) return transcribeExternal(settings, base64, mime);
	if (!currentAI) return '';
	const model = settings.transcribeModel || '@cf/openai/whisper-large-v3-turbo';
	const res = await currentAI.run(model, { audio: base64 });
	const text = typeof res === 'string' ? res : res?.text || res?.response || '';
	return String(text || '').trim();
}

/** 把请求里的 audio / audios 参数正规化成 base64（支援 data URL 与 http 网址） */
async function resolveAudioParam(input) {
	let list = input;
	if (typeof list === 'string') {
		const s = list.trim();
		if (!s) return '';
		try {
			list = JSON.parse(s);
		} catch {
			list = [s];
		}
	}
	if (!Array.isArray(list)) return '';
	const first = list[0];
	let url = '';
	if (typeof first === 'string') url = first.trim();
	else if (first && typeof first === 'object') {
		if (typeof first.data === 'string') {
			const mime = first.mime || first.mimeType || 'audio/mpeg';
			url = first.data.startsWith('data:') ? first.data : 'data:' + mime + ';base64,' + first.data;
		} else if (typeof first.url === 'string') url = first.url.trim();
		else if (typeof first.base64 === 'string') url = 'data:audio/mpeg;base64,' + first.base64;
	}
	if (!url) return '';

	const m = url.match(/^data:(audio\/[^;]+);base64,(.+)$/i);
	if (m) return { b64: m[2], mime: m[1] };
	return (await fetchAudioBase64(url)) || null;
}

/** 没有 audio 参数时，从题目文字里的音频网址补救并转录 */
async function resolveTranscriptFromText(settings, q) {
	if (settings.audioEnabled === false) return '';
	if (q.transcript) return q.transcript;

	const urls = extractAudioUrls([q.title, q.options].filter(Boolean).join('\n'));
	if (!urls.length) {
		q.audioNote = 'no-audio-url';
		return '';
	}
	if (!currentAI && !settings.asrApiKey) {
		q.audioNote = 'no-ai-binding';
		return '';
	}

	const audio = await fetchAudioBase64(urls[0]);
	if (!audio) {
		q.audioNote = 'fetch-failed';
		return '';
	}

	try {
		const text = await transcribeAudio(settings, audio.b64, audio.mime);
		if (text) {
			q.audioNote = 'ok';
			console.log('[audio] transcript chars', text.length);
			return text;
		}
		q.audioNote = 'empty-transcript';
		return '';
	} catch (e) {
		q.audioNote = 'transcribe-error: ' + (e && e.message);
		console.log('[audio] transcribe failed', e && e.message);
		return '';
	}
}

function parseParams(request, url, rawBody) {
	const contentType = (request.headers.get('content-type') || '').toLowerCase();
	const out = {};
	let parsedBody = {};
	if (rawBody) {
		const text = rawBody.trim();
		if (text.startsWith('{') || text.startsWith('[')) {
			try {
				parsedBody = JSON.parse(text);
			} catch {}
		}
		if (!Object.keys(parsedBody).length) {
			try {
				const sp = new URLSearchParams(text);
				const obj = {};
				for (const [k, v] of sp) obj[k] = v;
				if (Object.keys(obj).length) parsedBody = obj;
			} catch {}
		}
		if (!Object.keys(parsedBody).length && /json/.test(contentType)) {
			try {
				parsedBody = JSON.parse(text);
			} catch {}
		}
	}
	for (const [k, v] of url.searchParams) out[k] = v;
	if (parsedBody && typeof parsedBody === 'object') Object.assign(out, parsedBody);
	return { params: out, contentType };
}

/* ----------------------------- 设定 ----------------------------- */

function defaultSettings(env) {
	return {
		provider: env.AI_API_KEY ? 'external' : 'cloudflare',
		cfModel: env.CF_MODEL || '@cf/qwen/qwen3.8-27b',
		cfFallback: env.CF_MODEL_FALLBACK || '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
		baseURL: env.AI_BASE_URL || 'https://api.deepseek.com',
		extModel: env.AI_MODEL || 'deepseek-chat',
		apiKey: env.AI_API_KEY || '',
		cfAccountId: env.CF_ACCOUNT_ID || '',
		cfAnalyticsToken: env.CF_ANALYTICS_TOKEN || '',
		jsonMode: String(env.JSON_MODE ?? '1') !== '0',
		temperature: 0,
		maxTokens: Number(env.MAX_TOKENS || 512),
		answerFormat: env.ANSWER_FORMAT || 'text',
		consensus: String(env.CONSENSUS ?? '0') === '1',
		consensusThreshold: Number(env.CONSENSUS_THRESHOLD || 0.75),
		voting: false,
		votingModels: ['@cf/qwen/qwen3.8-27b', '@cf/meta/llama-3.3-70b-instruct-fp8-fast', '@cf/mistralai/mistral-small-3.1-24b-instruct'],
		cache: true,
		// 填空题专用模型（留空＝沿用主模型）；思考型模型容易截断，建议填非思考模型
		completionModel: env.COMPLETION_MODEL || '',
		// 听力题：抓音频 → Whisper 转录 → 当文字作答
		audioEnabled: true,
		transcribeModel: env.CF_TRANSCRIBE_MODEL || '@cf/openai/whisper-large-v3-turbo',
		// 外部语音转录（OpenAI 相容 /audio/transcriptions）；设定后优先使用
		asrBaseURL: env.ASR_BASE_URL || '',
		asrApiKey: env.ASR_API_KEY || '',
		asrModel: env.ASR_MODEL || 'whisper-1',
		// 图片题：把 OCS 传来的图片交给视觉模型
		visionEnabled: true,
		visionModel: env.CF_VISION_MODEL || '@cf/meta/llama-4-scout-17b-16e-instruct',
		extVisionModel: env.AI_VISION_MODEL || '',
		// 答题记录（错题本）：关掉后完全不写 KV，省配额
		logEnabled: true,
		// 自动清理：答题记录只保留最近 N 天（0 = 不按时间清理，仅保留 300 条上限）
		autoCleanDays: 7,
		systemPrompt: DEFAULT_SYSTEM_PROMPT,
		userTemplate: DEFAULT_USER_TEMPLATE
	};
}

async function loadSettings(env) {
	const base = defaultSettings(env);
	if (!env.OCS_SETTINGS) {
		const cached = await cacheGetSettings();
		return cached ? { ...base, ...cached } : base;
	}
	try {
		const raw = await env.OCS_SETTINGS.get('config');
		if (!raw) return base;
		return { ...base, ...JSON.parse(raw) };
	} catch {
		return base;
	}
}

async function saveSettings(env, patch) {
	const current = await loadSettings(env);
	const next = { ...current, ...patch };
	// 空字串表示「不修改 API Key」
	if (patch && patch.apiKey === '') next.apiKey = current.apiKey;
	if (env.OCS_SETTINGS) await env.OCS_SETTINGS.put('config', JSON.stringify(next));
	else await cachePutSettings(next);
	return next;
}

/** 没有 KV 绑定时，用 Cache API 暂存设定（单文件上传即可用，冷启动后可能失效） */
const SETTINGS_CACHE_KEY = new Request('https://cache.internal/settings-v1');

async function cacheGetSettings() {
	if (typeof caches === 'undefined') return null;
	try {
		const hit = await caches.default.match(SETTINGS_CACHE_KEY);
		return hit ? await hit.json() : null;
	} catch {
		return null;
	}
}

async function cachePutSettings(value) {
	if (typeof caches === 'undefined') return;
	try {
		await caches.default.put(SETTINGS_CACHE_KEY, new Response(JSON.stringify(value), { headers: { 'Cache-Control': 'max-age=2592000' } }));
	} catch {}
}

/** 设定指纹：换模型 / 换提示词 / 改参数 -> 快取自动失效 */
function settingsSignature(s) {
	return hash(
		[
			s.provider,
			s.cfModel,
			s.cfFallback,
			s.baseURL,
			s.extModel,
			s.maxTokens,
			s.temperature,
			s.answerFormat,
			s.consensus ? '1' : '0',
			s.voting ? '1:' + (s.votingModels || []).join(',') : '0',
			s.systemPrompt,
			s.userTemplate
		].join('|')
	);
}

/* ----------------------------- 提示词 ----------------------------- */

/** 数一数题目里有几个空（___ / （ ） / ( ) / [ ] / 【 】） */
function countBlanks(text) {
	const s = String(text || '');
	let n = 0;
	n += (s.match(/_{2,}|＿{2,}/g) || []).length;
	n += (s.match(/[（(]\s*[）)]/g) || []).length;
	n += (s.match(/[【\[]\s*[】\]]/g) || []).length;
	return n;
}

/** 填空答案清理：去引号、去尾标点、用 # 连接多个空 */
function cleanCompletionText(text) {
	return String(text || '')
		.split(/\s*(?:#|\r?\n|；|;)\s*/)
		.map((part) =>
			part
				.trim()
				// 去掉「1. 」「(2)」「③」这类编号
				.replace(/^[（(]?\d{1,2}[)）.、:：]\s*/, '')
				.replace(/^[①-⑳]\s*/, '')
				.replace(/^[\s"'“”「」『』]+/, '')
				.replace(/[\s"'“”「」『』]+$/, '')
				.replace(/[。．.；;，,]+$/, '')
				.trim()
		)
		.filter(Boolean)
		.join('#');
}

function buildMessages(settings, { title, type, options, force, images, transcript, ocrText }) {
	const { lines } = parseOptions(options);
	const typeText = TYPE_TEXT[type] || '未知题型，按题目内容判断';
	const optionsBlock = lines.length ? `\n${lines.join('\n')}` : '（无，填空题）';

	let user = String(settings.userTemplate || DEFAULT_USER_TEMPLATE)
		.split('{{typeText}}')
		.join(typeText)
		.split('{{title}}')
		.join(title)
		.split('{{optionsBlock}}')
		.join(optionsBlock)
		.split('{{type}}')
		.join(type || '')
		.split('{{options}}')
		.join(lines.join('\n'));

	// 填空题：按空数要求逐个给答案，并避免连字号／引号等格式问题
	if (type === 'completion') {
		const blanks = countBlanks(title);
		user += [
			'',
			blanks > 1
				? '【多空填空】本题有 ' + blanks + ' 个空，请按题目顺序给出刚好 ' + blanks + ' 个答案，全部放在同一行并用 # 分隔（例：答案1#答案2#答案3）。'
				: '【填空】只写答案本身。',
			'每个空只写答案本身：不要加连字号、引号、句号或多余空格；英文片语用空格分隔（first aid，不要写成 first-aid）。',
			'不要用换行、不要编号（1. 2.）、不要加说明文字。'
		].join('\n');
	}

	// 强制作答：用于模型第一次交白卷时的补救
	if (force) {
		user += [
			'',
			'【重要】无论题目是否完整、是否有把握，都必须给出一个答案：',
			lines.length ? 'letters 必须包含至少一个选项字母（如 ["A"]），绝对不能为空数组。' : 'text 必须给出一个最可能的答案文本，不能为空。',
			'若不确定，选你认为最可能的那个，并在 reason 里写明「不确定」。'
		].join('\n');
	}

	if (transcript) {
		user += ['', '【听力题】以下是音频的自动转录内容，请根据它作答（可能有少量错字）：', transcript].join('\n');
	}

	if (ocrText) {
		user += ['', '【圖片轉寫】以下是圖片內容的自動轉寫（公式為 LaTeX），請以此為準計算：', String(ocrText).slice(0, 2500)].join('\n');
	}

	const imgs = Array.isArray(images) ? images.filter(Boolean) : [];
	if (imgs.length) {
		user += ['', '【图片题】本题附有 ' + imgs.length + ' 张图片，请先仔细看图再作答；若图片内容与文字描述不一致，以图片为准。'].join('\n');
		if (type === 'completion') {
			user += ['', '图片通常是课文对话（Sally/Leo 之类），请先默读图中的英文句子，再逐个空填入合适的英文单词或短语。'].join('\n');
		}
	}

	const system = { role: 'system', content: settings.systemPrompt || DEFAULT_SYSTEM_PROMPT };

	if (!imgs.length) return [system, { role: 'user', content: user }];

	return [
		system,
		{
			role: 'user',
			content: [{ type: 'text', text: user }, ...imgs.map((url) => ({ type: 'image_url', image_url: { url } }))]
		}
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
	const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
	const candidate = fenced ? fenced[1].trim() : raw;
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

async function runWorkersAI(settings, q, model) {
	const hasImages = Array.isArray(q.images) && q.images.length > 0;
	const useModel = model || (hasImages ? settings.visionModel || '@cf/meta/llama-4-scout-17b-16e-instruct' : settings.cfModel);
	const res = await env_AI(settings).run(useModel, {
		messages: buildMessages(settings, q),
		temperature: Number(settings.temperature ?? 0),
		max_tokens: Number(settings.maxTokens || 512)
	});
	const content =
		typeof res === 'string'
			? res
			: res?.response ??
			  res?.choices?.[0]?.message?.content ??
			  res?.choices?.[0]?.message?.reasoning ??
			  res?.result?.response ??
			  res?.result?.choices?.[0]?.message?.content;
	const parsed = extractJson(typeof content === 'string' ? content : JSON.stringify(content));
	if (!parsed) {
		const head = String(content).replace(/\s+/g, ' ').slice(0, 100);
		throw new Error('模型没有回传 JSON（多半是思考过程太长被截断）：' + head);
	}
	return parsed;
}

// 由 handle() 注入当前请求的 env（Workers AI binding）
let currentAI = null;
function env_AI() {
	if (!currentAI) throw new Error('Workers AI 未绑定');
	return currentAI;
}

/** 从各种模型回应格式取出纯文字 */
function contentOf(res) {
	const c =
		typeof res === 'string'
			? res
			: res?.response ?? res?.choices?.[0]?.message?.content ?? res?.choices?.[0]?.message?.reasoning ?? res?.result?.response ?? res?.result?.choices?.[0]?.message?.content;
	return typeof c === 'string' ? c : c == null ? '' : JSON.stringify(c);
}

/** 自由对话（不要求 JSON），用于生成提示词建议 */
async function askRaw(settings, messages, { maxTokens = 700, temperature = 0.3, model } = {}) {
	if (settings.provider === 'external' && settings.apiKey) {
		const baseURL = String(settings.baseURL || 'https://api.deepseek.com').replace(/\/+$/, '');
		const useModel = model || settings.extVisionModel || settings.extModel || 'deepseek-chat';
		const modern = /^(gpt-5|gpt-6|o[1-9])/i.test(String(useModel));
		const body = { model: useModel, messages };
		if (modern) body.max_completion_tokens = maxTokens;
		else {
			body.temperature = temperature;
			body.max_tokens = maxTokens;
		}
		const res = await fetch(`${baseURL}/chat/completions`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${settings.apiKey}` },
			body: JSON.stringify(body)
		});
		const data = await res.json().catch(() => null);
		if (!res.ok) throw new Error(`AI 接口 ${res.status}`);
		const text = contentOf(data);
		if (!text) throw new Error('模型返回为空');
		return text;
	}
	const res = await env_AI().run(settings.cfModel || '@cf/meta/llama-3.3-70b-instruct-fp8-fast', { messages, temperature, max_tokens: maxTokens });
	const text = contentOf(res);
	if (!text) throw new Error('模型返回为空');
	return text;
}

async function runExternalAI(settings, q, opts = {}) {
	const apiKey = settings.apiKey;
	if (!apiKey) throw new Error('未配置 API Key');
	const baseURL = String(settings.baseURL || 'https://api.deepseek.com').replace(/\/+$/, '');
	const maxTokens = Number(opts.maxTokens || settings.maxTokens || 512);
	const modelName = opts.model || settings.extModel || 'deepseek-chat';
	// 新版 OpenAI 模型（gpt-5 / gpt-6 / o 系列）要用 max_completion_tokens，且不接受 temperature
	const modern = Boolean(opts.forceMaxCompletion) || /^(gpt-5|gpt-6|o[1-9])/i.test(String(modelName));
	const body = {
		model: modelName,
		messages: buildMessages(settings, q)
	};
	if (modern) body.max_completion_tokens = maxTokens;
	else body.max_tokens = maxTokens;
	if (!modern && !opts.noTemp) body.temperature = Number(settings.temperature ?? 0);
	if (settings.jsonMode) body.response_format = { type: 'json_object' };

	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), 60000);
	let res;
	try {
		res = await fetch(`${baseURL}/chat/completions`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
			body: JSON.stringify(body),
			signal: controller.signal
		});
	} finally {
		clearTimeout(timer);
	}
	const text = await res.text();
	if (!res.ok) {
		const low = text.toLowerCase();
		// 新舊模型參數不相容時自動改用另一組參數重試一次
		if (!opts.paramRetry && low.includes('max_tokens')) {
			return runExternalAI(settings, q, { ...opts, paramRetry: true, forceMaxCompletion: true });
		}
		if (!opts.paramRetry && low.includes('temperature')) {
			return runExternalAI(settings, q, { ...opts, paramRetry: true, noTemp: true });
		}
		throw new Error(`AI 接口 ${res.status}：${text.slice(0, 200)}`);
	}
	let data;
	try {
		data = JSON.parse(text);
	} catch {
		throw new Error(`AI 返回非 JSON：${text.slice(0, 200)}`);
	}
	// 推理型模型（如 deepseek 的 thinking 模式）可能只给 reasoning_content
	const choice = data?.choices?.[0];
	const message = choice?.message;
	const content = message?.content || message?.reasoning_content || '';
	const parsed = extractJson(content);
	// 解析失败（思考过程太长／被截断）→ 加大预算重试一次
	if (!parsed && !opts.retried) {
		const bigger = Math.min(4096, Math.max(maxTokens * 3, 1536));
		return runExternalAI(settings, q, { maxTokens: bigger, retried: true });
	}
	if (!parsed) throw new Error(`无法解析模型输出：${String(content).slice(0, 200)}`);
	return parsed;
}

async function askVoting(settings, q) {
	const models = (settings.votingModels || [])
		.map((m) => String(m || '').trim())
		.filter(Boolean)
		.slice(0, 5);
	if (models.length < 2) return null;

	// 選項含圖片時，文字比對容易失敗（OCS 只讀到文字），改用字母作答最穩
	const optionsHaveImage = /https?:\/\/[^\s]+?\.(?:png|jpe?g|webp|gif)(?:\?|\s|$)/i.test(String(q.options || ''));
	const format = optionsHaveImage ? 'letter' : settings.answerFormat || 'letter';
	const settled = await Promise.allSettled(models.map((m) => runWorkersAI(settings, q, m)));
	const votes = new Map();
	settled.forEach((r, i) => {
		if (r.status !== 'fulfilled') return;
		const ans = normalizeAnswer(r.value, q, format);
		if (!ans) return;
		const rec = votes.get(ans) || { count: 0, parsed: r.value, model: models[i] };
		rec.count++;
		votes.set(ans, rec);
	});
	if (!votes.size) return null;

	const ranked = [...votes.entries()].sort((a, b) => b[1].count - a[1].count);
	const [answer, info] = ranked[0];
	const tie = ranked.length > 1 && ranked[1][1].count === info.count;
	return {
		...info.parsed,
		reason: `${info.parsed?.reason || ''}（投票 ${info.count}/${settled.length}${tie ? '·平票取首选' : ''}）`.trim(),
		votedAnswer: answer
	};
}

/** 图片先做 OCR/转写（公式转 LaTeX），再交给主模型计算 */
async function ocrImages(settings, q) {
	if (!Array.isArray(q.images) || !q.images.length) return '';
	const sys =
		'你是 OCR 助手。把图片中的题目内容完整转写为文字/LaTeX：\n' +
		'- 按 [图片1]、[图片2] 的顺序；\n' +
		'- 公式用 LaTeX（含上下标、分式、根号、积分、极限、导数、矩阵）；\n' +
		'- 函数图像请写出坐标轴、刻度、关键点坐标、曲线方程；\n' +
		'- 只输出转写内容，不要解题，不要 JSON。';
	const messages = [
		{ role: 'system', content: sys },
		{
			role: 'user',
			content: [{ type: 'text', text: '请转写以下图片内容。' }, ...q.images.map((url) => ({ type: 'image_url', image_url: { url } }))]
		}
	];
	const text = await askRaw(settings, messages, { maxTokens: 1200, temperature: 0 });
	return String(text || '').trim();
}

async function askAI(settings, q) {
	const hasImages = Array.isArray(q.images) && q.images.length > 0;

	// 控制台关掉「图片题」时，忽略图片，只按文字作答
	if (hasImages && settings.visionEnabled === false) q = { ...q, images: [] };

	// 图片先转写（公式→LaTeX、图像→关键点），再让主模型计算
	if (Array.isArray(q.images) && q.images.length && settings.ocrFirst !== false) {
		try {
			const ocr = await ocrImages(settings, q);
			if (ocr) q = { ...q, ocrText: ocr };
		} catch (e) {
			console.log('[ocr] failed', e && e.message);
		}
	}

	const useExternal = settings.provider === 'external' && settings.apiKey;
	if (useExternal) {
		const opts = {};
		if (Array.isArray(q.images) && q.images.length && settings.extVisionModel) opts.model = settings.extVisionModel;
		// 填空题／图片题输出较长，思考型模型容易把 token 用光 → 至少给 1024
		if (q.type === 'completion' || (Array.isArray(q.images) && q.images.length)) {
			opts.maxTokens = Math.max(Number(settings.maxTokens || 512), 1024);
		}
		if (q.type === 'completion' && settings.completionModel) opts.model = settings.completionModel;
		return runExternalAI(settings, q, opts);
	}

	// 多模型投票优先（并行，多数决）
	if (settings.voting) {
		try {
			const voted = await askVoting(settings, q);
			if (voted) return voted;
		} catch {
			// 投票失败就退回单模型
		}
	}

	let primary;
	const cfModelOverride = q.type === 'completion' && settings.completionModel ? settings.completionModel : null;
	try {
		primary = await runWorkersAI(settings, q, cfModelOverride || undefined);
	} catch (e) {
		primary = await runWorkersAI(settings, q, settings.cfFallback);
	}

	if (!settings.consensus) return primary;

	// 选择性二次确认：多选或置信度低于门槛
	const conf = Number(primary?.confidence);
	const low = Number.isFinite(conf) && conf < Number(settings.consensusThreshold ?? 0.75);
	if (!(q.type === 'multiple' || low)) return primary;

	const format = settings.answerFormat || 'letter';
	const first = normalizeAnswer(primary, q, format);
	try {
		const second = await runWorkersAI(settings, q, '@cf/mistralai/mistral-small-3.1-24b-instruct');
		const secondAnswer = normalizeAnswer(second, q, format);
		if (secondAnswer === first) return { ...primary, reason: `${primary?.reason || ''}（双模型一致）`.trim() };
		const judge = await runWorkersAI(settings, q, '@cf/openai/gpt-oss-20b');
		return normalizeAnswer(judge, q, format) ? judge : primary;
	} catch {
		return primary;
	}
}

/** 补救：明确要求「必须给出一个答案」再问一次 */
async function askForced(settings, q) {
	const s = { ...settings, voting: false, consensus: false };
	const fq = { ...q, force: true };
	try {
		if (s.provider === 'external' && s.apiKey) {
			return await runExternalAI(s, fq, { maxTokens: Math.max(Number(settings.maxTokens || 512), 2048) });
		}
		return await runWorkersAI(s, fq);
	} catch {
		return null;
	}
}

/* ----------------------------- 答案归一化 ----------------------------- */

function normalizeAnswer(parsed, { type, options }, answerFormat) {
	const { map, lettered } = parseOptions(options);
	let letters = Array.isArray(parsed.letters)
		? parsed.letters.map((x) => String(x).trim().toUpperCase()).filter(Boolean)
		: String(parsed.letters || '')
				.toUpperCase()
				.split(/[\s,，#]+/)
				.filter(Boolean);
	letters = [...new Set(letters)].sort();
	if (type !== 'multiple' && letters.length > 1) letters = letters.slice(0, 1);

	const rawText = String(parsed.text || '').trim();
	const text = cleanCompletionText(rawText);
	if (type === 'completion') {
		if (text) return text;
		return letters.map((l) => map[l]).filter(Boolean).join('#');
	}

	// 判断题：
	//  - 选项带 A/B 字母 → 回字母（OCS 按序号对应最稳）
	//  - 选项没有字母（只有「正确/错误」）→ 回文字
	//  - 完全没选项 → A=正确 / B=错误 兜底
	if (type === 'judgement') {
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
	// 选项没有字母前缀时，回文字，避免 OCS 无法按字母匹配
	if (answerFormat === 'text' || !lettered) {
		const list = letters.map((l) => map[l]).filter(Boolean);
		if (list.length) return list.join('#');
	}
	return letters.join('#');
}

/* --------------------------- 答题记录 / 错题本 --------------------------- */

const LOG_KEY = 'log';
const LOG_LIMIT = 300;

/** Cloudflare KV 免费额度（页面展示用） */
const KV_LIMITS = { writesPerDay: 1000, readsPerDay: 100000, storageBytes: 1024 * 1024 * 1024 };

function byteLength(str) {
	return new TextEncoder().encode(String(str ?? '')).length;
}

/** Workers AI 免费额度：每天 10000 Neurons（UTC 00:00 重置） */
const AI_DAILY_NEURONS = 10000;

/**
 * 通过 Cloudflare GraphQL Analytics 查询今天已用的 Neurons。
 * Cloudflare 没有公开「剩余额度」接口，只能用当日用量反推。
 * 数据集名、sum 字段名在不同账号/版本上不一样，所以：
 *   1) 先试已知候选数据集 + 常见字段名
 *   2) 全部失败则做 schema introspection，自动找出 ai 数据集与它的用量字段再试
 */
async function gqlQuery(token, query) {
	try {
		const res = await fetch('https://api.cloudflare.com/client/v4/graphql', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
			body: JSON.stringify({ query })
		});
		return await res.json().catch(() => null);
	} catch (e) {
		return { errors: [{ message: e.message }] };
	}
}

/** 从 GraphQL type 里取出最内层的命名类型（跳过 LIST / NON_NULL 包装） */
function deepTypeName(type) {
	let x = type;
	let guard = 0;
	while (x && !x.name && guard++ < 6) x = x.ofType;
	return x?.name || null;
}

/** 列出某个数据集 sum 里的所有字段名（用于自动发现与调试） */
async function listMetricFields(token, typeName) {
	const t = await gqlQuery(token, `{ __type(name: "${typeName}") { fields { name type { name kind ofType { name } } } } }`);
	const fields = t?.data?.__type?.fields || [];
	const sum = fields.find((f) => f.name === 'sum');
	const sumType = deepTypeName(sum?.type);
	if (!sumType) return { sumType: null, names: [] };
	const s = await gqlQuery(token, `{ __type(name: "${sumType}") { fields { name } } }`);
	return { sumType, names: (s?.data?.__type?.fields || []).map((f) => f.name) };
}

/** 取某个数据集类型的 sum 里的用量字段名（neurons / tokens / usage…） */
async function findMetricField(token, typeName) {
	const t = await gqlQuery(token, `{ __type(name: "${typeName}") { fields { name type { name kind ofType { name } } } } }`);
	const fields = t?.data?.__type?.fields || [];
	const sum = fields.find((f) => f.name === 'sum');
	const sumType = deepTypeName(sum?.type);
	if (!sumType) return null;
	const s = await gqlQuery(token, `{ __type(name: "${sumType}") { fields { name } } }`);
	const names = (s?.data?.__type?.fields || []).map((f) => f.name);
	return names.find((n) => /neuron/i.test(n)) || names.find((n) => /token/i.test(n)) || names.find((n) => /usage/i.test(n)) || null;
}

async function queryAiNeurons(accountId, token) {
	const now = new Date();
	const iso = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString();
	const day = iso.slice(0, 10);
	const filters = [`{datetime_geq: "${iso}"}`, `{date_geq: "${day}"}`];
	let lastError = '';

	const debug = [];
	const tryDataset = async (ds, metric) => {
		for (const filter of filters) {
			const query = `{ viewer { accounts(filter: {accountTag: "${accountId}"}) { ${ds}(limit: 1, filter: ${filter}) { sum { ${metric} } } } } }`;
			const data = await gqlQuery(token, query);
			if (data?.errors?.length) {
				lastError = data.errors.map((e) => e.message).join('; ');
				debug.push({ ds, metric, filter, error: lastError, q: query.slice(0, 300) });
				continue;
			}
			debug.push({ ds, metric, filter, ok: true });
			const groups = data?.data?.viewer?.accounts?.[0]?.[ds];
			if (!Array.isArray(groups)) {
				lastError = `数据集 ${ds} 没有返回数组`;
				continue;
			}
			const used = groups.reduce((acc, g) => acc + Number(g?.sum?.[metric] || 0), 0);
			return { used, dataset: ds, metric };
		}
		return null;
	};

	// 1) 已知候选：数据集 × 常见字段名
	for (const ds of ['aiInferenceAdaptiveGroups', 'workersAiInferenceAdaptiveGroups']) {
		for (const metric of ['neurons', 'totalNeurons', 'neuronCount']) {
			const hit = await tryDataset(ds, metric);
			if (hit) return hit;
		}
	}

	// 2) 自动发现：从 schema 里找带 ai 的数据集，并解析它的 sum 字段
	const disc = await gqlQuery(
		token,
		'{ __type(name: "account") { fields { name type { name kind ofType { name kind ofType { name kind ofType { name kind } } } } } } }'
	);
	const aiFields = (disc?.data?.__type?.fields || []).filter((f) => /ai/i.test(f.name) && /group/i.test(f.name));

	const discovered = [];
	for (const f of aiFields.slice(0, 6)) {
		const typeName = deepTypeName(f.type);
		if (!typeName) continue;
		const { sumType, names } = await listMetricFields(token, typeName);
		discovered.push({ ds: f.name, sumType, names: names.slice(0, 8) });
		const metric =
			names.find((n) => /neuron/i.test(n)) || names.find((n) => /^totalTokens$/i.test(n)) || names.find((n) => /token/i.test(n)) || null;
		if (!metric) continue;
		const hit = await tryDataset(f.name, metric);
		if (hit) return hit;
		discovered[discovered.length - 1].tried = metric;
	}

	return {
		used: null,
		error: '查询失败：' + (lastError || '未知错误'),
		candidates: aiFields.map((f) => f.name).slice(0, 12),
		debug: debug.slice(-4),
		discovered
	};
}

const CATEGORY_RULES = [
	['思政/法治', /理想|信念|道德|人生|价值|社会主义|中国|党|宪法|法律|法治|民族|复兴|爱国|马克思|新时代|集体|精神/],
	['计算机', /计算机|程序|算法|数据|网络|协议|系统|软件|硬件|CPU|内存|数据库|编程|变量|函数|字节|操作系统|Java|Python|HTML|Excel|Word|PPT|网页/],
	['英语', /英语|单词|词义|grammar|English|翻译|句子|词汇|时态/],
	['数学', /方程|函数|概率|矩阵|积分|导数|极限|几何|三角|计算|面积|体积|排列|组合/],
	['物理', /电流|电压|电阻|功率|速度|加速度|力学|光学|热量|能量|电磁/],
	['职业/就业', /职业|就业|简历|面试|劳动|合同|权益|岗位/]
];

function categorize(title) {
	const text = String(title || '');
	for (const [name, re] of CATEGORY_RULES) if (re.test(text)) return name;
	return '其他';
}

async function readLog(env) {
	if (!env.OCS_SETTINGS) return [];
	try {
		const raw = await env.OCS_SETTINGS.get(LOG_KEY);
		const list = raw ? JSON.parse(raw) : [];
		return Array.isArray(list) ? list : [];
	} catch {
		return [];
	}
}

/** 按「保留天数」裁剪答题记录（在写入时顺带清理，不额外消耗写次数） */
function trimLogByAge(list, settings) {
	const days = Number(settings?.autoCleanDays ?? 7);
	if (!days || days <= 0) return list;
	const cutoff = Date.now() - days * 86400_000;
	return list.filter((e) => (e.ts || 0) >= cutoff);
}

async function appendLog(env, entry, settings) {
	if (!env.OCS_SETTINGS) return;
	try {
		const list = trimLogByAge(await readLog(env), settings);
		list.push(entry);
		await env.OCS_SETTINGS.put(LOG_KEY, JSON.stringify(list.slice(-LOG_LIMIT)));
	} catch {}
}

async function markLog(env, id, verdict) {
	if (!env.OCS_SETTINGS) return false;
	const list = await readLog(env);
	const target = list.find((e) => e.id === id);
	if (!target) return false;
	target.verdict = verdict || null;
	await env.OCS_SETTINGS.put(LOG_KEY, JSON.stringify(list));
	return true;
}

function computeStats(entries) {
	const byType = {};
	const byCategory = {};
	let right = 0;
	let wrong = 0;

	const bump = (bucket, key, verdict) => {
		bucket[key] = bucket[key] || { total: 0, judged: 0, wrong: 0 };
		bucket[key].total++;
		if (verdict) {
			bucket[key].judged++;
			if (verdict === 'wrong') bucket[key].wrong++;
		}
	};

	for (const e of entries) {
		bump(byType, e.type || 'unknown', e.verdict);
		bump(byCategory, e.category || categorize(e.title), e.verdict);
		if (e.verdict === 'right') right++;
		if (e.verdict === 'wrong') wrong++;
	}

	const judged = right + wrong;
	return {
		total: entries.length,
		judged,
		right,
		wrong,
		accuracy: judged ? Math.round((right / judged) * 100) : null,
		byType,
		byCategory
	};
}

/** 正规化文字：去空白与常见标点，用于跨「选项顺序不同」的比对 */
function normText(s) {
	return String(s || '')
		.toLowerCase()
		.replace(/\s+/g, '')
		.replace(/[。．.，,、；;：:！!？?"'“”‘’（）()【】[\]]/g, '');
}

/** 字符二元组相似度（Dice），用于「文字略有差异」的模糊比对 */
function bigrams(s) {
	const set = new Set();
	if (!s) return set;
	if (s.length === 1) set.add(s);
	for (let i = 0; i < s.length - 1; i++) set.add(s.slice(i, i + 2));
	return set;
}

function dice(a, b) {
	if (!a || !b) return 0;
	if (a === b) return 1;
	const A = bigrams(a);
	const B = bigrams(b);
	if (!A.size || !B.size) return 0;
	let inter = 0;
	for (const g of A) if (B.has(g)) inter++;
	return (2 * inter) / (A.size + B.size);
}

/** 类似程度：完全相同 1；互相包含 ≥0.85；其余用 Dice */
function similarity(a, b) {
	const x = normText(a);
	const y = normText(b);
	if (!x || !y) return 0;
	if (x === y) return 1;
	if (x.includes(y) || y.includes(x)) return Math.max(0.85, dice(x, y));
	return dice(x, y);
}

/** 在当前选项里找最像「答案文字」的那个，回传字母与分数 */
function bestMatch(options, text, threshold = 0.6) {
	const { map } = parseOptions(options);
	const target = normText(text);
	let best = { letter: '', score: 0 };
	if (!target) return best;
	for (const [letter, optText] of Object.entries(map)) {
		const score = similarity(target, optText);
		if (score > best.score) best = { letter, score };
	}
	return best.score >= threshold ? best : { letter: '', score: best.score };
}

/** 两组选项的覆盖率：判断「是不是同一题的同一批选项（可能换位/微调措辞）」 */
function optionOverlap(stored = [], current = [], threshold = 0.6) {
	if (!stored.length || !current.length) return 0;
	let hit = 0;
	for (const c of current) {
		if (stored.some((s) => similarity(s, c) >= threshold)) hit++;
	}
	return hit / Math.max(stored.length, current.length);
}

/** 选项原始文字（去字母前缀） */
function optionTextList(options) {
	const { lines } = parseOptions(options);
	return lines.map((l) => l.replace(/^[A-Za-z]\s*[.、．:：)）]\s*/, '').trim());
}

/** 用「答案文字」在当前选项里找回对应字母（顺序变了、措辞小改也能对上） */
function letterForText(options, text) {
	return bestMatch(options, text)?.letter || '';
}

/** 把答案字串转成「选项文字」阵列（快取存语意，不存会随顺序改变的字母） */
function answerTexts(answer, q, answerFormat) {
	if (q.type === 'completion') return [String(answer)];
	if (answerFormat === 'text') return String(answer).split('#').filter(Boolean);
	const { map } = parseOptions(q.options);
	return String(answer)
		.split('#')
		.map((l) => map[l.trim().toUpperCase()] || '')
		.filter(Boolean);
}

/* ------------------------------ 主流程 ------------------------------ */

async function answerOne(settings, q, { useCache, cache, ctx }) {
	const { title, type, options } = q;
	const rawTitle = q.rawTitle ?? title;
	const sig = settingsSignature(settings);
	const format = settings.answerFormat || 'letter';
	// v6：快取键只用「题目 + 题型 + 设定指纹」，选项换位/微调措辞都能命中；
	//     命中后再用「选项覆盖率 + 文字相似度」校验，避免不同题目撞键。
	const cacheKey = new Request(`https://cache.internal/answer/v8/${hash([normText(title), type, sig].join('|'))}`, { method: 'GET' });

	const hasImages = Array.isArray(q.images) && q.images.length > 0;
	const hasTranscript = Boolean(q.transcript);

	if (useCache && settings.cache && cache && !hasImages && !hasTranscript) {
		const hit = await cache.match(cacheKey);
		if (hit) {
			const raw = await hit.text();
			let rec = null;
			try {
				rec = JSON.parse(raw);
			} catch {
				rec = null;
			}
			if (rec && Array.isArray(rec.texts) && rec.texts.length) {
				const currentOptions = optionTextList(options);
				const overlap = type === 'completion' ? 1 : optionOverlap(rec.options || [], currentOptions);
				if (overlap >= 0.6) {
					if (format === 'text' || type === 'completion') {
						return { code: 1, question: rawTitle, answer: rec.texts.join('#'), cached: true };
					}
					const letters = rec.texts.map((t) => letterForText(options, t));
					if (letters.length === rec.texts.length && letters.every(Boolean)) {
						return { code: 1, question: rawTitle, answer: letters.join('#'), cached: true };
					}
				}
				// 对不上（换了题目或选项差太多）→ 当作没命中，重新作答
			}
		}
	}

	const started = Date.now();
	let parsed = null;
	let aiError = '';
	try {
		parsed = await askAI(settings, q);
	} catch (e) {
		aiError = (e && e.message) || String(e);
		console.log('[answer] askAI failed:', aiError.slice(0, 160));
	}

	let answer = parsed ? normalizeAnswer(parsed, q, format) : '';
	let note = aiError ? '（模型输出异常：' + aiError.slice(0, 120) + '）' : '';

	// 模型交白卷（letters/text 都空）→ 强制再问一次
	if (!answer) {
		const retry = await askForced(settings, q);
		if (retry) {
			answer = normalizeAnswer(retry, q, format);
			if (answer) note = '（强制作答）';
		}
	}

	// 仍然没有答案：有选项就给一个保底答案，绝不空手而回
	if (!answer) {
		const letters = Object.keys(parseOptions(options).map);
		if (letters.length) {
			answer = format === 'text' ? optionTextList(options)[0] || letters[0] : letters[0];
			note = '（模型未作答，已取默认选项，请自行核对）';
		} else if (type === 'completion') {
			const blanks = Math.max(1, countBlanks(title));
			answer = String(parsed?.text || '').trim() || new Array(blanks).fill('（未能确定）').join('#');
			note = '（模型未作答，已给占位答案，请自行核对）';
		}
	}

	if (!answer) {
		return { code: 0, msg: aiError ? 'AI 无法作答：' + aiError.slice(0, 120) : 'AI 返回空答案' };
	}

	if (useCache && settings.cache && cache && ctx?.waitUntil && !hasImages && !hasTranscript) {
		const texts = answerTexts(answer, q, format);
		const record = { texts, options: optionTextList(options), answer, ts: Date.now(), forced: Boolean(note) };
		ctx.waitUntil(cache.put(cacheKey, new Response(JSON.stringify(record), { headers: { 'Cache-Control': 'max-age=604800' } })));
	}
	const reason = [parsed?.reason || '', note].filter(Boolean).join(' ');
	return {
		code: 1,
		question: rawTitle,
		answer,
		reason,
		cached: false,
		ms: Date.now() - started,
		_debug: { aiError: aiError.slice(0, 160), parsed: parsed ? JSON.stringify(parsed).slice(0, 200) : null }
	};
}

/** 定时任务：按「保留天数」清理答题记录（每天只写 1 次，几乎不占配额） */
async function scheduledCleanup(env) {
	if (!env.OCS_SETTINGS) return;
	try {
		const settings = await loadSettings(env);
		const list = await readLog(env);
		if (!list.length) return;
		const trimmed = trimLogByAge(list, settings);
		if (trimmed.length !== list.length) {
			await env.OCS_SETTINGS.put(LOG_KEY, JSON.stringify(trimmed.slice(-LOG_LIMIT)));
		}
	} catch {}
}

export default {
	async scheduled(event, env, ctx) {
		ctx.waitUntil(scheduledCleanup(env));
	},

	async fetch(request, env, ctx) {
		currentAI = env.AI || null;
		try {
			return await handle(request, env, ctx);
		} catch (e) {
			return json({ code: 0, msg: 'Worker 异常：' + (e?.stack || e?.message || String(e)) }, 200, corsHeaders(request));
		}
	}
};

function isAuthed(request, url, env) {
	if (!env.ACCESS_TOKEN) return true;
	const token = request.headers.get('x-access-token') || url.searchParams.get('token');
	return token === env.ACCESS_TOKEN;
}

async function handle(request, env, ctx) {
	const url = new URL(request.url);
	const cors = corsHeaders(request);
	const cache = typeof caches !== 'undefined' ? caches.default : null;

	if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });

	/* ---------- 设定台页面 ---------- */
	if (request.method === 'GET' && (url.pathname === '/' || url.pathname === '/admin')) {
		const token = url.searchParams.get('token') || '';
		const page = ADMIN_HTML.replace('__TOKEN__', token).replace('__MODELS__', JSON.stringify(MODEL_OPTIONS));
		return new Response(page, {
			headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }
		});
	}

	/* ---------- 设定 API ---------- */
	if (url.pathname === '/api/settings') {
		if (!isAuthed(request, url, env)) return json({ code: 0, msg: 'token 无效' }, 401, cors);
		const settings = await loadSettings(env);
		const shape = (s) => {
			const { apiKey, cfAnalyticsToken, asrApiKey, ...rest } = s;
			return { ...rest, hasApiKey: Boolean(apiKey), hasAnalyticsToken: Boolean(cfAnalyticsToken), hasAsrKey: Boolean(asrApiKey) };
		};
		if (request.method === 'GET') return json({ code: 1, settings: shape(settings) }, 200, cors);
		if (request.method === 'POST') {
			const body = await request.json().catch(() => ({}));
			const next = await saveSettings(env, body);
			return json({ code: 1, settings: shape(next) }, 200, cors);
		}
		return json({ code: 0, msg: 'Method Not Allowed' }, 405, cors);
	}

	if (url.pathname === '/api/test') {
		if (!isAuthed(request, url, env)) return json({ code: 0, msg: 'token 无效' }, 401, cors);
		const body = await request.json().catch(() => ({}));
		const settings = await loadSettings(env);
		let title = cleanTitle(body.title);
		const testImages = normalizeImages(body.images);
		if (!title && testImages.length) title = '【图片题】请看图作答';
		if (!title) return json({ code: 0, msg: '题目为空' }, 200, cors);
		const q = {
			title,
			rawTitle: String(body.title || ''),
			type: String(body.type || 'single'),
			options: String(body.options || ''),
			images: testImages
		};
		if (!q.images.length) {
			try {
				q.images = await resolveImagesFromText(q);
			} catch {}
		}

		if (!q.transcript && settings.audioEnabled !== false) {
			try {
				const direct = await resolveAudioParam(body.audio ?? body.audios);
				if (direct) {
					q.transcript = await transcribeAudio(settings, direct.b64, direct.mime);
					q.audioNote = q.transcript ? 'ok(param)' : 'empty-transcript';
				} else {
					q.transcript = await resolveTranscriptFromText(settings, q);
				}
			} catch (e) {
				q.audioNote = 'audio-error: ' + (e && e.message);
			}
		}

		const started = Date.now();
		try {
			const res = await answerOne(settings, q, { useCache: false, cache, ctx });
			return json(
				{
					...res,
					ms: Date.now() - started,
					model: settings.provider === 'external' ? settings.extModel : settings.cfModel,
					...(q.transcript ? { transcript: q.transcript.slice(0, 300) } : {}),
					...(q.audioNote ? { audioNote: q.audioNote } : {}),
					...(Array.isArray(q.images) && q.images.length ? { images: q.images.length } : {})
				},
				200,
				cors
			);
		} catch (e) {
			return json({ code: 0, msg: '测试失败：' + e.message }, 200, cors);
		}
	}

	/* ---------- 答题记录 / 错题本 ---------- */
	if (url.pathname === '/api/log') {
		if (!isAuthed(request, url, env)) return json({ code: 0, msg: 'token 无效' }, 401, cors);
		const limit = Math.min(Number(url.searchParams.get('limit') || 200), LOG_LIMIT);
		const list = await readLog(env);
		const entries = list
			.slice()
			.reverse()
			.slice(0, limit)
			.map((e) => ({ ...e, category: e.category || categorize(e.title) }));
		return json({ code: 1, entries, stats: computeStats(list) }, 200, cors);
	}

	if (url.pathname === '/api/log/mark') {
		if (!isAuthed(request, url, env)) return json({ code: 0, msg: 'token 无效' }, 401, cors);
		if (request.method !== 'POST') return json({ code: 0, msg: 'Method Not Allowed' }, 405, cors);
		const body = await request.json().catch(() => ({}));
		const verdict = body.verdict === 'right' || body.verdict === 'wrong' ? body.verdict : null;
		const ok = await markLog(env, String(body.id || ''), verdict);
		return json({ code: ok ? 1 : 0, msg: ok ? '' : '找不到该记录' }, ok ? 200 : 404, cors);
	}

	if (url.pathname === '/api/suggest') {
		if (!isAuthed(request, url, env)) return json({ code: 0, msg: 'token 无效' }, 401, cors);
		if (request.method !== 'POST') return json({ code: 0, msg: 'Method Not Allowed' }, 405, cors);
		const settings = await loadSettings(env);
		const list = await readLog(env);
		const wrong = list.filter((e) => e.verdict === 'wrong').slice(-12);
		if (!wrong.length) return json({ code: 0, msg: '还没有标记为「错」的题目，先在答题记录里点 ✗' }, 200, cors);

		const lines = wrong
			.map((e, i) => `${i + 1}. [${e.type || '未知'}] ${e.title}\n   选项：${String(e.options || '').replace(/\n/g, ' / ')}\n   AI 答：${e.answer}`)
			.join('\n');
		const messages = [
			{ role: 'system', content: '你是提示词优化助手，只输出中文要点，不要寒暄、不要长解释。' },
			{
				role: 'user',
				content: [
					'下面是一位学生用 AI 答题时答错的题目（含题型、选项、AI 当时的答案）。',
					'请归纳这些错题的共性，输出 3~5 条可直接追加到 System Prompt 的中文规则：',
					'每条一行、以「- 」开头、不超过 40 字，只写「如何避免这类错误」，不要重复题目内容。',
					'',
					lines
				].join('\n')
			}
		];
		try {
			const suggestion = await askRaw(settings, messages, { maxTokens: 600, temperature: 0.3 });
			return json({ code: 1, suggestion: String(suggestion).trim(), basedOn: wrong.length }, 200, cors);
		} catch (e) {
			return json({ code: 0, msg: '生成失败：' + e.message }, 200, cors);
		}
	}

	if (url.pathname === '/api/log/delete') {
		if (!isAuthed(request, url, env)) return json({ code: 0, msg: 'token 无效' }, 401, cors);
		if (request.method !== 'POST') return json({ code: 0, msg: 'Method Not Allowed' }, 405, cors);
		const body = await request.json().catch(() => ({}));
		const id = String(body.id || '');
		const list = await readLog(env);
		const next = list.filter((e) => e.id !== id);
		if (env.OCS_SETTINGS && next.length !== list.length) await env.OCS_SETTINGS.put(LOG_KEY, JSON.stringify(next));
		return json({ code: next.length !== list.length ? 1 : 0 }, 200, cors);
	}

	/* ---------- KV 用量 / 清理 ---------- */
	if (url.pathname === '/api/kv/stats') {
		if (!isAuthed(request, url, env)) return json({ code: 0, msg: 'token 无效' }, 401, cors);
		const settings = await loadSettings(env);
		const stats = { code: 1, storage: { config: 0, log: 0, last: 0, total: 0 }, logCount: 0, limits: KV_LIMITS };
		if (env.OCS_SETTINGS) {
			try {
				const cfg = await env.OCS_SETTINGS.get('config');
				stats.storage.config = cfg ? byteLength(cfg) : 0;
			} catch {}
			try {
				const raw = await env.OCS_SETTINGS.get(LOG_KEY);
				stats.storage.log = raw ? byteLength(raw) : 0;
				try {
					const list = raw ? JSON.parse(raw) : [];
					if (Array.isArray(list)) {
						stats.logCount = list.length;
						// 今日写入估算：答题记录每条 = 1 次 KV 写入
						const dayStart = Math.floor(Date.now() / 86400000) * 86400000;
						stats.todayWrites = list.filter((e) => (e.ts || 0) >= dayStart).length;
					}
				} catch {}
			} catch {}
			try {
				const last = await env.OCS_SETTINGS.get('last');
				stats.storage.last = last ? byteLength(last) : 0;
			} catch {}
		}
		stats.storage.total = stats.storage.config + stats.storage.log + stats.storage.last;
		stats.settings = { logEnabled: settings.logEnabled !== false, autoCleanDays: settings.autoCleanDays ?? 7 };
		stats.cacheApi = { usedForLastRequest: true, note: 'Cache API 不占 KV 配额（按次免费）' };
		return json(stats, 200, cors);
	}

	if (url.pathname === '/api/kv/clear') {
		if (!isAuthed(request, url, env)) return json({ code: 0, msg: 'token 无效' }, 401, cors);
		if (request.method !== 'POST') return json({ code: 0, msg: 'Method Not Allowed' }, 405, cors);
		const body = await request.json().catch(() => ({}));
		const what = String(body.what || 'all');
		let removed = 0;
		if (!env.OCS_SETTINGS) return json({ code: 0, msg: '未绑定 KV' }, 200, cors);
		try {
			if (what === 'log' || what === 'all') {
				const raw = await env.OCS_SETTINGS.get(LOG_KEY).catch(() => null);
				if (raw) {
					try {
						removed += (JSON.parse(raw) || []).length;
					} catch {}
					await env.OCS_SETTINGS.delete(LOG_KEY);
					removed += 1;
				}
			}
			if (what === 'last' || what === 'all') {
				const raw = await env.OCS_SETTINGS.get('last').catch(() => null);
				if (raw) {
					await env.OCS_SETTINGS.delete('last');
					removed += 1;
				}
			}
		} catch (e) {
			return json({ code: 0, msg: '清理失败：' + e.message }, 200, cors);
		}
		return json({ code: 1, removed, what }, 200, cors);
	}

	/* ---------- Workers AI 额度 ---------- */
	if (url.pathname === '/api/ai/usage') {
		if (!isAuthed(request, url, env)) return json({ code: 0, msg: 'token 无效' }, 401, cors);
		const settings = await loadSettings(env);
		const accountId = String(settings.cfAccountId || env.CF_ACCOUNT_ID || '').trim();
		const token = String(settings.cfAnalyticsToken || env.CF_ANALYTICS_TOKEN || '').trim();

		const stats = { code: 1, configured: Boolean(accountId && token), limit: AI_DAILY_NEURONS, used: null, remaining: null };
		if (!stats.configured) {
			stats.msg = '还没配置 Cloudflare 账号 ID 与 Analytics Token';
			stats.hint = '在「Workers AI 免费额度」卡片里填写，或设置 CF_ACCOUNT_ID / CF_ANALYTICS_TOKEN 环境变量';
			return json(stats, 200, cors);
		}

		// 5 分钟内复用上次结果，避免频繁查询 GraphQL
		const cacheKeyReq = new Request('https://cache.internal/ai-usage-v8/' + accountId);
		if (cache) {
			const hit = await cache.match(cacheKeyReq).catch(() => null);
			if (hit) return json(await hit.json(), 200, cors);
		}

		const result = await queryAiNeurons(accountId, token);
		stats.used = result.used;
		stats.remaining = result.used == null ? null : Math.max(0, AI_DAILY_NEURONS - result.used);
		stats.dataset = result.dataset;
		stats.metric = result.metric;
		stats.resetAt = new Date(Math.ceil(Date.now() / 86400000) * 86400000).toISOString();
		if (result.error) stats.msg = result.error;
		if (result.candidates) stats.candidates = result.candidates;
		if (result.debug) stats.debug = result.debug;

		if (cache) {
			const p = cache
				.put(
					cacheKeyReq,
					new Response(JSON.stringify(stats), {
						headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'max-age=300' }
					})
				)
				.catch(() => {});
			if (ctx?.waitUntil) ctx.waitUntil(p);
		}
		return json(stats, 200, cors);
	}

	/* ---------- 健康 / 诊断 ---------- */
	if (url.pathname === '/health') {
		const s = await loadSettings(env);
		return json(
			{
				code: 1,
				ok: true,
				provider: s.provider === 'external' && s.apiKey ? 'external:' + s.baseURL : 'cloudflare-workers-ai',
				model: s.provider === 'external' && s.apiKey ? s.extModel : s.cfModel,
				apiKeyConfigured: Boolean(s.apiKey),
				authRequired: Boolean(env.ACCESS_TOKEN),
				settingsStored: Boolean(env.OCS_SETTINGS)
			},
			200,
			cors
		);
	}

	if (url.pathname === '/last') {
		// 优先读 Cache（不消耗 KV 读写配额），再兜底读 KV 旧资料
		if (cache) {
			const hit = await cache.match(new Request('https://cache.internal/last-request')).catch(() => null);
			if (hit) {
				return new Response(await hit.text(), {
					headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...cors }
				});
			}
		}
		if (env.OCS_SETTINGS) {
			const raw = await env.OCS_SETTINGS.get('last').catch(() => null);
			if (raw) {
				return new Response(raw, {
					headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...cors }
				});
			}
		}
		if (!cache) return json({ code: 0, msg: '还没有收到任何请求' }, 200, cors);
		const hit = await cache.match(new Request('https://cache.internal/last-request'));
		if (!hit) return json({ code: 0, msg: '还没有收到任何请求' }, 200, cors);
		return new Response(await hit.text(), {
			headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...cors }
		});
	}

	/* ---------- 搜题 ---------- */
	const pathTokenMatch = url.pathname.match(/^\/api\/([^/]+)\/search$/);
	const isSearchPath = url.pathname === '/search' || Boolean(pathTokenMatch);
	if (!isSearchPath) return json({ code: 0, msg: 'Not Found' }, 404, cors);

	const rawBody = await request.text();
	const { params } = parseParams(request, url, rawBody);

	// 只记录「真正的题目请求」：HEAD/空 GET 是连接测试，会盖掉上一题的纪录
	// 说明：KV 免费额度每天只有 1000 次写入，这里若写 KV 会直接吃掉一半配额
	if (request.method !== 'HEAD' && (rawBody || params.title || params.question || params.q)) {
		const snapshot = JSON.stringify({
			ts: Date.now(),
			time: new Date().toISOString(),
			method: request.method,
			path: url.pathname,
			tokenInPath: Boolean(pathTokenMatch),
			tokenHeader: Boolean(request.headers.get('x-access-token')),
			origin: request.headers.get('Origin'),
			referer: request.headers.get('Referer'),
			ua: String(request.headers.get('User-Agent') || '').slice(0, 120),
			title: String(params.title ?? params.question ?? '').slice(0, 80),
			type: params.type ?? null,
			bodyPreview: rawBody.slice(0, 200)
		});
		if (cache) {
			const p = cache
				.put(
					new Request('https://cache.internal/last-request'),
					new Response(snapshot, { headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'max-age=3600' } })
				)
				.catch(() => {});
			if (ctx?.waitUntil) ctx.waitUntil(p);
		}
	}

	if (request.method === 'HEAD' || (request.method === 'GET' && !params.title && !params.question && !params.q)) {
		const body = request.method === 'HEAD' ? null : JSON.stringify({ code: 1, ok: true, service: 'ocs-ai-answerer' });
		return new Response(body, { status: 200, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...cors } });
	}

	if (env.ACCESS_TOKEN) {
		const token = request.headers.get('x-access-token') || url.searchParams.get('token') || params.token || (pathTokenMatch ? decodeURIComponent(pathTokenMatch[1]) : '');
		if (token !== env.ACCESS_TOKEN) {
			if (cache && ctx?.waitUntil) {
				ctx.waitUntil(
					cache.put(
						new Request('https://cache.internal/last-request'),
						new Response(JSON.stringify({ time: new Date().toISOString(), kind: 'search', error: 'token', method: request.method, body: rawBody.slice(0, 400) }), {
							headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'max-age=3600' }
						})
					)
				);
			}
			return json({ code: 0, msg: 'ACCESS_TOKEN 校验失败' }, 401, cors);
		}
	}

	const rawTitle = String(params.title ?? params.question ?? params.q ?? '');
	let title = cleanTitle(rawTitle);
	const rawImages = normalizeImages(params.images ?? params.image ?? params.pics);
	if (!title && rawImages.length) {
		// 只有图片的题目：OCS 可能会送空 title，这里照样作答
		title = '【图片题】请看图作答';
	}
	if (!title) return json({ code: 0, msg: '题目为空：没收到 title 参数' }, 200, cors);

	const q = {
		title,
		rawTitle,
		type: String(params.type || '').trim(),
		options: typeof params.options === 'string' ? params.options : JSON.stringify(params.options ?? ''),
		images: rawImages
	};

	const settings = await loadSettings(env);

	if (!q.images.length) {
		try {
			q.images = await resolveImagesFromText(q);
		} catch {}
	}

	if (!q.transcript && settings.audioEnabled !== false) {
		try {
			const direct = await resolveAudioParam(params.audio ?? params.audios);
			if (direct) {
				q.transcript = await transcribeAudio(settings, direct.b64, direct.mime);
				q.audioNote = q.transcript ? 'ok(param)' : 'empty-transcript';
			} else {
				q.transcript = await resolveTranscriptFromText(settings, q);
			}
		} catch (e) {
			q.audioNote = 'audio-error: ' + (e && e.message);
		}
	}

	const modelLabel = settings.provider === 'external' && settings.apiKey
		? settings.extModel
		: settings.voting
		? '投票:' + (settings.votingModels || []).length + '模型'
		: settings.cfModel;
	try {
		const res = await answerOne(settings, q, { useCache: true, cache, ctx });

		// 新算出的答案才写入错题本（快取命中不重复记）；可在控制台关闭以节省 KV 写入配额
		if (res.code === 1 && !res.cached && settings.logEnabled !== false) {
			const entry = {
				id: hash(title + '|' + Date.now() + '|' + Math.random()).slice(0, 12),
				ts: Date.now(),
				title,
				type: q.type,
				options: q.options.slice(0, 400),
				images: q.images ? q.images.length : 0,
				answer: res.answer,
				reason: res.reason || '',
				model: modelLabel,
				category: categorize(title),
				verdict: null
			};
			if (ctx?.waitUntil) ctx.waitUntil(appendLog(env, entry, settings));
			else await appendLog(env, entry, settings);
		}

		if (res && res._debug) delete res._debug;

		if (cache && ctx?.waitUntil) {
			ctx.waitUntil(
				cache.put(
					new Request('https://cache.internal/last-request'),
					new Response(
						JSON.stringify({ time: new Date().toISOString(), kind: 'search', title, type: q.type, answer: res.answer, msg: res.msg, model: modelLabel }),
						{ headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'max-age=3600' } }
					)
				)
			);
		}
		return json(res, 200, cors);
	} catch (e) {
		return json({ code: 0, msg: 'AI 题库出错：' + e.message }, 200, cors);
	}
}
