// ==UserScript==
// @name         OCS 音频桥接（多平台）
// @namespace    https://thomaswan.uk/
// @version      4.6.0
// @description  为 OCS 网课助手而写：把音频网址补进题目文字（听力题），并在「只有图片、没有文字」的题目补上占位文字，避免 OCS 报「题目为空」。
// @author       Thomas Wan
// @match        *://*.chaoxing.com/*
// @match        *://*.xuexitong.com/*
// @match        *://*.icve.com.cn/*
// @match        *://*.zhihuishu.com/*
// @match        *://*.icourse163.org/*
// @match        *://*.xuetangx.com/*
// @match        *://*.yuketang.cn/*
// @match        *://*.cmu.edu.cn/*
// @match        *://*.nju.edu.cn/*
// @match        *://*.edu.cn/*
// @grant        none
// ==/UserScript==

/**
 * OCS 的题库接口没有 audio 栏位（只有 title / options / type / images），
 * 所以听力题的音频永远传不到题库。这支脚本负责把音频网址「补」进题目文字。
 *
 * 多平台策略：
 *   1. 先认平台（hostname），用该平台的题目容器选择器
 *   2. 认不出就用通用选择器 + 文字特征（含 ___ 或 （ ）的区块）
 *   3. 音频来源：<audio> / <source> / data-* 属性 / XHR 与 fetch 拦截 / 同源 iframe
 *   4. 右下角徽章显示状态，点一下或 Alt+A 可手动注入
 */

