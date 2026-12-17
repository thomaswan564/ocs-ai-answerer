/**
 * 本机验证 Worker 逻辑（不连网、不需要 Cloudflare 帐号）
 * 用法： node test-local.mjs
 */
import worker from './src/index.js';

let pass = 0;
let fail = 0;
function check(name, cond, extra = '') {
	if (cond) {
		pass++;
		console.log(`  ✅ ${name}`);
	} else {
		fail++;
		console.log(`  ❌ ${name} ${extra}`);
	}
}

const TOKEN = 'test-token';

/** 记忆体版 KV，模拟 Cloudflare KV */
function memKV() {
	const map = new Map();
	return {
		async get(k) { return map.has(k) ? map.get(k) : null; },
		async put(k, v) { map.set(k, v); },
		async delete(k) { map.delete(k); }
	};
}

function makeEnv(overrides = {}) {
	return {
		ACCESS_TOKEN: TOKEN,
		CF_MODEL: '@cf/qwen/qwen3.8-27b',
		CF_MODEL_FALLBACK: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
		// 测试默认用字母模式，便于断言；文字模式在最后单独测
		ANSWER_FORMAT: 'letter',
		AI: {
			async run(model, opts) {
				const user = opts.messages?.[1]?.content || '';
				if (!user.includes('题目')) throw new Error('prompt missing 题目: ' + user.slice(0, 80));
				const multiple = user.includes('题型：多选题');
				const body = multiple ? '{"letters":["A","C"],"text":"","reason":"多选"}' : '{"letters":["B"],"text":"","reason":"单选"}';
				return { choices: [{ message: { content: body } }] };
			}
		},
		...overrides
	};
}

const call = async (path, init = {}, env = makeEnv()) => {
	const pending = [];
	const ctx = { waitUntil: (p) => pending.push(p) };
	const res = await worker.fetch(new Request(`https://test.local${path}`, init), env, ctx);
	await Promise.all(pending);
	return res;
};

/** 模拟 Cloudflare Cache API（Worker 内用 caches.default） */
globalThis.caches = {
	store: new Map(),
	get default() {
		const store = this.store;
		return {
			async match(req) {
				const body = store.get(req.url);
				return body == null ? undefined : new Response(body, { headers: { 'Content-Type': 'application/json' } });
			},
			async put(req, res) {
				store.set(req.url, await res.text());
			}
		};
	}
};

const post = (path, body, env, headers = {}) =>
	call(
		path,
		{
			method: 'POST',
			headers: { 'Content-Type': 'application/json', 'x-access-token': TOKEN, ...headers },
			body: JSON.stringify(body)
		},
		env
	);

const get = (path, env, headers = {}) =>
	call(path, { headers: { 'x-access-token': TOKEN, ...headers } }, env);

console.log('1) 页面与健康检查');
{
	const page = await call('/');
	const html = await page.text();
	check('GET / 回 HTML', page.status === 200 && html.includes('AI 题库 · 控制台'));
	check('页面注入模型清单', html.includes('@cf/qwen/qwen3.8-27b'));

	const health = await call('/health');
	const h = await health.json();
	check('/health ok', h.code === 1 && h.ok === true);
	check('/health 回报模型', typeof h.model === 'string' && h.model.length > 0);
}

console.log('2) 设定 API 与权限');
{
	const noToken = await call('/api/settings');
	check('无 token 回 401', noToken.status === 401);

	const ok = await call('/api/settings', { headers: { 'x-access-token': TOKEN } });
	const data = await ok.json();
	check('有 token 可读设定', ok.status === 200 && data.code === 1);
	check('API Key 不会外泄', !('apiKey' in data.settings) && 'hasApiKey' in data.settings);

	const saved = await post('/api/settings', { cfModel: '@cf/meta/llama-4-scout-17b-16e-instruct', maxTokens: 256 });
	const s = await saved.json();
	check('可储存设定', s.code === 1 && s.settings.maxTokens === 256 && s.settings.cfModel.includes('llama-4-scout'));

	const restore = await post('/api/settings', { cfModel: '@cf/qwen/qwen3.8-27b', maxTokens: 512 });
	check('可还原设定', (await restore.json()).settings.cfModel.includes('qwen'));
}

