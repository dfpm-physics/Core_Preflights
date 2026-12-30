// test-site-notice.js — added to every page of the PUBLIC TEST COPY of PREP (dfpm-physics/iPREP-staging) by
// scripts/staging/test_site_notice.py. It is never part of site/ and never served by the live site.
//
// WHY
//   The test copy looks exactly like the live site but uses the staging database. On 2026-12-30 a course director
//   worked there for an hour by mistake: he saw none of his cadets and none of his AI key, saved his own key, and built
//   two preflights that the live course never got. This box makes the difference impossible to miss.
//
// WHAT IT DOES
//   On the first page a tab opens, a box covers the page until the user picks one of two buttons:
//     "Go to the live site"   opens the same page on the live site (same path and query string).
//     "Stay on the test site" closes the box for this browser tab (sessionStorage). A new tab asks again.
//   After that, a small red tag stays in a corner of every page, linking to the live page.
//   No inline style attribute or inline script is used, so every page's Content-Security-Policy ('self') allows it.
(function () {
  'use strict';
  var TEST_BASE = '/iPREP-staging/';
  var LIVE_BASE = 'https://dfpm-physics.github.io/Core_Preflights/';
  var KEY = 'prep.testSiteAcknowledged';

  function liveUrl() {
    var p = location.pathname;
    var rest = p.indexOf(TEST_BASE) === 0 ? p.slice(TEST_BASE.length) : 'site/';
    // The sign-in page carries the page to return to (?next=/iPREP-staging/...). Point that at the live site too, or
    // signing in on the live site would send the user straight back here.
    var fix = function (s) {
      return s.replace(/%2FiPREP-staging%2F/gi, '%2FCore_Preflights%2F').replace(/\/iPREP-staging\//g, '/Core_Preflights/');
    };
    // The submit page carries a tutor report in its hash (#r=...&d=...). A report made on the test site must not be
    // carried to the live site and submitted there, so that page links to the live page without it.
    var hash = /interaction-submit\.html$/.test(rest) ? '' : fix(location.hash);
    return LIVE_BASE + rest + fix(location.search) + hash;
  }

  function el(tag, css, text) {
    var e = document.createElement(tag);
    if (css) e.style.cssText = css;
    if (text) e.textContent = text;
    return e;
  }

  function acknowledged() {
    try { return sessionStorage.getItem(KEY) === '1'; } catch (e) { return false; }
  }

  function tag() {
    if (document.getElementById('test-site-tag')) return;
    var a = el('a', 'position:fixed;left:10px;bottom:10px;z-index:2147483646;background:#b3261e;color:#fff;'
      + 'font:600 12px/1.2 system-ui,sans-serif;padding:6px 10px;border-radius:999px;text-decoration:none;'
      + 'box-shadow:0 2px 8px rgba(0,0,0,.35)', 'TEST SITE: not live. Go to live');
    a.id = 'test-site-tag';
    a.href = liveUrl();
    document.body.appendChild(a);
  }

  function box() {
    var back = el('div', 'position:fixed;inset:0;z-index:2147483647;background:rgba(0,0,0,.72);display:flex;'
      + 'align-items:flex-start;justify-content:center;padding:12vh 16px 16px;overflow:auto');
    back.setAttribute('role', 'dialog');
    back.setAttribute('aria-modal', 'true');
    back.setAttribute('aria-labelledby', 'test-site-title');
    var card = el('div', 'max-width:500px;width:100%;background:#fff;color:#1b1b1b;border-radius:14px;'
      + 'border-top:8px solid #b3261e;padding:22px 24px;font:15px/1.5 system-ui,sans-serif;'
      + 'box-shadow:0 12px 40px rgba(0,0,0,.45)');
    var h = el('h2', 'margin:0 0 10px;font-size:1.3em;color:#b3261e', 'This is the TEST site, not the live site');
    h.id = 'test-site-title';
    card.appendChild(h);
    card.appendChild(el('p', 'margin:0 0 8px', 'Nothing you do here reaches your real course. This site uses a separate '
      + 'test database: your real cadets, grades, assignments and AI key are not here, and anything you make here '
      + 'never appears on the live site.'));
    card.appendChild(el('p', 'margin:0 0 16px', 'For real course work, use the live site.'));
    var row = el('div', 'display:flex;flex-wrap:wrap;gap:10px;justify-content:flex-end');
    var stay = el('button', 'padding:9px 14px;border-radius:8px;border:1px solid #888;background:#f2f2f2;color:#1b1b1b;'
      + 'font:600 14px system-ui,sans-serif;cursor:pointer', 'Stay on the test site');
    stay.type = 'button';
    var go = el('a', 'padding:9px 14px;border-radius:8px;background:#0b57d0;color:#fff;text-decoration:none;'
      + 'font:600 14px system-ui,sans-serif', 'Go to the live site');
    go.href = liveUrl();
    row.appendChild(stay);
    row.appendChild(go);
    card.appendChild(row);
    back.appendChild(card);
    stay.addEventListener('click', function () {
      try { sessionStorage.setItem(KEY, '1'); } catch (e) { /* the box returns next page; still usable */ }
      back.remove();
      tag();
    });
    document.body.appendChild(back);
    go.focus();
  }

  function start() {
    if (acknowledged()) tag(); else box();
  }
  if (document.body) start(); else document.addEventListener('DOMContentLoaded', start);
})();