(function () {
  'use strict';

  const VERSION = '4.6.0';

  /* ---------------- 平台定义 ---------------- */

  const PLATFORMS = [
    {
      id: 'chaoxing',
      name: '超星／学习通',
      test: /(^|\.)(chaoxing\.com|xuexitong\.com)$/i,
      selectors: [
        '.Zy_TItle .clearfix',
        '.Zy_TItle',
        '.TiMu .clearfix',
        '.TiMu',
        '.questionLi .mark_name',
        '.questionLi',
        '.mark_item',
        // 新版考试页
        '.exam-question',
        '.question-item',
        '.topic-item',
        '.mark_name',
        '.question-title',
        '.stem',
        '.q_item'
      ]
    },
    {
      id: 'icve',
      name: '智慧职教',
      test: /(^|\.)icve\.com\.cn$/i,
      selectors: ['.e-q-body', '.question-content', '.questionLi', '.mark_item', '.q_content']
    },
    {
      id: 'zhihuishu',
      name: '智慧树',
      test: /(^|\.)zhihuishu\.com$/i,
      // 与 OCS zhs.ts 的 titleTransform 完全一致：
      //   '.subject_describe > div, .smallStem_describe > div:nth-child(2)'
      selectors: [
        '.subject_describe > div',
        '.smallStem_describe > div:nth-child(2)',
        '.subject_describe',
        '.smallStem_describe',
        '.topic_title',
        // 智慧树新版考试／复习介面（reviewTestOrExam / ET-content）
        '.ETC-left .subject_describe',
        '.ETC-left .question-title',
        '.ETC-left .stem',
        '.ETC-left .timu',
        '.ET-content .subject_describe',
        '.content-center .subject_describe'
      ]
    },
    {
      id: 'icourse163',
      name: '中国大学 MOOC',
      test: /(^|\.)icourse163\.org$/i,
      selectors: ['.j-question', '.u-question', '.m-question', '.question']
    },
    {
      id: 'xuetangx',
      name: '学堂在线',
      test: /(^|\.)xuetangx\.com$/i,
      selectors: ['.problem', '.question', '.problem-statement']
    },
    {
      id: 'yuketang',
      name: '雨课堂',
      test: /(^|\.)yuketang\.cn$/i,
      selectors: ['.problem', '.question-item', '.question']
    },
    {
      id: 'generic',
      name: '通用',
      test: /.*/,
      selectors: ['[class*="question"]', '[class*="timu"]', '[class*="subject"]', '[class*="stem"]', '[class*="title"]']
    }
  ];

  const platform = PLATFORMS.find((p) => p.test.test(location.hostname)) || PLATFORMS[PLATFORMS.length - 1];

  const CONFIG = {
    label: '音频',
    hidden: true,
    debug: true,
    // 额外的通用选择器（会排在平台选择器之后）
    extraSelectors: ['.subject_describe', '.topic_title', '.question-title', '.stem', '.problem-statement']
  };

  const MARK = 'data-ocs-audio';

  /* ---------- 智慧树纯图片题：强制往 <p> 塞字 ---------- */
  function forceStemText() {
    if (!/(^|\.)zhihuishu\.com$/i.test(location.hostname)) return;

    // 直接围着 <img> 注入：谁直接包着图片，就往谁里面加符号
    document.querySelectorAll('.questionContent .centent-pre img[src]').forEach((img) => {
      const hosts = [img.parentElement, img.parentElement && img.parentElement.parentElement, img.closest('pre')].filter(Boolean);
      hosts.forEach((host) => {
        if (host.getAttribute('data-ocs-forced')) return;
        if ((host.textContent || '').replace(/\s+/g, '').length > 1) return;
        host.appendChild(document.createTextNode('.'));
        host.setAttribute('data-ocs-forced', '1');
        console.log('[音频桥接] 已强制写入题干文字', host.className || host.tagName);
      });
    });

    // 纯图片填空题：填空区没有文字时也补一个符号
    document.querySelectorAll('.questionContent .fillAnswer').forEach((ul) => {
      if (ul.getAttribute('data-ocs-forced-input')) return;
      if ((ul.textContent || '').replace(/\s+/g, '').length > 2) return;
      const input = ul.querySelector('input[type="text"]');
      if (input && !input.value) input.value = '.';
      ul.setAttribute('data-ocs-forced-input', '1');
    });
  }

  setInterval(forceStemText, 1000);
  window.addEventListener('DOMContentLoaded', forceStemText);

  const MARK_IMG = 'data-ocs-image-title';
  const IMAGE_TITLE_FALLBACK = '【图片题】请看图作答';
  const AUDIO_RE = /^https?:\/\/[^\s"'<>]+?\.(?:mp3|m4a|wav|ogg|flac|aac|opus)(?:\?[^\s"'<>]*)?$/i;

  const log = (...a) => CONFIG.debug && console.log('%c[音频桥接]', 'color:#0071e3', ...a);

  const found = new Map(); // url -> 来源说明
  let injectedUrl = '';
  let injectedOn = null;

  /* ---------------- 状态徽章 ---------------- */

  const badge = document.createElement('div');
  badge.style.cssText =
    'position:fixed;right:12px;bottom:12px;z-index:2147483647;font:12px/1.5 -apple-system,"Segoe UI","PingFang TC",sans-serif;' +
    'background:rgba(0,0,0,.8);color:#fff;padding:6px 10px;border-radius:8px;cursor:pointer;user-select:none;box-shadow:0 4px 16px rgba(0,0,0,.3)';
  badge.title = '点一下手动注入音频网址（或按 Alt+A）';
  badge.addEventListener('click', () => manualInject());

  function renderBadge() {
    const state = injectedUrl ? '✅ 已注入' : found.size ? '⏳ 待注入' : '❌ 未找到音频';
    badge.textContent = platform.name + ' · ' + state + (found.size ? '（' + found.size + '）' : '');
    if (document.body && !badge.isConnected) document.body.appendChild(badge);
  }

  /* ---------------- 收集音频 ---------------- */

  function addUrl(u, from) {
    const url = String(u || '').trim();
    if (!AUDIO_RE.test(url)) return;
    if (found.has(url)) return;
    found.set(url, from || 'media');
    log('发现音频（' + (from || 'media') + '）', url);
    renderBadge();
    schedule();
  }

  function scanRoot(root, from) {
    if (!root || !root.querySelectorAll) return;
    root.querySelectorAll('audio').forEach((el) => {
      if (el.currentSrc) addUrl(el.currentSrc, from);
      if (el.src) addUrl(el.src, from);
      el.querySelectorAll('source[src]').forEach((s) => addUrl(s.src, from));
    });
    root.querySelectorAll('[data-src],[data-url],[data-audio],[data-mp3],[data-media-url]').forEach((el) => {
      ['data-src', 'data-url', 'data-audio', 'data-mp3', 'data-media-url'].forEach((k) => {
        const v = el.getAttribute(k);
        if (v && AUDIO_RE.test(v)) addUrl(v, from);
      });
    });
  }

  function scanIframes() {
    document.querySelectorAll('iframe').forEach((f) => {
      try {
        const doc = f.contentDocument; // 跨域会 throw，直接略过
        if (doc) scanRoot(doc, 'iframe');
      } catch {}
    });
  }

  // 接收音频 iframe（audioplay.html）发来的直链
  window.addEventListener('message', function (ev) {
    var d = ev && ev.data;
    if (!d || !d.__ocsAudio || !d.url) return;
    addUrl(d.url, 'chaoxing-iframe');
    console.log('[音频桥接] 收到 iframe 音频', String(d.url).slice(0, 100));
    schedule();
  });

  /* ---------------- 超星 audioplay.html iframe ---------------- */

  (function resolveChaoXingAudioFrame() {
    if (!/audioplay\.html/i.test(location.pathname + location.search)) return;
    function post(u) {
      if (!u) return;
      try { window.top.postMessage({ __ocsAudio: 1, url: u }, '*'); } catch (e) {}
    }
    function scanAudio() {
      document.querySelectorAll('audio').forEach(function (a) {
        if (a.currentSrc) post(a.currentSrc);
        if (a.src) post(a.src);
        a.querySelectorAll('source[src]').forEach(function (s) { post(s.src); });
      });
    }
    scanAudio();
    setInterval(scanAudio, 3000);

    try {
      var oid = new URL(location.href).searchParams.get('objectid');
      if (oid) {
        fetch('/ananas/status/' + encodeURIComponent(oid) + '?flag=normal&_dc=' + Date.now(), { credentials: 'include' })
          .then(function (r) { return r.json(); })
          .then(function (j) {
            var m = JSON.stringify(j).match('https?://[^"\\s]+?\\.(?:mp3|m4a|wav|ogg)');
            if (m) post(m[0]);
          })
          .catch(function () {});
      }
    } catch (e) {}
  })();

  /* ---------------- 拦截网路请求 ---------------- */

  const origOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    try {
      if (url && /\.(mp3|m4a|wav|ogg|flac|aac|opus)(\?|$)/i.test(String(url))) addUrl(String(url), 'xhr');
    } catch {}
    return origOpen.apply(this, arguments);
  };

  const origFetch = window.fetch;
  if (origFetch) {
    window.fetch = function (input) {
      try {
        const u = typeof input === 'string' ? input : input && input.url;
        if (u && /\.(mp3|m4a|wav|ogg|flac|aac|opus)(\?|$)/i.test(u)) addUrl(u, 'fetch');
      } catch {}
      return origFetch.apply(this, arguments);
    };
  }

  /* ---------------- 找题目容器 ---------------- */

  function isVisible(el) {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden';
  }

  /** 选项区域里的节点不要当题目容器（超星的 .stem 其实在选项里） */
  function inOptionArea(el) {
    return Boolean(
      el.closest('.stem_answer, .radio-view, .optionUl, .answerList, .option-item, .choices, .subject_node .nodeLab, .questionOptions')
    );
  }

  function findTitleElement() {
    const selectors = platform.selectors.concat(CONFIG.extraSelectors);
    for (const sel of selectors) {
      const nodes = [...document.querySelectorAll(sel)].filter(isVisible).filter((el) => !inOptionArea(el));
      if (nodes.length) {
        return nodes.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)[0];
      }
    }
    // 文字特征兜底：找含底线／括号且长度合理的区块
    const cand = [...document.querySelectorAll('div, p, section')].filter((el) => {
      if (!isVisible(el)) return false;
      if (inOptionArea(el)) return false;
      const t = el.textContent || '';
      return /_{3,}|（\s*）|\(\s*\)/.test(t) && t.length < 900;
    });
    const hit = cand.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)[0];
    if (hit) return hit;

    // 超星考试页兜底：题目容器 class 不一定认识，就用音频 iframe 的父容器
    const audioFrame = document.querySelector('iframe[src*="audioplay"]');
    if (audioFrame) {
      let el = audioFrame.parentElement;
      for (let i = 0; i < 4 && el && !((el.textContent || '').trim().length > 3); i++) el = el.parentElement;
      if (el) return el;
    }

    // 最后兜底：页面主体（至少让文字进到 OCS 会读取的 DOM 里）
    return document.querySelector('.questionLi, .question, .stem, #app, main, body') || document.body;
  }

  /* ---------------- 只有图片、没有文字 ---------------- */

  function questionImages(title) {
    const scope =
      title.closest('.TiMu, .questionLi, .mark_item, .question, .problem, .subject_describe, section, div') ||
      document.body;
    return [...scope.querySelectorAll('img[src]')]
      .filter((img) => /^https?:/i.test(img.src))
      .filter((img) => {
        const r = img.getBoundingClientRect();
        return r.width >= 40 && r.height >= 24;
      });
  }

  /** OCS 在 title 为空时会直接抛「题目为空」，这里补一段隐形文字让流程继续 */
  function ensureTitleText() {
    let title = findTitleElement();
    title = textTarget(title);
    if (!title) return false;

    const text = (title.textContent || '').replace(/\s+/g, '');
    if (text.length > 1) return false;

    const imgs = questionImages(title);
    if (!imgs.length) return false;

    document.querySelectorAll('[' + MARK_IMG + ']').forEach((n) => n.remove());
    const span = document.createElement('span');
    span.setAttribute(MARK_IMG, '1');
    span.textContent = ' ' + IMAGE_TITLE_FALLBACK + ' ';
    span.style.cssText = 'font-size:0;line-height:0;color:transparent;opacity:0;';
    title.appendChild(span);
    log('题目只有图片，已补上占位文字');
    return true;
  }

  /* ---------------- 智慧树新版考试介面 ---------------- */

  /**
   * 智慧树新版考试介面（.questionContent / .ET-content）
   * 做法：不新增节点，只把「看得见的」题目卡就地标成 .subject_describe，
   *      并在同一节点内补一段图片网址文字，避免 OCS 数到隐藏题目或多出题目。
   */
  function synthZhihuishuTitle() {
    if (!/(^|\.)zhihuishu\.com$/i.test(location.hostname)) return false;
    const cards = [...document.querySelectorAll('.questionContent')];
    if (!cards.length) return false;

    cards.forEach((qc) => {
      if (!isVisible(qc)) return;

      const stem = qc.querySelector('.centent-pre');
      const name = qc.querySelector('.questionName');
      const stemText = (stem?.textContent || '').replace(/\s+/g, '');
      const nameText = (name?.textContent || '').replace(/\s+/g, '');

      // 已有文字（文字＋图片题）→ 不用处理
      if (stemText.length > 1 || nameText.length > 1) return;

      const imgs = [...qc.querySelectorAll('.centent-pre img[src], .questionName img[src]')].map((i) => i.src);
      if (!imgs.length) return;

      const opts = [...qc.querySelectorAll('.radio-view > li')].slice(0, 8).map((li) => {
        const letter = (li.querySelector('.letterSort')?.textContent || '').trim().replace('.', '');
        const src = li.querySelector('.stem img[src], .preStyle img[src]')?.src || '';
        const txt = (li.querySelector('.stem')?.textContent || '').trim();
        return src ? '选项 ' + letter + ' 图片 ' + src : txt ? '选项 ' + letter + ' ' + txt : '';
      });

      const parts = ['【图片题】请看图作答'];
      imgs.slice(0, 3).forEach((u, i) => parts.push('题干图片' + (i + 1) + ' ' + u));
      opts.filter(Boolean).forEach((p) => parts.push(p));

      // 直接插入文字节点（textContent / innerText 都一定能读到，不需要额外容器）
      const text = ' ' + parts.join(' ') + ' ';
      // 最深层的文字容器也要塞：pre.preStyle 与其中的 p（OCS 可能读这里）
      const pre = stem && stem.querySelector('pre');
      const p = pre && pre.querySelector('p');
      [p, pre, stem, name, qc.querySelector('.questionTitle')].forEach((host) => {
        if (!host || host.getAttribute('data-ocs-synth-text')) return;
        host.setAttribute('data-ocs-synth-text', '1');
        host.appendChild(document.createTextNode(text));
      });
    });
    return true;
  }

  function synthZhihuishuTitleOld() {
    if (!/(^|\.)zhihuishu\.com$/i.test(location.hostname)) return false;
    const qc = document.querySelector('.questionContent');
    if (!qc || qc.querySelector('[data-ocs-synth]')) return Boolean(qc && qc.querySelector('[data-ocs-synth]'));

    const stemImgs = [...qc.querySelectorAll('.centent-pre img[src], .questionName img[src]')].map((i) => i.src);
    const optItems = [...qc.querySelectorAll('.radio-view > li')].slice(0, 8).map((li) => {
      const letter = (li.querySelector('.letterSort')?.textContent || '').trim().replace('.', '');
      const img = li.querySelector('.stem img[src], .preStyle img[src]');
      const text = (li.querySelector('.stem')?.textContent || '').trim();
      return { letter, src: img ? img.src : '', text };
    });
    if (!stemImgs.length && !optItems.some((o) => o.src || o.text)) return false;

    const parts = ['【图片题】请看图作答'];
    stemImgs.slice(0, 3).forEach((u, i) => parts.push('题干图片' + (i + 1) + ' ' + u));
    optItems.forEach((o) => {
      if (o.src) parts.push('选项 ' + (o.letter || '?') + ' 图片 ' + o.src);
      else if (o.text) parts.push('选项 ' + (o.letter || '?') + ' ' + o.text);
    });

    // body 全域副本：对应 document.querySelector('.subject_describe') 这种写法
    if (!document.querySelector('body > .subject_describe[data-ocs-synth]')) {
      const gw = document.createElement('div');
      gw.className = 'subject_describe';
      gw.setAttribute('data-ocs-synth', '1');
      gw.style.cssText = 'position:absolute;left:-9999px;top:0;width:1px;height:1px;overflow:hidden;font-size:0;';
      const gd = document.createElement('div');
      gd.textContent = parts.join(' ');
      gw.appendChild(gd);
      document.body.appendChild(gw);
    }

    const wrap = document.createElement('div');
    wrap.className = 'subject_describe';
    wrap.setAttribute('data-ocs-synth', '1');
    wrap.style.cssText = 'position:absolute;left:-9999px;top:0;width:1px;height:1px;overflow:hidden;font-size:0;';
    const inner = document.createElement('div');
    inner.textContent = parts.join(' ');
    wrap.appendChild(inner);
    qc.insertBefore(wrap, qc.firstChild);

    // 再把同一段文字补进 .questionTitle（有些版本 OCS 读的是这里）
    const qt = qc.querySelector('.questionTitle');
    if (qt && !qt.querySelector('[data-ocs-synth-title]')) {
      const tip = document.createElement('span');
      tip.setAttribute('data-ocs-synth-title', '1');
      tip.textContent = ' ' + parts.join(' ');
      tip.style.cssText = 'position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden;font-size:0;';
      qt.appendChild(tip);
    }
    log('智慧树新版介面：已合成 hidden .subject_describe');
    return true;
  }

  /* ---------------- 注入 ---------------- */

  /** 有些平台 OCS 只读「子 div」的文字（例如智慧树 .subject_describe > div），
   *  这时要把内容塞进那个子 div，而不是父容器。 */
  function textTarget(el) {
    if (!el) return null;
    const firstDiv = el.querySelector(':scope > div');
    // 容器本身没有文字、但有子 div → 用子 div
    const ownText = (el.textContent || '').replace(/\s+/g, '');
    if (firstDiv && ownText === (firstDiv.textContent || '').replace(/\s+/g, '')) return firstDiv;
    return el;
  }

  function inject(url) {
    let title = null;
    // 超星考试页：OCS 读的是 .Zy_TItle .clearfix，优先写这里
    if (platform.id === 'chaoxing') {
      const nodes = [...document.querySelectorAll('.Zy_TItle .clearfix, .Zy_TItle, .TiMu .Zy_TItle')].filter(isVisible);
      if (nodes.length) title = nodes.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)[0];
    }
    if (!title) title = findTitleElement();
    title = textTarget(title);
    if (!title) {
      log('找不到题目容器');
      renderBadge();
      return false;
    }
    document.querySelectorAll('[' + MARK + ']').forEach((n) => n.remove());

    const span = document.createElement('span');
    span.setAttribute(MARK, '1');
    span.textContent = ' ' + CONFIG.label + ' ' + url + ' ';
    if (CONFIG.hidden) span.style.cssText = 'font-size:0;line-height:0;color:transparent;opacity:0;';
    title.appendChild(span);

    injectedUrl = url;
    injectedOn = title;
    log('已注入', url);
    renderBadge();
    return true;
  }

  function tryInject() {
    ensureTitleText();
    // 换题（题目容器被换掉）→ 重新注入
    if (injectedUrl && injectedOn && (!injectedOn.isConnected || !document.querySelector('[' + MARK + ']'))) {
      injectedUrl = '';
      injectedOn = null;
    }
    if (injectedUrl && document.querySelector('[' + MARK + ']')) return true;

    scanRoot(document, 'dom');
    scanIframes();
    renderBadge();
    if (!found.size) return false;
    return inject([...found.keys()][0]);
  }

  /** Alt+D：列出画面上可能是题目的区块，方便回报选择器 */
  function diagnose() {
    const rows = [];
    const all = [...document.querySelectorAll('div, section, article, p, li')].filter(isVisible);
    for (const el of all) {
      const txt = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (txt.length < 2 || txt.length > 1200) continue;
      const hasBlank = /_{3,}|（\s*）|\(\s*\)/.test(txt);
      const hasImg = el.querySelector('img[src]');
      if (!hasBlank && !hasImg) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 120 || r.height < 20) continue;
      rows.push({
        cls: el.className && typeof el.className === 'string' ? el.className.slice(0, 60) : '',
        txt: txt.slice(0, 40),
        blank: hasBlank,
        img: Boolean(hasImg),
        area: Math.round(r.width * r.height)
      });
      if (rows.length >= 12) break;
    }
    const html = rows
      .map((r, i) => i + 1 + '. .' + (r.cls || '(无 class)') + (r.blank ? ' [有底线]' : '') + (r.img ? ' [有图]' : '') + '\n   ' + r.txt)
      .join('\n\n');
    alert('候选题目区块（Alt+D）：\n\n' + (html || '找不到候选区块'));
    console.log('[音频桥接] 候选区块', rows);
  }

  /** Alt+S：倾印目前题目区块的子层结构（tag.class + 文字开头） */
  function dumpStructure() {
    const root =
      document.querySelector('.ETC-left') ||
      document.querySelector('.content-center') ||
      document.querySelector('.ET-content') ||
      findTitleElement();
    if (!root) { alert('找不到题目区块'); return; }
    const lines = [];
    const walk = (el, depth) => {
      if (depth > 3 || lines.length > 40) return;
      [...el.children].forEach((child) => {
        if (!isVisible(child)) return;
        const txt = (child.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 50);
        const cls = typeof child.className === 'string' ? child.className : '';
        lines.push('  '.repeat(depth) + '<' + child.tagName.toLowerCase() + (cls ? '.' + cls.split(' ').slice(0, 2).join('.') : '') + '> ' + txt);
        walk(child, depth + 1);
      });
    };
    walk(root, 0);
    alert('题目区块结构（Alt+S）：\n\n' + lines.join('\n'));
    console.log('[音频桥接] 结构', lines);
  }

  function manualInject() {
    scanRoot(document, 'manual');
    scanIframes();
    const url = [...found.keys()][0] || window.__ocsAudioSrc;
    if (!url) {
      alert(
        '找不到音频网址。\n\n可以试：\n1. 先按一下播放\n2. F12 → Network → 筛选 media，看有没有 .mp3 请求\n3. 若在跨域 iframe，脚本读不到（浏览器限制）'
      );
      return;
    }
    inject(url);
  }

  /* ---------------- 排程与监听 ---------------- */

  let timer = null;
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (!tryInject()) setTimeout(schedule, 1500);
    }, 600);
  }

  new MutationObserver(() => schedule()).observe(document.documentElement, { childList: true, subtree: true });

  // 拦 Audio 建构与 play（播放器可能不把 src 写进 DOM）
  const OA = window.Audio;
  window.Audio = function (src) {
    const a = new OA(src);
    if (src) {
      window.__ocsAudioSrc = src;
      addUrl(String(src), 'Audio');
    }
    return a;
  };
  window.Audio.prototype = OA.prototype;

  const origPlay = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () {
    if (this.tagName === 'AUDIO') {
      if (this.currentSrc) addUrl(this.currentSrc, 'play');
      if (this.src) addUrl(this.src, 'play');
      schedule();
    }
    return origPlay.apply(this, arguments);
  };

  document.addEventListener(
    'keydown',
    (e) => {
      if (e.altKey && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        manualInject();
      }
      if (e.altKey && e.key.toLowerCase() === 's') { e.preventDefault(); dumpStructure(); }
      if (e.altKey && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        diagnose();
      }
    },
    true
  );

  window.addEventListener('load', () => {
    scanRoot(document, 'dom');
    scanIframes();
    renderBadge();
    schedule();
    log('v' + VERSION + ' 已启动 · 平台：' + platform.name);
  });

  // SPA 换页／换题时保持运作
  setInterval(() => {
    document.querySelectorAll('[data-ocs-synth]').forEach((n) => n.remove());
    ensureTitleText();
    synthZhihuishuTitle();
    if (!document.querySelector('[' + MARK + ']')) {
      scanRoot(document, 'tick');
      scanIframes();
      tryInject();
    }
    renderBadge();
  }, 4000);
})();
