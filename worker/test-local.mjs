/**
 * 本機驗證 Worker 邏輯（不連網、不需要 Cloudflare 帳號）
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

/** 記憶體版 KV，模擬 Cloudflare KV */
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

/** 模擬 Cloudflare Cache API（Worker 內用 caches.default） */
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

console.log('1) 頁面與健康檢查');
{
	const page = await call('/');
	const html = await page.text();
	check('GET / 回 HTML', page.status === 200 && html.includes('AI 题库 · 控制台'));
	check('頁面注入模型清單', html.includes('@cf/qwen/qwen3.8-27b'));

	const health = await call('/health');
	const h = await health.json();
	check('/health ok', h.code === 1 && h.ok === true);
	check('/health 回報模型', typeof h.model === 'string' && h.model.length > 0);
}

console.log('2) 設定 API 與權限');
{
	const noToken = await call('/api/settings');
	check('無 token 回 401', noToken.status === 401);

	const ok = await call('/api/settings', { headers: { 'x-access-token': TOKEN } });
	const data = await ok.json();
	check('有 token 可讀設定', ok.status === 200 && data.code === 1);
	check('API Key 不會外洩', !('apiKey' in data.settings) && 'hasApiKey' in data.settings);

	const saved = await post('/api/settings', { cfModel: '@cf/meta/llama-4-scout-17b-16e-instruct', maxTokens: 256 });
	const s = await saved.json();
	check('可儲存設定', s.code === 1 && s.settings.maxTokens === 256 && s.settings.cfModel.includes('llama-4-scout'));

	const restore = await post('/api/settings', { cfModel: '@cf/qwen/qwen3.8-27b', maxTokens: 512 });
	check('可還原設定', (await restore.json()).settings.cfModel.includes('qwen'));
}

console.log('3) 搜題（token 在 header / path / query）');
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
	check('錯誤 token 回 401', bad.status === 401);
}

console.log('4) 探測與診斷');
{
	const head = await call('/search', { method: 'HEAD' });
	check('HEAD 探測回 200', head.status === 200);

	const last = await call('/last');
	check('/last 可讀', last.status === 200);
}

console.log('5) 試答 API');
{
	const r = await post('/api/test', { title: '测试题', type: 'single', options: 'A. 甲\nB. 乙' });
	const j = await r.json();
	check('/api/test 回答案與模型', j.code === 1 && Boolean(j.answer) && Boolean(j.model), JSON.stringify(j));
}