console.log('3) 搜题（token 在 header / path / query）');
{
	const a = await post('/search', { title: '1+1=?', type: 'single', options: 'A. 1\nB. 2' });
	const j = await a.json();
	check('POST /search 回答案', j.code === 1 && j.answer === 'B', JSON.stringify(j));

	const b = await post('/api/' + TOKEN + '/search', { title: '多选测试', type: 'multiple', options: 'A. 甲\nB. 乙\nC. 丙' });
	const jb = await b.json();
	check('path token 生效', jb.code === 1 && jb.answer === 'A#C', JSON.stringify(jb));

	const c = await call('/search?token=' + TOKEN + '&title=' + encodeURIComponent('GET 测试') + '&type=single&options=' + encodeURIComponent('A. 甲\nB. 乙'));
	const jc = await c.json();
	check('GET + query token 生效', jc.code === 1, JSON.stringify(jc));

	const bad = await post('/search', { title: 'x' }, makeEnv(), { 'x-access-token': 'wrong' });
	check('错误 token 回 401', bad.status === 401);
}

console.log('4) 探测与诊断');
{
	const head = await call('/search', { method: 'HEAD' });
	check('HEAD 探测回 200', head.status === 200);

	const last = await call('/last');
	check('/last 可读', last.status === 200);
}

console.log('5) 试答 API');
{
	const r = await post('/api/test', { title: '测试题', type: 'single', options: 'A. 甲\nB. 乙' });
	const j = await r.json();
	check('/api/test 回答案与模型', j.code === 1 && Boolean(j.answer) && Boolean(j.model), JSON.stringify(j));
}

console.log('6) 多模型投票');
{
	let calls = 0;
	const env = makeEnv({
		AI: {
			async run(model, opts) {
				calls++;
				const user = opts.messages?.[1]?.content || '';
				// 两票 B、一票 A，测多数决
				const letter = model.includes('mistral') ? 'A' : 'B';
				if (!user.includes('题目')) throw new Error('prompt missing');
				return { choices: [{ message: { content: JSON.stringify({ letters: [letter], text: '', reason: 'votes' }) } }] };
			}
		},
		OCS_SETTINGS: memKV()
	});
	await post('/api/settings', { voting: true, votingModels: ['@cf/a', '@cf/b', '@cf/mistral'] }, env);
	const r = await post('/search', { title: '投票测试题', type: 'single', options: 'A. 甲\nB. 乙' }, env);
	const j = await r.json();
	check('多数决取 B', j.code === 1 && j.answer === 'B', JSON.stringify(j));
	check('并行呼叫 3 次', calls >= 3, 'calls=' + calls);
	check('reason 标注投票', String(j.reason || '').includes('投票'), JSON.stringify(j.reason));
}

console.log('7) 答题记录 / 错题本');
{
	const env = makeEnv({ OCS_SETTINGS: memKV() });
	await post('/search', { title: '计算机中 1KB 是多少字节', type: 'single', options: 'A. 1000\nB. 1024' }, env);
	const list = await (await call('/api/log?limit=10', { headers: { 'x-access-token': TOKEN } }, env)).json();
	check('搜题后写入记录', list.code === 1 && list.entries.length === 1, JSON.stringify(list).slice(0, 200));
	check('自动分类为计算机', list.entries[0]?.category === '计算机', list.entries[0]?.category);

	const id = list.entries[0].id;
	const marked = await post('/api/log/mark', { id, verdict: 'wrong' }, env);
	check('可标记为错题', (await marked.json()).code === 1);

	const after = await (await call('/api/log', { headers: { 'x-access-token': TOKEN } }, env)).json();
	check('统计反映错题', after.stats.wrong === 1 && after.stats.accuracy === 0, JSON.stringify(after.stats));

	const unmark = await post('/api/log/mark', { id, verdict: null }, env);
	const final = await (await call('/api/log', { headers: { 'x-access-token': TOKEN } }, env)).json();
	check('可取消标记', (await unmark.json()).code === 1 && final.stats.wrong === 0);
}

