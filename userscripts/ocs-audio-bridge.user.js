// ==UserScript==
// @name         OCS 音頻橋接（多平台）
// @namespace    https://thomaswan.uk/
// @version      3.5.0
// @description  為 OCS 網課助手而寫：把音頻網址補進題目文字（聽力題），並在「只有圖片、沒有文字」的題目補上佔位文字，避免 OCS 報「題目為空」。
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
 * OCS 的題庫接口沒有 audio 欄位（只有 title / options / type / images），
 * 所以聽力題的音頻永遠傳不到題庫。這支腳本負責把音頻網址「補」進題目文字。
 *
 * 多平台策略：
 *   1. 先認平台（hostname），用該平台的題目容器選擇器
 *   2. 認不出就用通用選擇器 + 文字特徵（含 ___ 或 （ ）的區塊）
 *   3. 音頻來源：<audio> / <source> / data-* 屬性 / XHR 與 fetch 攔截 / 同源 iframe
 *   4. 右下角徽章顯示狀態，點一下或 Alt+A 可手動注入
 */

(function () {
  'use strict';

  const VERSION = '3.5.0';

  /* ---------------- 平台定義 ---------------- */

  const PLATFORMS = [
    {
      id: 'chaoxing',
      name: '超星／學習通',
      test: /(^|\.)(chaoxing\.com|xuexitong\.com)$/i,
      selectors: ['.Zy_TItle .clearfix', '.Zy_TItle', '.TiMu .clearfix', '.TiMu', '.questionLi .mark_name', '.questionLi', '.mark_item']
    },
    {
      id: 'icve',
      name: '智慧職教',
      test: /(^|\.)icve\.com\.cn$/i,
      selectors: ['.e-q-body', '.question-content', '.questionLi', '.mark_item', '.q_content']
    },
    {
      id: 'zhihuishu',
      name: '智慧樹',
      test: /(^|\.)zhihuishu\.com$/i,
      // 與 OCS zhs.ts 的 titleTransform 完全一致：
      //   '.subject_describe > div, .smallStem_describe > div:nth-child(2)'
      selectors: [
        '.subject_describe > div',
        '.smallStem_describe > div:nth-child(2)',
        '.subject_describe',
        '.smallStem_describe',
        '.topic_title',
        // 智慧樹新版考試／複習介面（reviewTestOrExam / ET-content）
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
      name: '中國大學 MOOC',
      test: /(^|\.)icourse163\.org$/i,
      selectors: ['.j-question', '.u-question', '.m-question', '.question']
    },
    {
      id: 'xuetangx',
      name: '學堂在線',
      test: /(^|\.)xuetangx\.com$/i,
      selectors: ['.problem', '.question', '.problem-statement']
    },
    {
      id: 'yuketang',
      name: '雨課堂',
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
    label: '音頻',
    hidden: true,
    debug: true,
    // 額外的通用選擇器（會排在平台選擇器之後）
    extraSelectors: ['.subject_describe', '.topic_title', '.question-title', '.stem', '.problem-statement']
  };

  const MARK = 'data-ocs-audio';

  /* ---------- 智慧樹純圖片題：強制往 <p> 塞字 ---------- */
  function forceStemText() {
    if (!/(^|\.)zhihuishu\.com$/i.test(location.hostname)) return;
    document.querySelectorAll('.centent-pre pre.preStyle p').forEach((p) => {
      if (p.getAttribute('data-ocs-forced')) return;
      if ((p.textContent || '').replace(/\s+/g, '').length > 1) return;
      const img = p.querySelector('img[src]');
      if (!img) return;

      const qc = p.closest('.questionContent');
      const opts = qc ? [...qc.querySelectorAll('.radio-view > li')].slice(0, 8).map((li) => {
        const letter = (li.querySelector('.letterSort')?.textContent || '').trim().replace('.', '');
        const src = li.querySelector('.stem img[src], .preStyle img[src]')?.src || '';
        const txt = (li.querySelector('.stem')?.textContent || '').trim();
        return src ? '選項 ' + letter + ' 圖片 ' + src : txt ? '選項 ' + letter + ' ' + txt : '';
      }) : [];

      // 最小改动：只塞「请看」两个字，OCS 就会正常读取并作答
      p.appendChild(document.createTextNode('请看'));
      const tail = [' 题干图片 ' + img.src].concat(opts.filter(Boolean)).join(' ');
      p.appendChild(document.createTextNode(tail));
      p.setAttribute('data-ocs-forced', '1');
      console.log('[音頻橋接] 已強制寫入題乾文字', img.src.slice(0, 80));
    });
  }

  setInterval(forceStemText, 1000);
  window.addEventListener('DOMContentLoaded', forceStemText);

  const MARK_IMG = 'data-ocs-image-title';
  const IMAGE_TITLE_FALLBACK = '【圖片題】請看圖作答';
  const AUDIO_RE = /^https?:\/\/[^\s"'<>]+?\.(?:mp3|m4a|wav|ogg|flac|aac|opus)(?:\?[^\s"'<>]*)?$/i;

  const log = (...a) => CONFIG.debug && console.log('%c[音頻橋接]', 'color:#0071e3', ...a);

  const found = new Map(); // url -> 來源說明
  let injectedUrl = '';
  let injectedOn = null;

  /* ---------------- 狀態徽章 ---------------- */

  const badge = document.createElement('div');
  badge.style.cssText =
    'position:fixed;right:12px;bottom:12px;z-index:2147483647;font:12px/1.5 -apple-system,"Segoe UI","PingFang TC",sans-serif;' +
    'background:rgba(0,0,0,.8);color:#fff;padding:6px 10px;border-radius:8px;cursor:pointer;user-select:none;box-shadow:0 4px 16px rgba(0,0,0,.3)';
  badge.title = '點一下手動注入音頻網址（或按 Alt+A）';
  badge.addEventListener('click', () => manualInject());

  function renderBadge() {
    const state = injectedUrl ? '✅ 已注入' : found.size ? '⏳ 待注入' : '❌ 未找到音頻';
    badge.textContent = platform.name + ' · ' + state + (found.size ? '（' + found.size + '）' : '');
    if (document.body && !badge.isConnected) document.body.appendChild(badge);
  }

  /* ---------------- 收集音頻 ---------------- */

  function addUrl(u, from) {
    const url = String(u || '').trim();
    if (!AUDIO_RE.test(url)) return;
    if (found.has(url)) return;
    found.set(url, from || 'media');
    log('發現音頻（' + (from || 'media') + '）', url);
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
        const doc = f.contentDocument; // 跨域會 throw，直接略過
        if (doc) scanRoot(doc, 'iframe');
      } catch {}
    });
  }

  /* ---------------- 攔截網路請求 ---------------- */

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

  /* ---------------- 找題目容器 ---------------- */

  function isVisible(el) {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden';
  }

  function findTitleElement() {
    const selectors = platform.selectors.concat(CONFIG.extraSelectors);
    for (const sel of selectors) {
      const nodes = [...document.querySelectorAll(sel)].filter(isVisible);
      if (nodes.length) {
        return nodes.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)[0];
      }
    }
    // 文字特徵兜底：找含底線／括號且長度合理的區塊
    const cand = [...document.querySelectorAll('div, p, section')].filter((el) => {
      if (!isVisible(el)) return false;
      const t = el.textContent || '';
      return /_{3,}|（\s*）|\(\s*\)/.test(t) && t.length < 900;
    });
    return cand.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)[0] || null;
  }

  /* ---------------- 只有圖片、沒有文字 ---------------- */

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

  /** OCS 在 title 為空時會直接拋「題目為空」，這裡補一段隱形文字讓流程繼續 */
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
    log('題目只有圖片，已補上佔位文字');
    return true;
  }

  /* ---------------- 智慧樹新版考試介面 ---------------- */

  /**
   * 智慧樹新版考試介面（.questionContent / .ET-content）
   * 做法：不新增節點，只把「看得見的」題目卡就地標成 .subject_describe，
   *      並在同一節點內補一段圖片網址文字，避免 OCS 數到隱藏題目或多出題目。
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

      // 已有文字（文字＋圖片題）→ 不用處理
      if (stemText.length > 1 || nameText.length > 1) return;

      const imgs = [...qc.querySelectorAll('.centent-pre img[src], .questionName img[src]')].map((i) => i.src);
      if (!imgs.length) return;

      const opts = [...qc.querySelectorAll('.radio-view > li')].slice(0, 8).map((li) => {
        const letter = (li.querySelector('.letterSort')?.textContent || '').trim().replace('.', '');
        const src = li.querySelector('.stem img[src], .preStyle img[src]')?.src || '';
        const txt = (li.querySelector('.stem')?.textContent || '').trim();
        return src ? '選項 ' + letter + ' 圖片 ' + src : txt ? '選項 ' + letter + ' ' + txt : '';
      });

      const parts = ['【圖片題】請看圖作答'];
      imgs.slice(0, 3).forEach((u, i) => parts.push('題幹圖片' + (i + 1) + ' ' + u));
      opts.filter(Boolean).forEach((p) => parts.push(p));

      // 直接插入文字節點（textContent / innerText 都一定能读到，不需要额外容器）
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

    const parts = ['【圖片題】請看圖作答'];
    stemImgs.slice(0, 3).forEach((u, i) => parts.push('題幹圖片' + (i + 1) + ' ' + u));
    optItems.forEach((o) => {
      if (o.src) parts.push('選項 ' + (o.letter || '?') + ' 圖片 ' + o.src);
      else if (o.text) parts.push('選項 ' + (o.letter || '?') + ' ' + o.text);
    });

    // body 全域副本：對應 document.querySelector('.subject_describe') 這種寫法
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

    // 再把同一段文字補進 .questionTitle（有些版本 OCS 讀的是這裡）
    const qt = qc.querySelector('.questionTitle');
    if (qt && !qt.querySelector('[data-ocs-synth-title]')) {
      const tip = document.createElement('span');
      tip.setAttribute('data-ocs-synth-title', '1');
      tip.textContent = ' ' + parts.join(' ');
      tip.style.cssText = 'position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden;font-size:0;';
      qt.appendChild(tip);
    }
    log('智慧樹新版介面：已合成 hidden .subject_describe');
    return true;
  }

  /* ---------------- 注入 ---------------- */

  /** 有些平台 OCS 只讀「子 div」的文字（例如智慧樹 .subject_describe > div），
   *  這時要把內容塞進那個子 div，而不是父容器。 */
  function textTarget(el) {
    if (!el) return null;
    const firstDiv = el.querySelector(':scope > div');
    // 容器本身沒有文字、但有子 div → 用子 div
    const ownText = (el.textContent || '').replace(/\s+/g, '');
    if (firstDiv && ownText === (firstDiv.textContent || '').replace(/\s+/g, '')) return firstDiv;
    return el;
  }

  function inject(url) {
    let title = findTitleElement();
    title = textTarget(title);
    if (!title) {
      log('找不到題目容器');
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
    // 換題（題目容器被換掉）→ 重新注入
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

  /** Alt+D：列出畫面上可能是題目的區塊，方便回報選擇器 */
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
      .map((r, i) => i + 1 + '. .' + (r.cls || '(無 class)') + (r.blank ? ' [有底線]' : '') + (r.img ? ' [有圖]' : '') + '\n   ' + r.txt)
      .join('\n\n');
    alert('候選題目區塊（Alt+D）：\n\n' + (html || '找不到候選區塊'));
    console.log('[音頻橋接] 候選區塊', rows);
  }

  /** Alt+S：傾印目前題目區塊的子層結構（tag.class + 文字開頭） */
  function dumpStructure() {
    const root =
      document.querySelector('.ETC-left') ||
      document.querySelector('.content-center') ||
      document.querySelector('.ET-content') ||
      findTitleElement();
    if (!root) { alert('找不到題目區塊'); return; }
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
    alert('題目區塊結構（Alt+S）：\n\n' + lines.join('\n'));
    console.log('[音頻橋接] 結構', lines);
  }

  function manualInject() {
    scanRoot(document, 'manual');
    scanIframes();
    const url = [...found.keys()][0] || window.__ocsAudioSrc;
    if (!url) {
      alert(
        '找不到音頻網址。\n\n可以試：\n1. 先按一下播放\n2. F12 → Network → 篩選 media，看有沒有 .mp3 請求\n3. 若在跨域 iframe，腳本讀不到（瀏覽器限制）'
      );
      return;
    }
    inject(url);
  }

  /* ---------------- 排程與監聽 ---------------- */

  let timer = null;
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (!tryInject()) setTimeout(schedule, 1500);
    }, 600);
  }

  new MutationObserver(() => schedule()).observe(document.documentElement, { childList: true, subtree: true });

  // 攔 Audio 建構與 play（播放器可能不把 src 寫進 DOM）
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
    log('v' + VERSION + ' 已啟動 · 平台：' + platform.name);
  });

  // SPA 換頁／換題時保持運作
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
