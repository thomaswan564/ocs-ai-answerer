// ==UserScript==
// @name         OCS 音頻橋接（把 audio 網址塞進題目）
// @namespace    https://thomaswan.uk/
// @version      1.0.0
// @description  為 OCS 網課助手而寫的小工具：把頁面 <audio> 的音頻網址補進題目文字，讓 AI 題庫可以抓取並轉錄（聽力題用）。
// @author       Thomas Wan
// @match        *://*.chaoxing.com/*
// @match        *://*.edu.cn/*
// @match        *://*.icve.com.cn/*
// @grant        none
// ==/UserScript==

/**
 * 為甚麼需要這個腳本
 * ------------------------------------------------------------------
 * OCS 的 AnswererWrapper 只會傳 title / options / type / images，
 * **不會傳 audio**（見 packages/core/.../answer.wrapper.handler.ts 的 env）。
 * 所以聽力題的音頻，題庫永遠拿不到。
 *
 * 這個腳本的做法：
 *   1. 找出頁面上的 <audio>（或其 <source>）的網址
 *   2. 把「音頻 https://...mp3」補進題目文字（預設隱形，不影響畫面）
 *   3. OCS 抓題目時就會連同音頻網址一起送出 → 題庫自動抓取 + Whisper 轉錄
 *
 * 如果自動注入沒生效，把滑鼠移到題目上按 Alt+A 手動注入。
 */

(function () {
  'use strict';

  const CONFIG = {
    // 額外標記，讓題庫認得（保持 "音頻 <url>" 格式即可）
    label: '音頻',
    // 注入後是否隱形（true = 不影響閱讀）
    hidden: true,
    // 沒有 audio 元素時，是否嘗試從常見播放器 iframe 猜（通常失敗，預設關）
    tryIframe: false,
    // 題目容器選擇器（依序嘗試，第一個符合的優先）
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
      '.topic_title'
    ],
    debug: true
  };

  const MARK = 'data-ocs-audio';

  const log = (...args) => CONFIG.debug && console.log('%c[OCS 音頻橋接]', 'color:#0071e3', ...args);

  /* ---------------- 1. 收集音頻網址 ---------------- */

  function collectAudioUrls() {
    const urls = new Set();

    document.querySelectorAll('audio').forEach((el) => {
      if (el.currentSrc) urls.add(el.currentSrc);
      if (el.src) urls.add(el.src);
      el.querySelectorAll('source[src]').forEach((s) => urls.add(s.src));
    });

    // 有些平台把音頻放在隱藏 player 的屬性裡
    document.querySelectorAll('[data-src*=".mp3"], [data-url*=".mp3"], [data-audio]').forEach((el) => {
      const v = el.getAttribute('data-src') || el.getAttribute('data-url') || el.getAttribute('data-audio');
      if (v && /\.(mp3|wav|m4a|ogg|flac|aac)/i.test(v)) urls.add(v);
    });

    return [...urls].filter((u) => /^https?:/i.test(u) && /\.(mp3|wav|m4a|ogg|flac|aac|opus)(\?|$)/i.test(u));
  }

  /* ---------------- 2. 找題目容器 ---------------- */

  function findTitleElement() {
    for (const sel of CONFIG.titleSelectors) {
      const nodes = [...document.querySelectorAll(sel)].filter(isVisible);
      if (nodes.length) {
        // 取最靠近畫面中央／最靠上的一個
        return nodes.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)[0];
      }
    }

    // 兜底：找包含空格底線的區塊
    const candidates = [...document.querySelectorAll('div, p, section')].filter((el) => {
      if (!isVisible(el)) return false;
      const t = el.textContent || '';
      return /_{3,}|（\s*）|\(\s*\)/.test(t) && t.length < 800;
    });
    return candidates[0] || null;
  }

  function isVisible(el) {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden';
  }

  /* ---------------- 3. 注入 ---------------- */

  function inject(url) {
    const title = findTitleElement();
    if (!title) {
      log('找不到題目容器，請把滑鼠移到題目上按 Alt+A');
      return false;
    }

    document.querySelectorAll('[' + MARK + ']').forEach((n) => n.remove());

    const span = document.createElement('span');
    span.setAttribute(MARK, '1');
    span.textContent = ' ' + CONFIG.label + ' ' + url + ' ';
    if (CONFIG.hidden) {
      span.style.cssText = 'font-size:0;line-height:0;color:transparent;opacity:0;';
    }
    title.appendChild(span);

    log('已把音頻網址補進題目：', url);
    return true;
  }

  function tryInject() {
    const urls = collectAudioUrls();
    if (!urls.length) return false;
    // 已經注入過同一條就跳過
    const existing = document.querySelector('[' + MARK + ']');
    if (existing && existing.textContent.includes(urls[0])) return true;
    return inject(urls[0]);
  }

  /* ---------------- 4. 監聽（音頻可能是後加載的） ---------------- */

  let timer = null;
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (!tryInject()) {
        // 還沒看到 audio，稍後再試
        setTimeout(schedule, 1500);
      }
    }, 800);
  }

  const observer = new MutationObserver(() => schedule());
  observer.observe(document.documentElement, { childList: true, subtree: true });

  // 攔截 Audio 建構與 play，記住網址（有些播放器用 JS 設 src，DOM 上讀不到）
  const OriginalAudio = window.Audio;
  window.Audio = function (src) {
    const a = new OriginalAudio(src);
    if (src) window.__ocsAudioSrc = src;
    return a;
  };
  window.Audio.prototype = OriginalAudio.prototype;

  const originalPlay = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () {
    if (this.tagName === 'AUDIO') {
      if (this.currentSrc) window.__ocsAudioSrc = this.currentSrc;
      if (this.src) window.__ocsAudioSrc = this.src;
      schedule();
    }
    return originalPlay.apply(this, arguments);
  };

  // 手動注入：Alt+A
  document.addEventListener(
    'keydown',
    (e) => {
      if (!e.altKey || e.key.toLowerCase() !== 'a') return;
      const urls = collectAudioUrls();
      const url = urls[0] || window.__ocsAudioSrc;
      if (!url) {
        alert('找不到音頻網址：請先按播放');
        return;
      }
      inject(url);
      e.preventDefault();
    },
    true
  );

  /* ---------------- 5. 啟動 ---------------- */

  window.addEventListener('load', () => {
    schedule();
    log('已啟動，會自動把 <audio> 網址補進題目（Alt+A 可手動）');
  });

  // 頁面切題（SPA）時重試
  setInterval(() => {
    if (!document.querySelector('[' + MARK + ']')) tryInject();
  }, 4000);
})();