console.log('6) 多模型投票');
{
	let calls = 0;
	const env = makeEnv({
		AI: {
			async run(model, opts) {
				calls++;
				const user = opts.messages?.[1]?.content || '';
				// 兩票 B、一票 A，測多數決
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
	check('多數決取 B', j.code === 1 && j.answer === 'B', JSON.stringify(j));
	check('並行呼叫 3 次', calls >= 3, 'calls=' + calls);
	check('reason 標註投票', String(j.reason || '').includes('投票'), JSON.stringify(j.reason));
}

console.log('7) 答題記錄 / 錯題本');
{
	const env = makeEnv({ OCS_SETTINGS: memKV() });
	await post('/search', { title: '计算机中 1KB 是多少字节', type: 'single', options: 'A. 1000\nB. 1024' }, env);
	const list = await (await call('/api/log?limit=10', { headers: { 'x-access-token': TOKEN } }, env)).json();
	check('搜題後寫入記錄', list.code === 1 && list.entries.length === 1, JSON.stringify(list).slice(0, 200));
	check('自動分類為计算机', list.entries[0]?.category === '计算机', list.entries[0]?.category);

	const id = list.entries[0].id;
	const marked = await post('/api/log/mark', { id, verdict: 'wrong' }, env);
	check('可標記為錯題', (await marked.json()).code === 1);

	const after = await (await call('/api/log', { headers: { 'x-access-token': TOKEN } }, env)).json();
	check('統計反映錯題', after.stats.wrong === 1 && after.stats.accuracy === 0, JSON.stringify(after.stats));

	const unmark = await post('/api/log/mark', { id, verdict: null }, env);
	const final = await (await call('/api/log', { headers: { 'x-access-token': TOKEN } }, env)).json();
	check('可取消標記', (await unmark.json()).code === 1 && final.stats.wrong === 0);
}

console.log('8) 提示詞建議');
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
	check('/api/suggest 回建議', j.code === 1 && String(j.suggestion).includes('规则'), JSON.stringify(j).slice(0, 200));
}

console.log('9) 選項順序不同（亂序）仍能正確對應');
{
	const env = makeEnv();
	const title = '下列哪项属于光合作用的产物？';
	const opts1 = 'A. 二氧化碳\nB. 氧气\nC. 水\nD. 无机盐';
	const a1 = await (await post('/search', { title, type: 'single', options: opts1 }, env)).json();
	check('第一次作答回 B', a1.code === 1 && a1.answer === 'B', JSON.stringify(a1));

	// 同一題、選項換位：氧氣跑到 C
	const opts2 = 'A. 水\nB. 无机盐\nC. 氧气\nD. 二氧化碳';
	const a2 = await (await post('/search', { title, type: 'single', options: opts2 }, env)).json();
	check('亂序後命中快取', a2.cached === true, JSON.stringify(a2));
	check('答案跟著選項位移到 C', a2.answer === 'C', JSON.stringify(a2));

	// 再換一次：氧氣跑到 A
	const opts3 = 'A. 氧气\nB. 水\nC. 二氧化碳\nD. 无机盐';
	const a3 = await (await post('/search', { title, type: 'single', options: opts3 }, env)).json();
	check('再換位回 A', a3.answer === 'A', JSON.stringify(a3));
}

console.log('10) 選項措辭略有差異（相似但不完全相同）');
{
	const env = makeEnv();
	const title = '下列哪项属于光合作用的产物？'; // 與第 9 組同題，沿用其快取
	const fuzzy = 'A. 水\nB. 二氧化碳\nC. 氧气（O2）\nD. 无机盐';
	const r = await (await post('/search', { title, type: 'single', options: fuzzy }, env)).json();
	check('措辭微調仍命中快取', r.cached === true, JSON.stringify(r));
	check('模糊匹配到 C', r.answer === 'C', JSON.stringify(r));

	const totallyDiff = 'A. 甲\nB. 乙\nC. 丙\nD. 丁';
	const r2 = await (await post('/search', { title, type: 'single', options: totallyDiff }, env)).json();
	check('選項語意完全不同時重新作答', r2.cached === false, JSON.stringify(r2));
}

console.log('11) 模型交白卷時的保底');
{
	// 第一次空、強制重問給 B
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
	check('強制重問後回 B', r1.code === 1 && r1.answer === 'B', JSON.stringify(r1));
	check('標註強制作答', String(r1.reason).includes('强制作答'), r1.reason);
	check('確實問了兩次', calls >= 2, 'calls=' + calls);

	// 兩次都空 → 取默認選項
	const env2 = makeEnv({
		AI: { async run() { return { choices: [{ message: { content: '{"letters":[],"text":"","reason":"看不懂"}' } }] }; } }
	});
	const r2 = await (await post('/search', { title: '白卷测试题二号', type: 'single', options: 'A. 甲\nB. 乙\nC. 丙' }, env2)).json();
	check('兩次都空仍回答案', r2.code === 1 && r2.answer === 'A', JSON.stringify(r2));
	check('標註默認選項', String(r2.reason).includes('默认选项'), r2.reason);

	// 填空題兩次都空 → 給占位答案
	const r3 = await (await post('/search', { title: '白卷测试题三号填空', type: 'completion', options: '' }, env2)).json();
	check('填空題不空手', r3.code === 1 && String(r3.answer).length > 0, JSON.stringify(r3));
}

console.log('12) 判断题 / 无字母选项');
{
	// 判断题，选项只有「正确 / 错误」（无 A/B 前缀），模型回 B → 应输出「错误」文字
	const env = makeEnv({
		AI: { async run() { return { choices: [{ message: { content: '{"letters":["B"],"text":"","reason":"判断"}' } }] }; } }
	});
	const j1 = await (await post('/search', { title: '判断题一号：地球是平的', type: 'judgement', options: '正确\n错误' }, env)).json();
	check('判斷題回文字（错误）', j1.code === 1 && j1.answer === '错误', JSON.stringify(j1));

	// 判断题，选项带字母
	const j2 = await (await post('/search', { title: '判断题二号：光年是时间单位', type: 'judgement', options: 'A. 正确\nB. 错误' }, env)).json();
	check('帶字母的判斷題回字母', j2.code === 1 && j2.answer === 'B', JSON.stringify(j2));

	// 判断题完全没选项时，A/B 映射为 正确/错误
	const j3 = await (await post('/search', { title: '判断题三号：无选项', type: 'judgement', options: '' }, env)).json();
	check('無選項判斷題回正确/错误', j3.code === 1 && ['正确', '错误'].includes(j3.answer), JSON.stringify(j3));

	// 多选题选项没有字母 → 回文字，避免 OCS 无法按字母选择
	const envMulti = makeEnv({
		AI: { async run() { return { choices: [{ message: { content: '{"letters":["A","C"],"text":"","reason":"多选"}' } }] }; } }
	});
	const m1 = await (await post('/search', { title: '多选题无字母选项', type: 'multiple', options: '甲\n乙\n丙\n丁' }, envMulti)).json();
	check('無字母多選回文字串', m1.code === 1 && m1.answer === '甲#丙', JSON.stringify(m1));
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
	check('單選回文字（乙）', r.code === 1 && r.answer === '乙', JSON.stringify(r));

	const envM = makeEnv({
		OCS_SETTINGS: memKV(),
		AI: { async run() { return { choices: [{ message: { content: '{"letters":["A","C"],"text":"","reason":"t"}' } }] }; } }
	});
	await (await post('/api/settings', { answerFormat: 'text' }, envM)).json();
	const m = await (await post('/search', { title: '文字模式多选', type: 'multiple', options: 'A. 甲\nB. 乙\nC. 丙' }, envM)).json();
	check('多選回文字並用 # 連接', m.code === 1 && m.answer === '甲#丙', JSON.stringify(m));
}

console.log('15) KV 用量與清理');
{
	const kv = memKV();
	const env = makeEnv({ OCS_SETTINGS: kv });
	// 先產生幾條記錄
	await (await post('/search', { title: 'KV测试题一', type: 'single', options: 'A. 甲\nB. 乙' }, env)).json();
	await (await post('/search', { title: 'KV测试题二', type: 'single', options: 'A. 甲\nB. 乙' }, env)).json();
	await new Promise((r) => setTimeout(r, 50));

	// 統計
	const stats = await (await get('/api/kv/stats', env)).json();
	check('KV 統計回報記錄條數', stats.code === 1 && stats.logCount >= 1, JSON.stringify(stats).slice(0, 160));
	check('KV 統計含存儲大小', stats.code === 1 && typeof stats.storage.log === 'number', JSON.stringify(stats).slice(0, 160));
	check('KV 統計含免費額度', stats.code === 1 && stats.limits.writesPerDay === 1000, JSON.stringify(stats).slice(0, 160));

	// 關閉記錄後不再寫入
	await (await post('/api/settings', { logEnabled: false }, env)).json();
	const before = (await (await get('/api/kv/stats', env)).json()).logCount;
	await (await post('/search', { title: 'KV测试题三：关闭记录', type: 'single', options: 'A. 甲\nB. 乙' }, env)).json();
	const after = (await (await get('/api/kv/stats', env)).json()).logCount;
	check('關閉記錄後不新增', after === before, before + ' -> ' + after);

	// 清理
	await (await post('/api/settings', { logEnabled: true }, env)).json();
	const cleared = await (await post('/api/kv/clear', { what: 'log' }, env)).json();
	check('清空記錄成功', cleared.code === 1, JSON.stringify(cleared));
	const afterClear = await (await get('/api/kv/stats', env)).json();
	check('清空後條數為 0', afterClear.logCount === 0, JSON.stringify(afterClear).slice(0, 120));
}

console.log('16) Workers AI 額度接口');
{
	const env = makeEnv({ OCS_SETTINGS: memKV() });
	const r = await (await get('/api/ai/usage', env)).json();
	check('未配置時回 configured=false', r.code === 1 && r.configured === false, JSON.stringify(r).slice(0, 160));
	check('回傳每日額度 10000', r.limit === 10000, JSON.stringify(r).slice(0, 120));
	check('未配置有提示文案', typeof r.msg === 'string' && r.msg.length > 0, JSON.stringify(r).slice(0, 120));

	// 設定裡帶了假 token，查詢會失敗 → 不應該拋錯，而是回錯誤訊息
	await (await post('/api/settings', { cfAccountId: '0123456789abcdef0123456789abcdef', cfAnalyticsToken: 'fake-token' }, env)).json();
	const r2 = await (await get('/api/ai/usage', env)).json();
	check('配置後仍回 200 且不崩', r2.code === 1, JSON.stringify(r2).slice(0, 160));
	check('查詢失敗有錯誤訊息', r2.used === null && typeof r2.msg === 'string', JSON.stringify(r2).slice(0, 200));
}

console.log('17) 圖片題');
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

	const r = await (await post('/search', { title: '圖片題：選出圖中的形狀', type: 'single', options: 'A. 圓\nB. 方', images: [PNG] }, env)).json();
	check('圖片題回答案', r.code === 1 && r.answer === 'B', JSON.stringify(r).slice(0, 160));

	const userMsg = seen && seen.messages && seen.messages[1];
	check('user 訊息變成陣列', Array.isArray(userMsg.content), typeof (userMsg && userMsg.content));
	check('含 text 區塊', Array.isArray(userMsg.content) && userMsg.content[0].type === 'text', JSON.stringify(userMsg).slice(0, 120));
	check('含 image_url 區塊', Array.isArray(userMsg.content) && userMsg.content.some((p) => p.type === 'image_url' && /^data:image\/png;base64,/.test(p.image_url.url)), '');
	check('提示詞提到圖片題', Array.isArray(userMsg.content) && /圖片題/.test(userMsg.content[0].text), '');
	check('自動用視覺模型', seen && /llama-4-scout/.test(seen.model), String(seen && seen.model));

	// 關掉圖片題 → 只按文字作答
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
	const r2 = await (await post('/search', { title: '圖片題：關閉後', type: 'single', options: 'A. 甲\nB. 乙', images: [PNG] }, env2)).json();
	check('關閉圖片題仍能作答', r2.code === 1, JSON.stringify(r2).slice(0, 120));
	check('關閉後 user 訊息是字串', typeof seen.messages[1].content === 'string', typeof seen.messages[1].content);
	check('關閉後不用視覺模型', seen && !/llama-4-scout/.test(seen.model), String(seen && seen.model));

	// 過多圖片只取 3 張；非法字串忽略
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
		title: '圖片題：多圖',
		type: 'single',
		options: 'A. 甲\nB. 乙',
		images: [PNG, PNG, PNG, PNG, 'not-an-image', 'https://example.com/a.png']
	}, env3)).json();
	const parts = seen.messages[1].content.filter((p) => p.type === 'image_url');
	check('最多只送 3 張圖', parts.length === 3, 'got ' + parts.length);

	// 圖片題不快取：兩次相同請求都要打模型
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
	await (await post('/search', { title: '圖片題：快取測試', type: 'single', options: 'A. 甲\nB. 乙', images: [PNG] }, env4)).json();
	await (await post('/search', { title: '圖片題：快取測試', type: 'single', options: 'A. 甲\nB. 乙', images: [PNG] }, env4)).json();
	check('圖片題不讀快取（呼叫 2 次）', calls === 2, 'calls=' + calls);
}