console.log('8) 提示词建议');
{
	const env = makeEnv({
		OCS_SETTINGS: memKV(),
		AI: {
			async run(model, opts) {
				const user = opts.messages?.[1]?.content || '';
				if (user.includes('答错') || user.includes('错题')) {
					return { choices: [{ message: { content: '- 规则A：先判断题型\n- 规则B：注意教材表述' } }] };
				}
				return { choices: [{ message: { content: '{"letters":["B"],"text":"","reason":"ok"}' } }] };
			}
		}
	});
	await post('/search', { title: '思政测试题', type: 'single', options: 'A. 甲\nB. 乙' }, env);
	const list = await (await call('/api/log', { headers: { 'x-access-token': TOKEN } }, env)).json();
	await post('/api/log/mark', { id: list.entries[0].id, verdict: 'wrong' }, env);
	const j = await (await post('/api/suggest', {}, env)).json();
	check('/api/suggest 回建议', j.code === 1 && String(j.suggestion).includes('规则'), JSON.stringify(j).slice(0, 200));
}

console.log('9) 选项顺序不同（乱序）仍能正确对应');
{
	const env = makeEnv();
	const title = '下列哪项属于光合作用的产物？';
	const opts1 = 'A. 二氧化碳\nB. 氧气\nC. 水\nD. 无机盐';
	const a1 = await (await post('/search', { title, type: 'single', options: opts1 }, env)).json();
	check('第一次作答回 B', a1.code === 1 && a1.answer === 'B', JSON.stringify(a1));

	// 同一题、选项换位：氧气跑到 C
	const opts2 = 'A. 水\nB. 无机盐\nC. 氧气\nD. 二氧化碳';
	const a2 = await (await post('/search', { title, type: 'single', options: opts2 }, env)).json();
	check('乱序后命中快取', a2.cached === true, JSON.stringify(a2));
	check('答案跟着选项位移到 C', a2.answer === 'C', JSON.stringify(a2));

	// 再换一次：氧气跑到 A
	const opts3 = 'A. 氧气\nB. 水\nC. 二氧化碳\nD. 无机盐';
	const a3 = await (await post('/search', { title, type: 'single', options: opts3 }, env)).json();
	check('再换位回 A', a3.answer === 'A', JSON.stringify(a3));
}

console.log('10) 选项措辞略有差异（相似但不完全相同）');
{
	const env = makeEnv();
	const title = '下列哪项属于光合作用的产物？'; // 与第 9 组同题，沿用其快取
	const fuzzy = 'A. 水\nB. 二氧化碳\nC. 氧气（O2）\nD. 无机盐';
	const r = await (await post('/search', { title, type: 'single', options: fuzzy }, env)).json();
	check('措辞微调仍命中快取', r.cached === true, JSON.stringify(r));
	check('模糊匹配到 C', r.answer === 'C', JSON.stringify(r));

	const totallyDiff = 'A. 甲\nB. 乙\nC. 丙\nD. 丁';
	const r2 = await (await post('/search', { title, type: 'single', options: totallyDiff }, env)).json();
	check('选项语意完全不同时重新作答', r2.cached === false, JSON.stringify(r2));
}

