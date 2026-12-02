/**
 * 校验 wrapper.json 里的 handler 能否正确解析服务返回，模拟 OCS 的调用方式：
 *   const fn = new Function(handlerString)();   // handler 字符串本身就是 "return (res)=>..."
 *   const result = fn(responseData);
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const wrapper = JSON.parse(fs.readFileSync(path.join(__dirname, 'wrapper.json'), 'utf8'))[0];
const fn = new Function(wrapper.handler)();

async function call(title, type, options) {
	const res = await fetch(wrapper.url, {
		method: 'POST',
		headers: wrapper.headers,
		body: JSON.stringify({ title, type, options })
	});
	const data = await res.json();
	const handled = fn(data);
	return { data, handled };
}

const cases = [
	['【单选题】下列哪项属于光合作用的产物？', 'single', 'A. 二氧化碳\nB. 氧气\nC. 水\nD. 无机盐'],
	['以下哪些是编程语言？', 'multiple', 'A. Python\nB. HTML\nC. Java\nD. JSON'],
	['中国的首都是____', 'completion', '']
];

for (const [title, type, options] of cases) {
	const { data, handled } = await call(title, type, options);
	console.log('--------------------------------------------------');
	console.log('题型:', type);
	console.log('接口:', JSON.stringify(data));
	console.log('handler 结果:', JSON.stringify(handled));
}

// 错误分支：模拟 AI 出错时 handler 是否能把提示信息带回脚本
const errFnResult = fn({ code: 0, msg: '未配置 API Key' });
console.log('--------------------------------------------------');
console.log('错误分支 handler 结果:', JSON.stringify(errFnResult));