console.log('18) 圖片網址補救（OCS 未開圖片優化時）');
{
	const realFetch = globalThis.fetch;
	const fetched = [];
	globalThis.fetch = async (input) => {
		const url = typeof input === 'string' ? input : input.url;
		fetched.push(url);
		// 回一張 1x1 PNG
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
				return { choices: [{ message: { content: '{"letters":["A"],"text":"","reason":"看圖"}' } }] };
			}
		}
	});

	const title = '【Fill in the Blank】 https://p.ananas.chaoxing.com/star3/origin/cf7474e95cf1565fb7334ef6ad4e11ca.png';
	const r = await (await post('/search', { title, type: 'single', options: 'A. 甲\nB. 乙' }, env)).json();

	check('文字含圖片網址也能作答', r.code === 1, JSON.stringify(r).slice(0, 160));
	check('有去抓那個圖片網址', fetched.some((u) => u.includes('p.ananas.chaoxing.com')), fetched.join(','));
	check('抓到的圖變成 image_url 區塊', Array.isArray(seen.messages[1].content) && seen.messages[1].content.some((p) => p.type === 'image_url'), '');

	// 內網位址要被擋掉
	fetched.length = 0;
	const env2 = makeEnv({
		OCS_SETTINGS: memKV(),
		AI: { async run() { return { choices: [{ message: { content: '{"letters":["A"],"text":"","reason":"x"}' } }] }; } }
	});
	await (await post('/search', { title: '內網測試 http://127.0.0.1/a.png', type: 'single', options: 'A. 甲\nB. 乙' }, env2)).json();
	check('不抓內網位址', !fetched.some((u) => u.includes('127.0.0.1')), fetched.join(','));

	globalThis.fetch = realFetch;
}