console.log('11) 模型交白卷时的保底');
{
	// 第一次空、强制重问给 B
	let calls = 0;
	const env1 = makeEnv({
		AI: {
			async run(model, opts) {
				calls++;
				const user = opts.messages?.[1]?.content || '';
				if (user.includes('必须给出一个答案')) {
					return { choices: [{ message: { content: '{"letters":["B"],"text":"","reason":"forced"}' } }] };
				}
				return { choices: [{ message: { content: '{"letters":[],"text":"","reason":"题目不完整"}' } }] };
			}
		}
	});
	const r1 = await (await post('/search', { title: '白卷测试题一号', type: 'single', options: 'A. 甲\nB. 乙' }, env1)).json();
	check('强制重问后回 B', r1.code === 1 && r1.answer === 'B', JSON.stringify(r1));
	check('标注强制作答', String(r1.reason).includes('强制作答'), r1.reason);
	check('确实问了两次', calls >= 2, 'calls=' + calls);

	// 两次都空 → 取默认选项
	const env2 = makeEnv({
		AI: { async run() { return { choices: [{ message: { content: '{"letters":[],"text":"","reason":"看不懂"}' } }] }; } }
	});
	const r2 = await (await post('/search', { title: '白卷测试题二号', type: 'single', options: 'A. 甲\nB. 乙\nC. 丙' }, env2)).json();
	check('两次都空仍回答案', r2.code === 1 && r2.answer === 'A', JSON.stringify(r2));
	check('标注默认选项', String(r2.reason).includes('默认选项'), r2.reason);

	// 填空题两次都空 → 给占位答案
	const r3 = await (await post('/search', { title: '白卷测试题三号填空', type: 'completion', options: '' }, env2)).json();
	check('填空题不空手', r3.code === 1 && String(r3.answer).length > 0, JSON.stringify(r3));
}

console.log('12) 判断题 / 无字母选项');
{
	// 判断题，选项只有「正确 / 错误」（无 A/B 前缀），模型回 B → 应输出「错误」文字
	const env = makeEnv({
		AI: { async run() { return { choices: [{ message: { content: '{"letters":["B"],"text":"","reason":"判断"}' } }] }; } }
	});
	const j1 = await (await post('/search', { title: '判断题一号：地球是平的', type: 'judgement', options: '正确\n错误' }, env)).json();
	check('判断题回文字（错误）', j1.code === 1 && j1.answer === '错误', JSON.stringify(j1));

	// 判断题，选项带字母
	const j2 = await (await post('/search', { title: '判断题二号：光年是时间单位', type: 'judgement', options: 'A. 正确\nB. 错误' }, env)).json();
	check('带字母的判断题回字母', j2.code === 1 && j2.answer === 'B', JSON.stringify(j2));

	// 判断题完全没选项时，A/B 映射为 正确/错误
	const j3 = await (await post('/search', { title: '判断题三号：无选项', type: 'judgement', options: '' }, env)).json();
	check('无选项判断题回正确/错误', j3.code === 1 && ['正确', '错误'].includes(j3.answer), JSON.stringify(j3));

	// 多选题选项没有字母 → 回文字，避免 OCS 无法按字母选择
	const envMulti = makeEnv({
		AI: { async run() { return { choices: [{ message: { content: '{"letters":["A","C"],"text":"","reason":"多选"}' } }] }; } }
	});
	const m1 = await (await post('/search', { title: '多选题无字母选项', type: 'multiple', options: '甲\n乙\n丙\n丁' }, envMulti)).json();
	check('无字母多选回文字串', m1.code === 1 && m1.answer === '甲#丙', JSON.stringify(m1));
}

console.log('13) 选项挤在一行（真实案例）');
{
	// 案例 1：一行空格分隔、无字母 ——「肉类 电子产品 水果刀 化妆品」
	const envA = makeEnv({
		AI: { async run() { return { choices: [{ message: { content: '{"letters":["A","C"],"text":"","reason":"多选"}' } }] }; } }
	});
	const a = await (await post('/search', {
		title: '请选择禁止托运行李物品：（ ）',
		type: 'multiple',
		options: '肉类 电子产品 水果刀 化妆品'
	}, envA)).json();
	check('空格分隔的选项被拆成 4 项', a.code === 1 && a.answer === '肉类#水果刀', JSON.stringify(a));

	// 案例 2：一行里带字母 ——「A.选院系 B.跨专业选课 C.选老师 D.跨年级选课」
	const envB = makeEnv({
		AI: { async run() { return { choices: [{ message: { content: '{"letters":["A","B","D"],"text":"","reason":"多选"}' } }] }; } }
	});
	const b = await (await post('/search', {
		title: '学生可以：',
		type: 'multiple',
		options: 'A.选院系 B.跨专业选课 C.选老师 D.跨年级选课'
	}, envB)).json();
	check('一行字母前缀被拆成 4 项并回字母', b.code === 1 && b.answer === 'A#B#D', JSON.stringify(b));
}

