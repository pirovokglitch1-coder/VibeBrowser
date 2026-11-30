// Запоминание и автоподстановка паролей.
// Работает внутри страницы в изолированном мире: сайт не видит этот код и не может прочитать сообщения браузеру.
'use strict';
const { ipcRenderer } = require('electron');
const ORIGIN = location.origin, HOST = location.hostname;
const SECURE = location.protocol === 'https:' || HOST === 'localhost' || HOST === '127.0.0.1';
const send = (ch, d) => { try { ipcRenderer.sendToHost(ch, d); } catch (e) {} };
const base = h => h.split('.').slice(-2).join('.');
const USER_RX = /user|login|log-?in|e-?mail|phone|tel|account|acct|ident|nick|логин|почт|телефон|номер|имя/i;
const SKIP_RX = /search|query|captcha|otp|promo|coupon|zip|postal|city|address|newsletter|subscri|поиск|капч|индекс|город|адрес|рассылк|sms|token|pin\b/i;
const SUBMIT_RX = /войти|вход|log\s?in|sign\s?in|login|submit|continue|next|продолж|далее|отправ|зарегистр|sign\s?up|register|создать/i;

const info = el => [el.name, el.id, el.autocomplete, el.placeholder, el.getAttribute('aria-label'), el.getAttribute('data-testid')].filter(Boolean).join(' ').toLowerCase();
function visible(el) {
  if (!el || !el.isConnected || el.disabled || el.readOnly) return false;
  const r = el.getBoundingClientRect(); if (r.width < 8 || r.height < 8) return false;
  const cs = getComputedStyle(el);
  return cs.visibility !== 'hidden' && cs.display !== 'none' && cs.opacity !== '0';
}
const inputs = () => [...document.querySelectorAll('input')].filter(visible);
const pwFields = () => inputs().filter(e => e.type === 'password');

// Как понять, что поле — это логин
function userish(el, strict) {
  if (el.type === 'password' || !['text', 'email', 'tel'].includes(el.type)) return false;
  const i = info(el);
  if (el.autocomplete === 'username' || el.autocomplete === 'email' || el.type === 'email') return true;
  if (SKIP_RX.test(i)) return false;
  return strict ? /user|login|log-?in|signin|логин/.test(i) : (USER_RX.test(i) || el.type === 'tel');
}
// Логин для данного поля пароля: ближайшее подходящее текстовое поле перед ним
function userFor(pw) {
  const scope = pw.form || pw.closest('form') || document;
  const list = scope === document ? inputs() : [...scope.querySelectorAll('input')].filter(visible);
  const before = list.slice(0, list.indexOf(pw)).reverse().filter(e => e.type !== 'password' && ['text', 'email', 'tel'].includes(e.type) && !SKIP_RX.test(info(e)));
  return before.find(e => userish(e, false)) || before[0] || null;
}
// Описание поля, чтобы потом найти его снова на этом сайте
const describe = el => ({ id: el.id || '', name: el.name || '', ac: el.autocomplete || '', type: el.type || '' });
function locate(d, list) {
  if (!d) return null;
  return list.find(e => d.id && e.id === d.id) || list.find(e => d.name && e.name === d.name) ||
    list.find(e => d.ac && d.ac !== 'on' && d.ac !== 'off' && e.autocomplete === d.ac) || null;
}

// ---------- подстановка ----------
let creds = [];
const filled = new WeakSet();
function setVal(el, v) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v);
  el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true }));
}
function formSafe(pw) {   // не подставляем пароль в форму, которая отправляет данные на другой сайт
  const f = pw && pw.form; if (!f || !f.action) return true;
  try { return base(new URL(f.action, location.href).hostname) === base(HOST); } catch (e) { return true; }
}
function tryFill(force) {
  if (!creds.length || !SECURE) return;
  const c = creds[0], pws = pwFields(), all = inputs().filter(e => e.type !== 'password');
  const pw = pws.length ? (locate(c.pf, pws) || pws[0]) : null;
  if (pw && !formSafe(pw)) return;
  let user = locate(c.uf, all) || (pw ? userFor(pw) : all.find(e => userish(e, true)));
  if (user && c.user && (force || (!user.value && !filled.has(user)))) { filled.add(user); setVal(user, c.user); }
  if (pw && c.pass && (force || (!pw.value && !filled.has(pw)))) { filled.add(pw); setVal(pw, c.pass); send('pw-filled', { origin: ORIGIN, id: c.id }); }
}
ipcRenderer.on('pw-fill', (e, d) => { if (d && Array.isArray(d.creds)) { creds = d.creds; tryFill(!!d.force); } });

// Сообщаем браузеру, что на странице есть форма входа (он пришлёт пароль только для этого сайта)
let readyKey = '', scanT;
function scan() {
  const pws = pwFields(), user = pws.length ? null : inputs().find(e => userish(e, true));
  const key = pws.length ? 'p' : user ? 'u' : '';
  if (key && key !== readyKey && SECURE) { readyKey = key; send('pw-ready', { origin: ORIGIN, hasPw: !!pws.length, hasUser: !!user }); }
  if (!key) readyKey = '';
  tryFill(false);
}
const sched = () => { clearTimeout(scanT); scanT = setTimeout(scan, 250); };

// ---------- запоминание ----------
let last = null, sent = '';
document.addEventListener('input', e => {
  const el = e.target; if (!e.isTrusted || !el || el.tagName !== 'INPUT' || el.type !== 'password' || !el.value) return;
  const u = userFor(el);
  last = { pass: el.value, user: u ? u.value : '', uf: u ? describe(u) : null, pf: describe(el), t: Date.now() };
}, true);
function userStep() {   // если пароля ещё нет (вход в два шага), запоминаем только введённый логин
  const u = inputs().find(e => e.value && userish(e, true));
  if (u && !pwFields().length) send('pw-user', { origin: ORIGIN, user: u.value });
}
function capture() {
  if (!SECURE) return;
  const filledPw = pwFields().filter(p => p.value);
  let rec = null;
  if (filledPw.length) {
    const p = filledPw.find(x => x.autocomplete === 'new-password') || filledPw[0], u = userFor(p);
    rec = { pass: p.value, user: u ? u.value : '', uf: u ? describe(u) : null, pf: describe(p) };
  } else if (last && Date.now() - last.t < 120000) rec = last;
  if (!rec) { userStep(); return; }
  const key = rec.user + '\u0000' + rec.pass;
  if (key === sent) return;
  sent = key; setTimeout(() => { if (sent === key) sent = ''; }, 8000); last = null;
  send('pw-capture', { origin: ORIGIN, url: location.href, user: rec.user, pass: rec.pass, uf: rec.uf, pf: rec.pf });
}
document.addEventListener('submit', capture, true);
document.addEventListener('keydown', e => { if (e.key === 'Enter' && e.isTrusted && e.target && e.target.tagName === 'INPUT') capture(); }, true);
document.addEventListener('click', e => {
  if (!e.isTrusted || !e.target.closest) return;
  const b = e.target.closest('button,input[type=submit],[role=button],a'); if (!b) return;
  const txt = (b.innerText || b.value || b.getAttribute('aria-label') || '').slice(0, 40);
  if (b.type === 'submit' || SUBMIT_RX.test(txt)) capture();
}, true);

function init() {
  scan();
  new MutationObserver(sched).observe(document.documentElement, { childList: true, subtree: true });
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