console.log('20) 聽力題（音頻轉錄）');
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
					check('轉錄時有傳 audio', typeof opts.audio === 'string' && opts.audio.length > 0, typeof opts.audio);
					return { text: 'The first step is to give first aid.' };
				}
				promptSeen = opts.messages[1].content;
				return { choices: [{ message: { content: '{"letters":[],"text":"first aid","reason":"聽力"}' } }] };
			}
		}
	});

	const r = await (await post('/search', {
		title: '聽力填空：The first step is to ___ .（音頻 https://example.com/audio/unit1.mp3）',
		type: 'completion',
		options: ''
	}, env)).json();

	check('有去抓音頻', fetched.some((u) => u.includes('unit1.mp3')), fetched.join(','));
	check('有呼叫 Whisper', whisperCalled, '');
	check('提示詞注入轉錄內容', /聽力題/.test(promptSeen) && /first aid/.test(promptSeen), String(promptSeen).slice(-160));
	check('聽力題回答案', r.code === 1 && r.answer === 'first aid', JSON.stringify(r).slice(0, 160));

	// 關掉聽力題 → 不轉錄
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
	await (await post('/search', { title: '聽力填空：___ https://example.com/a.mp3', type: 'completion', options: '' }, env2)).json();
	check('關閉聽力題後不轉錄', !whisperCalled, '');

	globalThis.fetch = realFetch;
}