console.log('14) 文字模式（answerFormat=text，OCS 默认走文字精确匹配）');
{
	const env = makeEnv({
		OCS_SETTINGS: memKV(),
		AI: { async run() { return { choices: [{ message: { content: '{"letters":["B"],"text":"","reason":"t"}' } }] }; } }
	});
	await (await post('/api/settings', { answerFormat: 'text' }, env)).json();
	const r = await (await post('/search', { title: '文字模式单选', type: 'single', options: 'A. 甲\nB. 乙' }, env)).json();
	check('单选回文字（乙）', r.code === 1 && r.answer === '乙', JSON.stringify(r));

	const envM = makeEnv({
		OCS_SETTINGS: memKV(),
		AI: { async run() { return { choices: [{ message: { content: '{"letters":["A","C"],"text":"","reason":"t"}' } }] }; } }
	});
	await (await post('/api/settings', { answerFormat: 'text' }, envM)).json();
	const m = await (await post('/search', { title: '文字模式多选', type: 'multiple', options: 'A. 甲\nB. 乙\nC. 丙' }, envM)).json();
	check('多选回文字并用 # 连接', m.code === 1 && m.answer === '甲#丙', JSON.stringify(m));
}

console.log('15) KV 用量与清理');
{
	const kv = memKV();
	const env = makeEnv({ OCS_SETTINGS: kv });
	// 先产生几条记录
	await (await post('/search', { title: 'KV测试题一', type: 'single', options: 'A. 甲\nB. 乙' }, env)).json();
	await (await post('/search', { title: 'KV测试题二', type: 'single', options: 'A. 甲\nB. 乙' }, env)).json();
	await new Promise((r) => setTimeout(r, 50));

	// 统计
	const stats = await (await get('/api/kv/stats', env)).json();
	check('KV 统计回报记录条数', stats.code === 1 && stats.logCount >= 1, JSON.stringify(stats).slice(0, 160));
	check('KV 统计含存储大小', stats.code === 1 && typeof stats.storage.log === 'number', JSON.stringify(stats).slice(0, 160));
	check('KV 统计含免费额度', stats.code === 1 && stats.limits.writesPerDay === 1000, JSON.stringify(stats).slice(0, 160));

	// 关闭记录后不再写入
	await (await post('/api/settings', { logEnabled: false }, env)).json();
	const before = (await (await get('/api/kv/stats', env)).json()).logCount;
	await (await post('/search', { title: 'KV测试题三：关闭记录', type: 'single', options: 'A. 甲\nB. 乙' }, env)).json();
	const after = (await (await get('/api/kv/stats', env)).json()).logCount;
	check('关闭记录后不新增', after === before, before + ' -> ' + after);

	// 清理
	await (await post('/api/settings', { logEnabled: true }, env)).json();
	const cleared = await (await post('/api/kv/clear', { what: 'log' }, env)).json();
	check('清空记录成功', cleared.code === 1, JSON.stringify(cleared));
	const afterClear = await (await get('/api/kv/stats', env)).json();
	check('清空后条数为 0', afterClear.logCount === 0, JSON.stringify(afterClear).slice(0, 120));
}

console.log('16) Workers AI 额度接口');
{
	const env = makeEnv({ OCS_SETTINGS: memKV() });
	const r = await (await get('/api/ai/usage', env)).json();
	check('未配置时回 configured=false', r.code === 1 && r.configured === false, JSON.stringify(r).slice(0, 160));
	check('回传每日额度 10000', r.limit === 10000, JSON.stringify(r).slice(0, 120));
	check('未配置有提示文案', typeof r.msg === 'string' && r.msg.length > 0, JSON.stringify(r).slice(0, 120));

	// 设定里带了假 token，查询会失败 → 不应该抛错，而是回错误讯息
	await (await post('/api/settings', { cfAccountId: '0123456789abcdef0123456789abcdef', cfAnalyticsToken: 'fake-token' }, env)).json();
	const r2 = await (await get('/api/ai/usage', env)).json();
	check('配置后仍回 200 且不崩', r2.code === 1, JSON.stringify(r2).slice(0, 160));
	check('查询失败有错误讯息', r2.used === null && typeof r2.msg === 'string', JSON.stringify(r2).slice(0, 200));
}

