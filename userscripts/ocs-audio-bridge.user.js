// ==UserScript==
// @name         OCS 音頻橋接（把 audio 網址塞進題目）
// @namespace    https://thomaswan.uk/
// @version      1.1.0
// @description  為 OCS 網課助手而寫：把頁面音頻網址補進題目文字，讓 AI 題庫抓取並轉錄（聽力題用）。
// @author       Thomas Wan
// @match        *://*.chaoxing.com/*
// @match        *://*.edu.cn/*
// @match        *://*.icve.com.cn/*
// @match        *://*.zhihuishu.com/*
// @grant        none
// ==/UserScript==

/**
 * OCS 的題庫接口沒有 audio 欄位（只有 title / options / type / images），
 * 所以聽力題音頻必須由頁面「補」進題目文字。
 *
 * 這個版本會：
 *   1. 掃 <audio>、<source>、data-src 屬性
 *   2. 攔 XHR / fetch，捕捉任何 .mp3/.m4a/.wav/.ogg 請求
 *   3. 掃同源 iframe 內的 audio
 *   4. 右下角顯示狀態徽章（找到幾個、是否已注入）
 *   5. Alt+A 手動注入
 */

(function () {
  'use strict';

  const VERSION = '1.1.0';
  const CONFIG = {
    label: '音頻',
    hidden: true,
    debug: true,
    titleSelectors: [
      '.Zy_TItle .clearfix',
      '.Zy_TItle',
      '.TiMu .clearfix',
      '.TiMu',
      '.questionLi .mark_name',
      '.questionLi',
      '.mark_item .clearfix',
      '.mark_item',
      '.subject_describe',
      '.topic_title',
      '.question-title',
      '.stem'
    ]
  };

  const MARK = 'data-ocs-audio';
  const AUDIO_RE = /^https?:\/\/[^\s"'<>]+?\.(?:mp3|m4a|wav|ogg|flac|aac|opus)(?:\?[^\s"'<>]*)?$/i;

  const log = (...a) => CONFIG.debug && console.log('%c[音頻橋接]', 'color:#0071e3', ...a);

  const found = new Set(); // 收集到的音頻網址
  let injectedUrl = '';

  /* ---------- 徽章 ---------- */
  const badge = document.createElement('div');
  badge.style.cssText =
    'position:fixed;right:12px;bottom:12px;z-index:2147483647;font:12px/1.5 -apple-system,sans-serif;' +
    'background:rgba(0,0,0,.78);color:#fff;padding:6px 10px;border-radius:8px;cursor:pointer;user-select:none;';
  badge.title = '點一下可手動注入音頻網址（或按 Alt+A）';
  badge.onclick = () => manualInject();
  function renderBadge() {
    const state = injectedUrl ? '✅ 已注入' : found.size ? '⏳ 待注入' : '❌ 未找到音頻';
    badge.textContent = '音頻橋接 v' + VERSION + '：' + state + (found.size ? '（' + found.size + '）' : '');
    if (!document.body.contains(badge)) {
      (document.body || document.documentElement).appendChild(badge);
    }
  }

  /* ---------- 收集 ---------- */
  function addUrl(u) {
    if (!u) return;
    if (!AUDIO_RE.test(u)) return;
    if (found.has(u)) return;
    found.add(u);
    log('發現音頻', u);
    renderBadge();
    schedule();
  }

  function scanMedia(root) {
    if (!root || !root.querySelectorAll) return;
    root.querySelectorAll('audio').forEach((el) => {
      if (el.currentSrc) addUrl(el.currentSrc);
      if (el.src) addUrl(el.src);
      el.querySelectorAll('source[src]').forEach((s) => addUrl(s.src));
    });
    root.querySelectorAll('[data-src],[data-url],[data-audio],[data-mp3]').forEach((el) => {
      ['data-src', 'data-url', 'data-audio', 'data-mp3'].forEach((k) => {
        const v = el.getAttribute(k);
        if (v && AUDIO_RE.test(v)) addUrl(v);
      });
    });
  }

  function scanIframes() {
    document.querySelectorAll('iframe').forEach((f) => {
      try {
        const doc = f.contentDocument; // 跨域會 throw
        if (doc) scanMedia(doc);
      } catch {}
    });
  }

  /* ---------- 攔網絡請求 ---------- */
  const origOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    try {
      if (url && /\.(mp3|m4a|wav|ogg|flac|aac|opus)(\?|$)/i.test(String(url))) addUrl(String(url));
    } catch {}
    return origOpen.apply(this, arguments);
  };

  const origFetch = window.fetch;
  if (origFetch) {
    window.fetch = function (input) {
      try {
        const u = typeof input === 'string' ? input : input && input.url;
        if (u && /\.(mp3|m4a|wav|ogg|flac|aac|opus)(\?|$)/i.test(u)) addUrl(u);
      } catch {}
      return origFetch.apply(this, arguments);
    };
  }

  /* ---------- 找題目容器 ---------- */
  function visible(el) {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden';
  }

  function findTitleElement() {
    for (const sel of CONFIG.titleSelectors) {
      const nodes = [...document.querySelectorAll(sel)].filter(visible);
      if (nodes.length) return nodes.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)[0];
    }
    const cand = [...document.querySelectorAll('div, p, section')].filter(
      (el) => visible(el) && /_{3,}|（\s*）|\(\s*\)/.test(el.textContent || '') && (el.textContent || '').length < 900
    );
    return cand[0] || null;
  }

  /* ---------- 注入 ---------- */
  function inject(url) {
    const title = findTitleElement();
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
    log('已注入', url);
    renderBadge();
    return true;
  }

  function manualInject() {
    scanMedia(document);
    scanIframes();
    const url = [...found][0] || window.__ocsAudioSrc;
    if (!url) {
      alert('找不到音頻網址。\n請先按一下播放，或在 Console 執行：document.querySelectorAll("audio").length');
      return;
    }
    inject(url);
  }

  function tryInject() {
    if (injectedUrl && document.querySelector('[' + MARK + ']')) return true;
    scanMedia(document);
    scanIframes();
    renderBadge();
    if (!found.size) return false;
    return inject([...found][0]);
  }

  /* ---------- 排程 ---------- */
  let timer = null;
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (!tryInject()) setTimeout(schedule, 1500);
    }, 600);
  }

  new MutationObserver(() => schedule()).observe(document.documentElement, { childList: true, subtree: true });

  // 攔 Audio / play（有些播放器不把 src 寫進 DOM）
  const OA = window.Audio;
  window.Audio = function (src) {
    const a = new OA(src);
    if (src) {
      window.__ocsAudioSrc = src;
      addUrl(String(src));
    }
    return a;
  };
  window.Audio.prototype = OA.prototype;

  const op = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () {
    if (this.tagName === 'AUDIO') {
      if (this.currentSrc) addUrl(this.currentSrc);
      if (this.src) addUrl(this.src);
      schedule();
    }
    return op.apply(this, arguments);
  };

  document.addEventListener(
    'keydown',
    (e) => {
      if (e.altKey && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        manualInject();
      }
    },
    true
  );

  window.addEventListener('load', () => {
    scanMedia(document);
    scanIframes();
    renderBadge();
    schedule();
    log('v' + VERSION + ' 已啟動；Alt+A 可手動注入');
  });

  setInterval(() => {
    if (!document.querySelector('[' + MARK + ']')) {
      scanMedia(document);
      scanIframes();
      tryInject();
    }
    renderBadge();
  }, 4000);
})();