console.log('21) 外部語音轉錄（OpenAI 相容 /audio/transcriptions）');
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
				return { choices: [{ message: { content: '{"letters":[],"text":"first aid","reason":"聽力"}' } }] };
			}
		}
	});

	await (await post('/api/settings', { asrBaseURL: 'https://api.openai.com/v1', asrApiKey: 'sk-test', asrModel: 'whisper-1' }, env)).json();

	const r = await (await post('/search', {
		title: '聽力填空：The first step is ___ （音頻 https://example.com/u1.mp3）',
		type: 'completion',
		options: ''
	}, env)).json();

	check('有呼叫外部 ASR', Boolean(asrCall), '');
	check('ASR 用 Bearer 授權', asrCall && String(asrCall.headers && asrCall.headers.Authorization).startsWith('Bearer sk-test'), JSON.stringify(asrCall && asrCall.headers));
	check('ASR 用 multipart 上傳', asrCall && asrCall.body instanceof FormData, String(asrCall && asrCall.body && asrCall.body.constructor && asrCall.body.constructor.name));
	check('有設定 model 欄位', asrCall && asrCall.body instanceof FormData && asrCall.body.get('model') === 'whisper-1', String(asrCall && asrCall.body && asrCall.body.get && asrCall.body.get('model')));
	check('轉錄文字進提示詞', /First aid is the first step/.test(promptSeen), String(promptSeen).slice(-120));
	check('不重複用 Workers AI Whisper', !cfWhisperCalled, '');
	check('答案正確', r.code === 1 && r.answer === 'first aid', JSON.stringify(r).slice(0, 140));

	globalThis.fetch = realFetch;
}

console.log('22) 填空答案格式（換行／編號）＋ 填空專用模型');
{
	// 模型用換行 + 編號回四個答案 → 要變成 # 分隔
	const env = makeEnv({
		OCS_SETTINGS: memKV(),
		AI: {
			async run() {
				return { choices: [{ message: { content: JSON.stringify({ letters: [], text: '1. play tennis\n2. my ankle\n3) going to do\n④ a bandage', reason: '補全' }) } }] };
			}
		}
	});
	const r = await (await post('/search', {
		title: 'Listen and complete the conversation. (1) ______ (2) ______ (3) ______ (4) ______',
		type: 'completion',
		options: ''
	}, env)).json();
	check('換行與編號被轉成 #', r.code === 1 && r.answer === 'play tennis#my ankle#going to do#a bandage', JSON.stringify(r).slice(0, 200));

	// 填空專用模型：Cloudflare 模式下應改用 completionModel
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
	await (await post('/search', { title: '填空測試 ______', type: 'completion', options: '' }, env2)).json();
	check('填空題改用 completionModel', usedModel === '@cf/qwen/qwen3.8-27b', usedModel);
}

console.log(`\n結果：${pass} 通過 / ${fail} 失敗`);
process.exit(fail ? 1 : 0);