console.log('17) 图片题');
{
	const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
	let seen = null;
	const env = makeEnv({
		OCS_SETTINGS: memKV(),
		AI: {
			async run(model, opts) {
				seen = { model, messages: opts.messages };
				return { choices: [{ message: { content: '{"letters":["B"],"text":"","reason":"看图"}' } }] };
			}
		}
	});

	const r = await (await post('/search', { title: '图片题：选出图中的形状', type: 'single', options: 'A. 圆\nB. 方', images: [PNG] }, env)).json();
	check('图片题回答案', r.code === 1 && r.answer === 'B', JSON.stringify(r).slice(0, 160));

	const userMsg = seen && seen.messages && seen.messages[1];
	check('user 讯息变成阵列', Array.isArray(userMsg.content), typeof (userMsg && userMsg.content));
	check('含 text 区块', Array.isArray(userMsg.content) && userMsg.content[0].type === 'text', JSON.stringify(userMsg).slice(0, 120));
	check('含 image_url 区块', Array.isArray(userMsg.content) && userMsg.content.some((p) => p.type === 'image_url' && /^data:image\/png;base64,/.test(p.image_url.url)), '');
	check('提示词提到图片题', Array.isArray(userMsg.content) && /图片题/.test(userMsg.content[0].text), '');
	check('自动用视觉模型', seen && /llama-4-scout/.test(seen.model), String(seen && seen.model));

	// 关掉图片题 → 只按文字作答
	const env2 = makeEnv({
		OCS_SETTINGS: memKV(),
		AI: {
			async run(model, opts) {
				seen = { model, messages: opts.messages };
				return { choices: [{ message: { content: '{"letters":["A"],"text":"","reason":"文字"}' } }] };
			}
		}
	});
	await (await post('/api/settings', { visionEnabled: false }, env2)).json();
	const r2 = await (await post('/search', { title: '图片题：关闭后', type: 'single', options: 'A. 甲\nB. 乙', images: [PNG] }, env2)).json();
	check('关闭图片题仍能作答', r2.code === 1, JSON.stringify(r2).slice(0, 120));
	check('关闭后 user 讯息是字串', typeof seen.messages[1].content === 'string', typeof seen.messages[1].content);
	check('关闭后不用视觉模型', seen && !/llama-4-scout/.test(seen.model), String(seen && seen.model));

	// 过多图片只取 3 张；非法字串忽略
	const env3 = makeEnv({
		OCS_SETTINGS: memKV(),
		AI: {
			async run(model, opts) {
				seen = { model, messages: opts.messages };
				return { choices: [{ message: { content: '{"letters":["A"],"text":"","reason":"x"}' } }] };
			}
		}
	});
	await (await post('/search', {
		title: '图片题：多图',
		type: 'single',
		options: 'A. 甲\nB. 乙',
		images: [PNG, PNG, PNG, PNG, 'not-an-image', 'https://example.com/a.png']
	}, env3)).json();
	const parts = seen.messages[1].content.filter((p) => p.type === 'image_url');
	check('最多只送 3 张图', parts.length === 3, 'got ' + parts.length);

	// 图片题不快取：两次相同请求都要打模型
	let calls = 0;
	const env4 = makeEnv({
		OCS_SETTINGS: memKV(),
		AI: {
			async run() {
				calls++;
				return { choices: [{ message: { content: '{"letters":["A"],"text":"","reason":"x"}' } }] };
			}
		}
	});
	await (await post('/search', { title: '图片题：快取测试', type: 'single', options: 'A. 甲\nB. 乙', images: [PNG] }, env4)).json();
	await (await post('/search', { title: '图片题：快取测试', type: 'single', options: 'A. 甲\nB. 乙', images: [PNG] }, env4)).json();
	check('图片题不读快取（2 次请求 × OCR+作答 = 4 次）', calls === 4, 'calls=' + calls);
}

console.log('18) 图片网址补救（OCS 未开图片优化时）');
{
	const realFetch = globalThis.fetch;
	const fetched = [];
	globalThis.fetch = async (input) => {
		const url = typeof input === 'string' ? input : input.url;
		fetched.push(url);
		// 回一张 1x1 PNG
		const bytes = Uint8Array.from(
			Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
		);
		return new Response(bytes, { status: 200, headers: { 'content-type': 'image/png' } });
	};

	let seen = null;
	const env = makeEnv({
		OCS_SETTINGS: memKV(),
		AI: {
			async run(model, opts) {
				seen = { model, messages: opts.messages };
				return { choices: [{ message: { content: '{"letters":["A"],"text":"","reason":"看图"}' } }] };
			}
		}
	});

	const title = '【Fill in the Blank】 https://p.ananas.chaoxing.com/star3/origin/cf7474e95cf1565fb7334ef6ad4e11ca.png';
	const r = await (await post('/search', { title, type: 'single', options: 'A. 甲\nB. 乙' }, env)).json();

	check('文字含图片网址也能作答', r.code === 1, JSON.stringify(r).slice(0, 160));
	check('有去抓那个图片网址', fetched.some((u) => u.includes('p.ananas.chaoxing.com')), fetched.join(','));
	check('抓到的图变成 image_url 区块', Array.isArray(seen.messages[1].content) && seen.messages[1].content.some((p) => p.type === 'image_url'), '');

	// 内网位址要被挡掉
	fetched.length = 0;
	const env2 = makeEnv({
		OCS_SETTINGS: memKV(),
		AI: { async run() { return { choices: [{ message: { content: '{"letters":["A"],"text":"","reason":"x"}' } }] }; } }
	});
	await (await post('/search', { title: '内网测试 http://127.0.0.1/a.png', type: 'single', options: 'A. 甲\nB. 乙' }, env2)).json();
	check('不抓内网位址', !fetched.some((u) => u.includes('127.0.0.1')), fetched.join(','));

	globalThis.fetch = realFetch;
}

console.log('20) 听力题（音频转录）');
{
	const realFetch = globalThis.fetch;
	const fetched = [];
	globalThis.fetch = async (input) => {
		const url = typeof input === 'string' ? input : input.url;
		fetched.push(url);
		return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200, headers: { 'content-type': 'audio/mpeg' } });
	};

	let promptSeen = '';
	let whisperCalled = false;
	const env = makeEnv({
		OCS_SETTINGS: memKV(),
		AI: {
			async run(model, opts) {
				if (String(model).includes('whisper')) {
					whisperCalled = true;
					check('转录时有传 audio', typeof opts.audio === 'string' && opts.audio.length > 0, typeof opts.audio);
					return { text: 'The first step is to give first aid.' };
				}
				promptSeen = opts.messages[1].content;
				return { choices: [{ message: { content: '{"letters":[],"text":"first aid","reason":"听力"}' } }] };
			}
		}
	});

	const r = await (await post('/search', {
		title: '听力填空：The first step is to ___ .（音频 https://example.com/audio/unit1.mp3）',
		type: 'completion',
		options: ''
	}, env)).json();

	check('有去抓音频', fetched.some((u) => u.includes('unit1.mp3')), fetched.join(','));
	check('有呼叫 Whisper', whisperCalled, '');
	check('提示词注入转录内容', /听力题/.test(promptSeen) && /first aid/.test(promptSeen), String(promptSeen).slice(-160));
	check('听力题回答案', r.code === 1 && r.answer === 'first aid', JSON.stringify(r).slice(0, 160));

	// 关掉听力题 → 不转录
	whisperCalled = false;
	fetched.length = 0;
	const env2 = makeEnv({
		OCS_SETTINGS: memKV(),
		AI: {
			async run(model) {
				if (String(model).includes('whisper')) {
					whisperCalled = true;
					return { text: 'x' };
				}
				return { choices: [{ message: { content: '{"letters":[],"text":"答案","reason":"x"}' } }] };
			}
		}
	});
	await (await post('/api/settings', { audioEnabled: false }, env2)).json();
	await (await post('/search', { title: '听力填空：___ https://example.com/a.mp3', type: 'completion', options: '' }, env2)).json();
	check('关闭听力题后不转录', !whisperCalled, '');

	globalThis.fetch = realFetch;
}

console.log('21) 外部语音转录（OpenAI 相容 /audio/transcriptions）');
{
	const realFetch = globalThis.fetch;
	let asrCall = null;
	globalThis.fetch = async (input, init) => {
		const url = typeof input === 'string' ? input : input.url;
		if (url.includes('/audio/transcriptions')) {
			asrCall = { url, headers: init && init.headers, body: init && init.body };
			return new Response(JSON.stringify({ text: 'First aid is the first step.' }), { status: 200, headers: { 'content-type': 'application/json' } });
		}
		return new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'content-type': 'audio/mpeg' } });
	};

	let promptSeen = '';
	let cfWhisperCalled = false;
	const env = makeEnv({
		OCS_SETTINGS: memKV(),
		AI: {
			async run(model, opts) {
				if (String(model).includes('whisper')) { cfWhisperCalled = true; return { text: 'cf' }; }
				promptSeen = opts.messages[1].content;
				return { choices: [{ message: { content: '{"letters":[],"text":"first aid","reason":"听力"}' } }] };
			}
		}
	});

	await (await post('/api/settings', { asrBaseURL: 'https://api.openai.com/v1', asrApiKey: 'sk-test', asrModel: 'whisper-1' }, env)).json();

	const r = await (await post('/search', {
		title: '听力填空：The first step is ___ （音频 https://example.com/u1.mp3）',
		type: 'completion',
		options: ''
	}, env)).json();

	check('有呼叫外部 ASR', Boolean(asrCall), '');
	check('ASR 用 Bearer 授权', asrCall && String(asrCall.headers && asrCall.headers.Authorization).startsWith('Bearer sk-test'), JSON.stringify(asrCall && asrCall.headers));
	check('ASR 用 multipart 上传', asrCall && asrCall.body instanceof FormData, String(asrCall && asrCall.body && asrCall.body.constructor && asrCall.body.constructor.name));
	check('有设定 model 栏位', asrCall && asrCall.body instanceof FormData && asrCall.body.get('model') === 'whisper-1', String(asrCall && asrCall.body && asrCall.body.get && asrCall.body.get('model')));
	check('转录文字进提示词', /First aid is the first step/.test(promptSeen), String(promptSeen).slice(-120));
	check('不重复用 Workers AI Whisper', !cfWhisperCalled, '');
	check('答案正确', r.code === 1 && r.answer === 'first aid', JSON.stringify(r).slice(0, 140));

	globalThis.fetch = realFetch;
}

console.log('22) 填空答案格式（换行／编号）＋ 填空专用模型');
{
	// 模型用换行 + 编号回四个答案 → 要变成 # 分隔
	const env = makeEnv({
		OCS_SETTINGS: memKV(),
		AI: {
			async run() {
				return { choices: [{ message: { content: JSON.stringify({ letters: [], text: '1. play tennis\n2. my ankle\n3) going to do\n④ a bandage', reason: '补全' }) } }] };
			}
		}
	});
	const r = await (await post('/search', {
		title: 'Listen and complete the conversation. (1) ______ (2) ______ (3) ______ (4) ______',
		type: 'completion',
		options: ''
	}, env)).json();
	check('换行与编号被转成 #', r.code === 1 && r.answer === 'play tennis#my ankle#going to do#a bandage', JSON.stringify(r).slice(0, 200));

	// 填空专用模型：Cloudflare 模式下应改用 completionModel
	let usedModel = '';
	const env2 = makeEnv({
		OCS_SETTINGS: memKV(),
		AI: {
			async run(model) {
				usedModel = model;
				return { choices: [{ message: { content: '{"letters":[],"text":"答案","reason":"x"}' } }] };
			}
		}
	});
	await (await post('/api/settings', { completionModel: '@cf/qwen/qwen3.8-27b' }, env2)).json();
	await (await post('/search', { title: '填空测试 ______', type: 'completion', options: '' }, env2)).json();
	check('填空题改用 completionModel', usedModel === '@cf/qwen/qwen3.8-27b', usedModel);
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
