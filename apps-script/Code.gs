/**
 * OwnWard Advisor Training: Google Sheets backend (Google Apps Script).
 *
 * Tabs it creates in the spreadsheet:
 *   Users         email, name, role (admin|advisor), salt, hash, active, mustChange, failed, lockUntil, created
 *   Sessions      token, email, expires
 *   Progress      email, data (JSON of the user's sheets), updated
 *   SpecialCases  id, title, mod, details, createdAt, updatedAt
 *   Glossary      id, term, meaning, email, name, createdAt, updatedAt   (anyone signed in can add)
 *   Settings      key, value   (drive = Drive link, tools = JSON list for the top strip, syllabus = the syllabus once an admin has edited it)
 *   SyllabusLog   time, name, email, change, syllabus   (every syllabus edit, with the full version after it)
 *   LoginLog      time, name, email, role, event   (every sign-up, sign-in and approval)
 *   Summary       one readable row per person: topics clear, modules, quiz scores, last active
 *
 * Passwords are stored as plain text in the Users tab "password" column. Keep the Sheet restricted.
 * Setup steps are in DEPLOY.md. Run setup() once from the editor.
 */

var ADMINS = [
  { email: 'hardik.gangar@thefinancialist.co', name: 'Hardik Gangar' },
  { email: 'nikunj.nishar@thefinancialist.co', name: 'Nikunj Nishar' }, // confirm this address
  { email: 'shiv.ganesh@thefinancialist.co', name: 'Shiv Ganesh' }
];
// Only the people above are admins. Everyone else is an advisor, whatever the sheet's role column says.
function roleOf_(email) {
  email = String(email || '').trim().toLowerCase();
  return ADMINS.some(function (a) { return a.email.toLowerCase() === email; }) ? 'admin' : 'advisor';
}
var SESSION_DAYS = 7;
var HASH_ROUNDS = 300;
var MAX_FAILS = 5;
var LOCK_MINUTES = 15;
// Only these email domains can sign up, sign in or be given a login. Everyone else is refused.
var ALLOWED_DOMAINS = ['thefinancialist.co'];
var AUTO_APPROVE_DOMAINS = ALLOWED_DOMAINS;
var MAX_SIGNUPS_PER_HOUR = 40;
var TABS = {
  Users: ['email', 'name', 'role', 'salt', 'hash', 'active', 'mustChange', 'failed', 'lockUntil', 'created', 'status', 'lastLogin', 'password'],
  Sessions: ['token', 'email', 'expires'],
  Progress: ['email', 'data', 'updated'],
  SpecialCases: ['id', 'title', 'mod', 'details', 'createdAt', 'updatedAt'],
  Glossary: ['id', 'term', 'meaning', 'email', 'name', 'createdAt', 'updatedAt'],
  Settings: ['key', 'value'],
  SyllabusLog: ['time', 'name', 'email', 'change', 'syllabus'],
  LoginLog: ['time', 'name', 'email', 'role', 'event'],
  Summary: ['email', 'name', 'role', 'status', 'topicsClear', 'percentClear', 'modulesComplete', 'quizAttempts', 'lastQuiz', 'bestQuiz', 'lastActive']
};

/* ---------- One-time setup: run from the Apps Script editor ---------- */
function setup() {
  var ss = SpreadsheetApp.getActive();
  Object.keys(TABS).forEach(function (n) {
    var sh = ss.getSheetByName(n) || ss.insertSheet(n);
    sh.getRange(1, 1, 1, TABS[n].length).setValues([TABS[n]]).setFontWeight('bold');
    sh.setFrozenRows(1);
  });
  ADMINS.forEach(function (a) {
    var email = a.email.toLowerCase();
    if (findRow_('Users', 'email', email)) return;
    appendObj_('Users', { email: email, name: a.name, role: 'admin', salt: '', hash: '', active: true, mustChange: true, failed: 0, lockUntil: '', created: Date.now() });
  });
  issuePasswords();
}

/**
 * Gives a temporary password to every row in Users that has no password yet
 * (for example rows you typed straight into the sheet: email, name, role).
 * The password is written in the "password" column and in the Execution log. Run it again any time you add rows by hand.
 */
function issuePasswords() {
  var n = 0;
  rows_('Users').forEach(function (u) {
    var email = String(u.email || '').trim().toLowerCase();
    if (!email || String(u.password || '') !== '' || u.hash) return;
    var pw = tempPassword_();
    updateRow_('Users', u._row, Object.assign(pwFields_(pw), {
      email: email, role: u.role === 'admin' ? 'admin' : 'advisor',
      active: u.active === '' ? true : u.active, mustChange: true, failed: 0, lockUntil: '', created: Number(u.created) || Date.now()
    }));
    Logger.log(email + '   temporary password: ' + pw);
    n++;
  });
  Logger.log(n ? n + ' temporary password(s) issued. Share each one with that person directly; they set their own at first sign-in.' : 'Every login already has a password.');
}

/* ---------- Web app entry points ---------- */
// Opening the web app link shows the training page (the "Index" HTML file in this project).
function doGet() {
  return HtmlService.createHtmlOutputFromFile('Index')
    .setTitle('OwnWard | Advisor Training')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.DEFAULT);
}

// Called by the page through google.script.run when the page is served by this script.
function api(body) {
  var out;
  try {
    out = route_(JSON.parse(String(body || '{}'))) || {};
    out.ok = true;
  } catch (err) {
    out = { ok: false, error: (err && err.message) || String(err), code: (err && err.code) || '' };
  }
  return JSON.stringify(out);
}

// Same API over HTTP, for a page hosted elsewhere (needs access set to "Anyone").
function doPost(e) {
  return ContentService.createTextOutput(api(e && e.postData && e.postData.contents)).setMimeType(ContentService.MimeType.JSON);
}

function allowedEmail_(email) { return ALLOWED_DOMAINS.indexOf(String(email || '').split('@')[1]) > -1; }
var DOMAIN_MSG = 'Only @' + ALLOWED_DOMAINS.join(' or @') + ' email addresses can use this site.';

function route_(r) {
  var a = String(r.action || '');
  if ((a === 'login' || a === 'signup') && !allowedEmail_(String(r.email || '').trim().toLowerCase())) fail_(DOMAIN_MSG);
  if (a === 'googleLogin') return googleLogin_();
  if (a === 'login') return login_(r);
  if (a === 'signup') return signup_(r);
  var me = auth_(r.token);
  function admin() { if (me.role !== 'admin') fail_('Admins only.', 'forbidden'); }
  switch (a) {
    case 'me': return { user: pub_(me) };
    case 'logout': return withLock_(function () { deleteWhere_('Sessions', 'token', String(r.token)); return {}; });
    case 'changePassword': return changePassword_(me, r);
    case 'getProgress': return { data: readProgress_(me.email) };
    case 'saveProgress': var sp = saveProgress_(me.email, r.data); writeSummary_(me, r.summary); return sp;
    case 'listProgress': admin(); return { items: listProgress_() };
    case 'setTickFor': admin(); return setTickFor_(r);
    case 'listCases': return { items: rows_('SpecialCases').map(caseOut_) };
    case 'saveCase': admin(); return saveCase_(r.item || {});
    case 'deleteCase': admin(); return withLock_(function () { deleteWhere_('SpecialCases', 'id', String(r.id)); return {}; });
    case 'listGlossary': return { items: rows_('Glossary').map(termOut_) };
    case 'saveTerm': return saveTerm_(me, r.item || {});
    case 'deleteTerm': return deleteTerm_(me, String(r.id || ''));
    case 'getSettings': return { settings: readSettings_() };
    case 'saveSyllabus': admin(); return saveSyllabus_(me, r);
    case 'setSetting': admin(); return setSetting_(r.key, r.value);
    case 'listUsers': admin(); return { items: rows_('Users').map(userOut_) };
    case 'addUser': admin(); return addUser_(r);
    case 'resetPassword': admin(); return resetPassword_(r);
    case 'setActive': admin(); return setActive_(me, r);
    case 'approve': admin(); return approve_(r);
    case 'analyzeTranscript': return analyzeTranscript_(me, r);
  }
  fail_('Unknown action.');
}

/* ---------- Auth ---------- */
function login_(r) {
  var email = String(r.email || '').trim().toLowerCase();
  var pw = String(r.password || '');
  var generic = 'Email or password is incorrect.';
  if (!email || !pw) fail_(generic);
  return withLock_(function () {
    var u = findRow_('Users', 'email', email);
    if (!u || !truthy_(u.active)) fail_(generic);
    var now = Date.now();
    if (Number(u.lockUntil) > now) fail_('Too many attempts. Try again in ' + Math.ceil((Number(u.lockUntil) - now) / 60000) + ' minutes.');
    if (!checkPw_(u, pw)) {
      var f = (Number(u.failed) || 0) + 1;
      var upd = { failed: f };
      if (f >= MAX_FAILS) { upd.failed = 0; upd.lockUntil = now + LOCK_MINUTES * 60000; }
      updateRow_('Users', u._row, upd);
      fail_(generic);
    }
    if (u.status === 'pending') fail_('Your access request is waiting for an admin to approve it. You can sign in once it is approved.');
    updateRow_('Users', u._row, { failed: 0, lockUntil: '', lastLogin: new Date() });
    logEvent_(u, 'sign-in');
    return { token: newSession_(email), user: pub_(u) };
  });
}

/* Sign in with the Google account that opened the web app.
   With "Execute as: Me" and access "Anyone within The Financialist", Google tells the script
   the visitor's company email. First-time visitors are added to Users automatically. */
function googleLogin_() {
  var email = '';
  try { email = String(Session.getActiveUser().getEmail() || '').trim().toLowerCase(); } catch (e) {}
  if (!email) fail_('Could not read your Google account. Open the site from the company web app link while signed in to your @' + ALLOWED_DOMAINS[0] + ' Google account.', 'nogoogle');
  if (!allowedEmail_(email)) fail_(DOMAIN_MSG);
  return withLock_(function () {
    var u = findRow_('Users', 'email', email), first = false;
    if (!u) {
      first = true;
      var row = { email: email, name: nameFromEmail_(email), role: roleOf_(email), password: '', salt: '', hash: '', active: true, mustChange: false, failed: 0, lockUntil: '', created: Date.now(), status: '', lastLogin: new Date() };
      appendObj_('Users', row);
      u = findRow_('Users', 'email', email);
    } else {
      if (!truthy_(u.active)) fail_('Your access has been turned off. Please contact an admin.');
      updateRow_('Users', u._row, { lastLogin: new Date(), status: '', mustChange: false, role: roleOf_(email) });
      u.role = roleOf_(email);
    }
    logEvent_(u, first ? 'first visit (Google account)' : 'sign-in (Google account)');
    var user = pub_(u); user.mustChange = false; user.google = true;
    return { token: newSession_(email), user: user };
  });
}

// "hardik.gangar@thefinancialist.co" -> "Hardik Gangar". Admins can edit the name in the Users tab.
function nameFromEmail_(email) {
  return email.split('@')[0].split(/[._-]+/).filter(String).map(function (p) { return p.charAt(0).toUpperCase() + p.slice(1); }).join(' ') || email;
}

function newSession_(email) {
  purgeSessions_();
  var token = Utilities.getUuid() + Utilities.getUuid().replace(/-/g, '');
  appendObj_('Sessions', { token: token, email: email, expires: Date.now() + SESSION_DAYS * 86400000 });
  return token;
}

/* Anyone can sign up. They are listed in Users straight away.
   Company emails get in at once; others wait for an admin to approve. */
function signup_(r) {
  var email = String(r.email || '').trim().toLowerCase();
  var name = String(r.name || '').trim().slice(0, 60);
  var pw = String(r.password || '');
  if (!name) fail_('Enter your full name.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 120) fail_('Enter a valid email.');
  if (pw.length < 8) fail_('Use at least 8 characters for the password.');
  var props = PropertiesService.getScriptProperties(), key = 'signups-' + Math.floor(Date.now() / 3600000);
  var count = Number(props.getProperty(key)) || 0;
  if (count >= MAX_SIGNUPS_PER_HOUR) fail_('Too many sign-ups right now. Please try again in an hour.');
  props.setProperty(key, String(count + 1));
  return withLock_(function () {
    if (findRow_('Users', 'email', email)) fail_('That email already has a login. Sign in, or ask an admin to reset your password.');
    var domain = email.split('@')[1];
    var auto = AUTO_APPROVE_DOMAINS.indexOf(domain) > -1;
    var u = { email: email, name: name, role: 'advisor', password: "'" + pw, salt: '', hash: '', active: true, mustChange: false, failed: 0, lockUntil: '', created: Date.now(), status: auto ? '' : 'pending', lastLogin: auto ? new Date() : '' };
    appendObj_('Users', u);
    logEvent_(u, auto ? 'sign-up' : 'sign-up (waiting for approval)');
    if (!auto) return { pending: true };
    return { token: newSession_(email), user: pub_(u) };
  });
}

function approve_(r) {
  var email = String(r.email || '').trim().toLowerCase();
  return withLock_(function () {
    var u = findRow_('Users', 'email', email);
    if (!u) fail_('User not found.');
    updateRow_('Users', u._row, { status: '', active: true });
    logEvent_(u, 'approved');
    return {};
  });
}

function logEvent_(u, event) {
  appendObj_('LoginLog', { time: new Date(), name: u.name, email: u.email, role: u.role, event: event });
}

function writeSummary_(me, s, keepActive) {
  if (!s || typeof s !== 'object') return;
  withLock_(function () {
    var row = {
      email: me.email, name: me.name, role: me.role, status: me.status === 'pending' ? 'pending' : (truthy_(me.active) ? 'active' : 'deactivated'),
      topicsClear: (Number(s.done) || 0) + ' of ' + (Number(s.total) || 0),
      percentClear: (Number(s.pc) || 0) / 100,
      modulesComplete: (Number(s.full) || 0) + ' of ' + (Number(s.mods) || 0),
      quizAttempts: Number(s.runs) || 0,
      lastQuiz: s.last == null ? '' : (Number(s.last) || 0) / 100,
      bestQuiz: s.runs ? (Number(s.best) || 0) / 100 : '',
      lastActive: new Date()
    };
    if (keepActive) delete row.lastActive;
    var ex = findRow_('Summary', 'email', me.email);
    if (ex) updateRow_('Summary', ex._row, row); else appendObj_('Summary', row);
  });
}

function auth_(token) {
  token = String(token || '');
  if (!token) fail_('Please sign in again.', 'auth');
  var s = findRow_('Sessions', 'token', token);
  if (!s || Number(s.expires) < Date.now()) fail_('Please sign in again.', 'auth');
  var u = findRow_('Users', 'email', s.email);
  if (!u || !truthy_(u.active) || u.status === 'pending' || !allowedEmail_(u.email)) fail_('Please sign in again.', 'auth');
  u.role = roleOf_(u.email);
  return u;
}

function changePassword_(me, r) {
  var oldPw = String(r.oldPassword || ''), newPw = String(r.newPassword || '');
  if (!checkPw_(me, oldPw)) fail_('Your current password is not right.');
  if (newPw.length < 8) fail_('Use at least 8 characters.');
  return withLock_(function () {
    var salt = Utilities.getUuid();
    updateRow_('Users', me._row, Object.assign(pwFields_(newPw), { mustChange: false }));
    return {};
  });
}

/* ---------- Progress ---------- */
function readProgress_(email) {
  var p = findRow_('Progress', 'email', email);
  if (!p || !p.data) return { sheets: {} };
  try { return JSON.parse(p.data); } catch (e) { return { sheets: {} }; }
}

function saveProgress_(email, data) {
  var incoming = (data && data.sheets) || {};
  return withLock_(function () {
    var p = findRow_('Progress', 'email', email);
    var cur = { sheets: {} };
    if (p && p.data) { try { cur = JSON.parse(p.data); } catch (e) {} }
    var merged = {};
    Object.keys(cur.sheets || {}).forEach(function (k) { merged[k] = cur.sheets[k]; });
    Object.keys(incoming).forEach(function (k) {
      var b = incoming[k];
      if (!b || typeof b !== 'object') return;
      if (!merged[k] || (Number(b.t) || 0) >= (Number(merged[k].t) || 0)) merged[k] = cleanSheet_(b);
    });
    var out = { sheets: merged, t: Date.now() };
    var text = JSON.stringify(out);
    if (text.length > 45000) fail_('Too much data to save. Delete unused sheets and try again.');
    if (p) updateRow_('Progress', p._row, { data: text, updated: out.t });
    else appendObj_('Progress', { email: email, data: text, updated: out.t });
    return { data: out };
  });
}

// An admin ticks or unticks one pointer on someone else's sheet. Only that one key changes, so the person's other ticks are never overwritten.
function setTickFor_(r) {
  var email = String(r.email || '').trim().toLowerCase(), sid = String(r.sid || ''), key = String(r.key || '');
  if (!email || !/^[A-Za-z0-9_]{1,40}$/.test(sid) || !/^[A-Za-z0-9_]{1,40}$/.test(key)) fail_('Could not save that tick.');
  var sheet = withLock_(function () {
    var p = findRow_('Progress', 'email', email);
    var cur = { sheets: {} };
    if (p && p.data) { try { cur = JSON.parse(p.data); } catch (e) {} }
    var sh = cur.sheets && cur.sheets[sid];
    if (!p || !sh || sh.del) fail_('That sheet no longer exists. Refresh the team overview.');
    sh.checked = sh.checked || {};
    if (r.on) sh.checked[key] = 1; else delete sh.checked[key];
    sh.t = Date.now();
    cur.t = sh.t;
    updateRow_('Progress', p._row, { data: JSON.stringify(cur), updated: cur.t });
    return sh;
  });
  var u = findRow_('Users', 'email', email);
  if (u && r.summary) writeSummary_({ email: email, name: u.name, role: roleOf_(email), status: u.status, active: u.active }, r.summary, true);
  return { sheet: sheet };
}

function cleanSheet_(s) {
  var checked = {};
  Object.keys(s.checked || {}).forEach(function (k) { if (/^[A-Za-z0-9_]{1,40}$/.test(k)) checked[k] = 1; });
  var q = s.quiz || {}, topics = {};
  Object.keys(q.topics || {}).forEach(function (k) {
    var x = q.topics[k];
    if (/^[A-Za-z0-9_]{1,30}$/.test(k) && x) topics[k] = { c: Number(x.c) || 0, n: Number(x.n) || 0 };
  });
  var hist = (Array.isArray(q.hist) ? q.hist : []).slice(-10).map(function (h) { return { s: Number(h.s) || 0, t: Number(h.t) || 0, at: Number(h.at) || 0 }; });
  return {
    name: String(s.name || '').slice(0, 60),
    checked: checked,
    t: Number(s.t) || 0,
    quiz: { runs: Number(q.runs) || 0, best: Number(q.best) || 0, last: q.last ? { s: Number(q.last.s) || 0, t: Number(q.last.t) || 0, at: Number(q.last.at) || 0 } : null, topics: topics, hist: hist, calc: { c: Number((q.calc || {}).c) || 0, n: Number((q.calc || {}).n) || 0 } },
    del: !!s.del
  };
}

function listProgress_() {
  var names = {};
  rows_('Users').forEach(function (u) { names[u.email] = u.name; });
  return rows_('Progress').map(function (p) {
    var d = { sheets: {} };
    try { d = JSON.parse(p.data); } catch (e) {}
    return { email: p.email, name: names[p.email] || p.email, data: d };
  });
}

/* ---------- Special cases ---------- */
function caseOut_(c) { return { id: String(c.id), title: c.title, mod: Number(c.mod) || 0, details: c.details, createdAt: Number(c.createdAt) || 0, updatedAt: Number(c.updatedAt) || 0 }; }

function saveCase_(item) {
  var title = String(item.title || '').trim().slice(0, 120);
  if (!title) fail_('Add a title first.');
  var mod = Math.max(0, Math.min(60, Number(item.mod) || 0));
  var details = String(item.details || '').slice(0, 3000);
  return withLock_(function () {
    var now = Date.now();
    var ex = item.id ? findRow_('SpecialCases', 'id', String(item.id)) : null;
    if (ex) updateRow_('SpecialCases', ex._row, { title: title, mod: mod, details: details, updatedAt: now });
    else appendObj_('SpecialCases', { id: 'c' + now.toString(36) + Math.random().toString(36).slice(2, 6), title: title, mod: mod, details: details, createdAt: now, updatedAt: now });
    return {};
  });
}

/* ---------- Glossary: anyone signed in adds terms; people edit their own, admins edit any ---------- */
function termOut_(g) { return { id: String(g.id), term: g.term, meaning: g.meaning, email: String(g.email || ''), name: g.name, createdAt: Number(g.createdAt) || 0, updatedAt: Number(g.updatedAt) || 0 }; }
function canEditTerm_(me, row) { return me.role === 'admin' || String(row.email || '').toLowerCase() === String(me.email || '').toLowerCase(); }

function saveTerm_(me, item) {
  var term = String(item.term || '').trim().slice(0, 80);
  if (!term) fail_('Add the word first.');
  var meaning = String(item.meaning || '').trim().slice(0, 2000);
  if (!meaning) fail_('Add what it means.');
  return withLock_(function () {
    var now = Date.now();
    var ex = item.id ? findRow_('Glossary', 'id', String(item.id)) : null;
    if (ex) {
      if (!canEditTerm_(me, ex)) fail_('You can only edit words you added.', 'forbidden');
      updateRow_('Glossary', ex._row, { term: term, meaning: meaning, updatedAt: now });
    } else appendObj_('Glossary', { id: 'g' + now.toString(36) + Math.random().toString(36).slice(2, 6), term: term, meaning: meaning, email: me.email, name: me.name || me.email, createdAt: now, updatedAt: now });
    return {};
  });
}

function deleteTerm_(me, id) {
  return withLock_(function () {
    var ex = findRow_('Glossary', 'id', id);
    if (!ex) return {};
    if (!canEditTerm_(me, ex)) fail_('You can only delete words you added.', 'forbidden');
    sheet_('Glossary').deleteRow(ex._row);
    return {};
  });
}

/* ---------- Settings ---------- */
function readSettings_() {
  var out = {};
  rows_('Settings').forEach(function (s) { out[s.key] = String(s.value); });
  return out;
}

function setSetting_(key, value) {
  key = String(key || '');
  value = String(value == null ? '' : value);
  if (key === 'drive') {
    if (value && !/^https:\/\/(drive|docs)\.google\.com\/\S+$/i.test(value)) fail_('Use a Google Drive or Docs link.');
  } else if (key === 'tools') {
    var list;
    try { list = JSON.parse(value); } catch (e) { fail_('Tools list is not valid.'); }
    if (!Array.isArray(list) || list.length > 10) fail_('Tools list is not valid.');
    list.forEach(function (t) { if (!t || !t.name || (t.url && !/^https:\/\/\S+$/i.test(t.url))) fail_('Each tool needs a name, and links must start with https://'); });
  } else fail_('Unknown setting.');
  return withLock_(function () {
    var ex = findRow_('Settings', 'key', key);
    if (ex) updateRow_('Settings', ex._row, { value: value });
    else appendObj_('Settings', { key: key, value: value });
    return {};
  });
}

/* ---------- Syllabus: admins edit it on the site ---------- */
function cleanSyllabus_(mods) {
  if (!Array.isArray(mods) || !mods.length || mods.length > 40) fail_('The syllabus needs between 1 and 40 modules.');
  var seen = {};
  function txt(v, n) { return String(v == null ? '' : v).trim().slice(0, n); }
  function id(v, kind) {
    v = String(v || '');
    if (!/^[A-Za-z0-9_]{1,30}$/.test(v) || seen[kind + v]) fail_('The syllabus was not saved: two topics or modules clash. Refresh and try again.');
    seen[kind + v] = 1;
    return v;
  }
  return mods.map(function (m) {
    m = m || {};
    if (!txt(m.t, 100)) fail_('Every module needs a name.');
    return {
      id: id(m.id, 'm:'), t: txt(m.t, 100), s: txt(m.s, 30), p: txt(m.p, 400), q: txt(m.q, 600),
      g: (Array.isArray(m.g) ? m.g : []).map(function (g) {
        g = g || {};
        return { h: txt(g.h, 80), i: (Array.isArray(g.i) ? g.i : []).map(function (x) {
          x = x || {};
          if (!txt(x.l, 120)) fail_('Every topic needs a name.');
          return { id: id(x.id, 't:'), k: id(x.k, 'k:'), l: txt(x.l, 120), d: txt(x.d, 800) };
        }) };
      })
    };
  });
}

function saveSyllabus_(me, r) {
  var mods = cleanSyllabus_(r.mods);
  return withLock_(function () {
    var ex = findRow_('Settings', 'key', 'syllabus'), old = null;
    if (ex && ex.value) { try { old = JSON.parse(ex.value); } catch (e) {} }
    var rev = old ? Number(old.rev) || 0 : 0;
    if (Number(r.rev) !== rev) fail_('Another admin changed the syllabus. The latest version is now shown; please make your change again.', 'stale');
    var text = JSON.stringify({ rev: rev + 1, mods: mods });
    if (text.length > 45000) fail_('The syllabus is too long to save. Shorten some descriptions.');
    if (ex) updateRow_('Settings', ex._row, { value: text }); else appendObj_('Settings', { key: 'syllabus', value: text });
    appendObj_('SyllabusLog', { time: new Date(), name: me.name || '', email: me.email, change: String(r.change || '').slice(0, 200), syllabus: text });
    // Special cases point at a module by number, so follow the module when its number changes.
    var was = old ? old.mods.map(function (m) { return m.id; }) : (Array.isArray(r.was) ? r.was.map(String) : []);
    var now = mods.map(function (m) { return m.id; });
    rows_('SpecialCases').forEach(function (c) {
      var n = Number(c.mod) || 0;
      if (!n || !was[n - 1]) return;
      var to = now.indexOf(was[n - 1]) + 1;
      if (to !== n) updateRow_('SpecialCases', c._row, { mod: to });
    });
    return { value: text };
  });
}

/* ---------- Users ---------- */
function addUser_(r) {
  var email = String(r.email || '').trim().toLowerCase();
  var name = String(r.name || '').trim().slice(0, 60);
  var role = roleOf_(email);
  var pw = String(r.password || '');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail_('Enter a valid email.');
  if (!allowedEmail_(email)) fail_(DOMAIN_MSG);
  if (!name) fail_('Enter the name.');
  if (pw && pw.length < 8) fail_('Use at least 8 characters for the password.');
  return withLock_(function () {
    if (findRow_('Users', 'email', email)) fail_('That email already has a login.');
    // No password: the person signs in with their Google account.
    if (!pw) appendObj_('Users', { email: email, name: name, role: role, password: '', salt: '', hash: '', active: true, mustChange: false, failed: 0, lockUntil: '', created: Date.now(), status: '', lastLogin: '' });
    else insertUser_(email, name, role, pw);
    return {};
  });
}

function resetPassword_(r) {
  var email = String(r.email || '').trim().toLowerCase(), pw = String(r.password || '');
  if (pw.length < 8) fail_('Use at least 8 characters for the password.');
  return withLock_(function () {
    var u = findRow_('Users', 'email', email);
    if (!u) fail_('User not found.');
    var salt = Utilities.getUuid();
    updateRow_('Users', u._row, Object.assign(pwFields_(pw), { mustChange: true, failed: 0, lockUntil: '' }));
    deleteWhere_('Sessions', 'email', email);
    return {};
  });
}

function setActive_(me, r) {
  var email = String(r.email || '').trim().toLowerCase();
  if (email === me.email) fail_('You cannot deactivate your own login.');
  return withLock_(function () {
    var u = findRow_('Users', 'email', email);
    if (!u) fail_('User not found.');
    updateRow_('Users', u._row, { active: !!r.active });
    if (!r.active) deleteWhere_('Sessions', 'email', email);
    return {};
  });
}

function insertUser_(email, name, role, pw) {
  var salt = Utilities.getUuid();
  appendObj_('Users', Object.assign(pwFields_(pw), { email: email, name: name, role: role, active: true, mustChange: true, failed: 0, lockUntil: '', created: Date.now() }));
}

function pub_(u) { return { email: u.email, name: u.name, role: roleOf_(u.email), mustChange: truthy_(u.mustChange) }; }
function userOut_(u) {
  var ll = u.lastLogin instanceof Date ? u.lastLogin.getTime() : (Number(u.lastLogin) || 0);
  return { email: u.email, name: u.name, role: roleOf_(u.email), active: truthy_(u.active), pending: u.status === 'pending', mustChange: truthy_(u.mustChange), created: Number(u.created) || 0, lastLogin: ll };
}

/* ---------- Transcript analysis with Gemini ----------
   The page sends a transcript (text, or a PDF as base64) and the list of curriculum topics.
   Gemini returns which topics the session actually covered. Nothing is ticked here:
   the person reviews the list on the page and ticks what they agree with.
   Setup: Project Settings > Script Properties > add GEMINI_API_KEY (from Google AI Studio). */
// Default model. To switch without editing code, add a Script Property GEMINI_MODEL with another model name.
var GEMINI_MODEL = 'gemini-3.5-flash-lite';
function geminiModel_() {
  return String(PropertiesService.getScriptProperties().getProperty('GEMINI_MODEL') || GEMINI_MODEL).replace(/[^\w.\-]/g, '') || GEMINI_MODEL;
}
var TRANSCRIPTS_PER_DAY = 20;

// Gets the key from Script Properties, without stray spaces or quotes.
function geminiKey_() {
  return String(PropertiesService.getScriptProperties().getProperty('GEMINI_API_KEY') || '').replace(/[\s"']/g, '');
}
// Calls Gemini with the key in the request header; if Google refuses that, retries with the key in the address.
function geminiFetch_(key, body) {
  var url = 'https://generativelanguage.googleapis.com/v1beta/models/' + geminiModel_() + ':generateContent';
  var opts = { method: 'post', contentType: 'application/json', payload: JSON.stringify(body), muteHttpExceptions: true };
  var res = UrlFetchApp.fetch(url, Object.assign({ headers: { 'x-goog-api-key': key } }, opts));
  if (res.getResponseCode() === 401 || res.getResponseCode() === 403) res = UrlFetchApp.fetch(url + '?key=' + encodeURIComponent(key), opts);
  return res;
}

function analyzeTranscript_(me, r) {
  var key = geminiKey_();
  if (!key) fail_('Transcript reading is not set up yet. An admin needs to add the Gemini API key (GEMINI_API_KEY) in the Apps Script project settings.');
  var text = String(r.text || '').slice(0, 300000);
  var file = r.file && r.file.data ? { mime: String(r.file.mimeType || ''), data: String(r.file.data) } : null;
  if (file && file.mime !== 'application/pdf') fail_('Only PDF files can be sent as files. For other formats, the text is read on the page.');
  if (file && file.data.length > 14000000) fail_('That PDF is too large. Use a file under 10 MB.');
  if (!file && text.replace(/\s+/g, '').length < 200) fail_('The transcript is too short to read. Paste or upload the full transcript.');
  var topics = (Array.isArray(r.topics) ? r.topics : []).slice(0, 300).map(function (t) {
    return { id: String(t.id || '').replace(/[^\w]/g, '').slice(0, 40), mod: String(t.mod || '').slice(0, 80), label: String(t.label || '').slice(0, 200), desc: String(t.desc || '').slice(0, 400) };
  }).filter(function (t) { return t.id; });
  if (!topics.length) fail_('No curriculum topics were sent.');

  // A simple daily limit per person, to keep the Gemini bill predictable.
  var props = PropertiesService.getScriptProperties();
  var dayKey = 'tx-' + me.email + '-' + Utilities.formatDate(new Date(), 'Asia/Kolkata', 'yyyyMMdd');
  var used = Number(props.getProperty(dayKey)) || 0;
  if (used >= TRANSCRIPTS_PER_DAY) fail_('You have reached today\'s limit of ' + TRANSCRIPTS_PER_DAY + ' transcripts. Try again tomorrow.');
  props.setProperty(dayKey, String(used + 1));

  var list = topics.map(function (t) { return t.id + ' | ' + t.mod + ' | ' + t.label + ': ' + t.desc; }).join('\n');
  var prompt = [
    'You are reviewing a training session for home loan advisors at OwnWard, an Indian home loan advisory firm.',
    'The transcript may mix English and Hindi (in Devanagari or Roman script) and may have speaker labels and transcription errors.',
    'Below is the training curriculum: one topic per line, as "id | module | topic: description".',
    '',
    'Decide which topics this session actually taught, explained or discussed in substance.',
    'Count a topic only when the session gave real content on it: an explanation, a rule, a worked example, a case or a clear instruction.',
    'Do not count a topic that is only named in passing.',
    'For each topic you count, give a reason of at most 25 words, in English, saying what the session said about it.',
    'Use only ids from the list. If nothing matches, return an empty list.',
    '',
    'CURRICULUM:',
    list,
    '',
    file ? 'TRANSCRIPT: see the attached PDF.' : 'TRANSCRIPT:\n' + text
  ].join('\n');

  var parts = [{ text: prompt }];
  if (file) parts.push({ inline_data: { mime_type: 'application/pdf', data: file.data } });
  var body = {
    contents: [{ role: 'user', parts: parts }],
    generationConfig: {
      temperature: 0.2,
      responseMimeType: 'application/json',
      responseSchema: {
        type: 'OBJECT',
        properties: { matches: { type: 'ARRAY', items: { type: 'OBJECT', properties: { id: { type: 'STRING' }, reason: { type: 'STRING' } }, required: ['id', 'reason'] } } },
        required: ['matches']
      }
    }
  };
  var res = geminiFetch_(key, body);
  var code = res.getResponseCode(), raw = res.getContentText();
  if (code !== 200) {
    var msg = '';
    try { msg = JSON.parse(raw).error.message; } catch (e) {}
    if ((code === 400 || code === 401 || code === 403) && /API key/i.test(msg)) fail_('The Gemini API key is not valid. An admin needs to check GEMINI_API_KEY in the project settings.');
    if (code === 429) fail_('Gemini is busy or the usage limit was reached. Please try again in a few minutes.');
    fail_('Gemini could not read the transcript (error ' + code + (msg ? ': ' + msg.slice(0, 160) : '') + ').');
  }
  var out = [];
  try {
    var data = JSON.parse(raw);
    var txt = data.candidates[0].content.parts.map(function (p) { return p.text || ''; }).join('');
    out = JSON.parse(txt).matches || [];
  } catch (e) { fail_('Gemini returned an answer that could not be read. Please try again.'); }
  var valid = {};
  topics.forEach(function (t) { valid[t.id] = true; });
  var seen = {};
  out = out.filter(function (m) { var ok = m && valid[m.id] && !seen[m.id]; if (ok) seen[m.id] = true; return ok; })
           .map(function (m) { return { id: m.id, reason: String(m.reason || '').slice(0, 300) }; });
  withLock_(function () { logEvent_(me, 'transcript read (' + out.length + ' topics found)'); });
  return { matches: out };
}

// Run this once from the editor after adding the key: it asks for the new permission and checks the key works.
function testGemini() {
  var key = geminiKey_();
  if (!key) { Logger.log('No GEMINI_API_KEY in Script Properties yet.'); return; }
  Logger.log('Key found: starts with ' + key.slice(0, 4) + ', ' + key.length + ' characters (Gemini keys start with AIza or AQ.). Model: ' + geminiModel_() + '.');
  var res = geminiFetch_(key, { contents: [{ role: 'user', parts: [{ text: 'Reply with the single word OK.' }] }] });
  Logger.log('Gemini answered with status ' + res.getResponseCode() + (res.getResponseCode() === 200 ? ': the key works.' : ': ' + res.getContentText().slice(0, 300)));
}

/* ---------- Helpers ---------- */
/* Passwords are stored as plain text in the "password" column (by request).
   Older rows that only have a hash still work until their password is next set. */
function checkPw_(u, pw) {
  if (String(u.password == null ? '' : u.password) !== '') return String(u.password) === pw;
  return !!u.hash && hash_(u.salt, pw) === u.hash;
}
// The leading apostrophe keeps passwords like 00123456 as text in the sheet.
function pwFields_(pw) { return { password: "'" + pw, salt: '', hash: '' }; }

function hash_(salt, pw) {
  var d = '';
  for (var i = 0; i < HASH_ROUNDS; i++) {
    d = hex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, d + '|' + salt + '|' + pw, Utilities.Charset.UTF_8));
  }
  return d;
}
function hex_(bytes) { return bytes.map(function (b) { var v = (b < 0 ? b + 256 : b).toString(16); return v.length < 2 ? '0' + v : v; }).join(''); }
function tempPassword_() {
  var c = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789', s = '';
  var raw = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
  for (var i = 0; i < 12; i++) s += c[parseInt(raw.substr(i * 2, 2), 16) % c.length];
  return s;
}
function truthy_(v) { return v === true || v === 'TRUE' || v === 'true' || v === 1; }
function fail_(msg, code) { var e = new Error(msg); e.code = code || ''; throw e; }
function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
function withLock_(fn) {
  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try { return fn(); } finally { lock.releaseLock(); }
}
function sheet_(n) {
  var ss = SpreadsheetApp.getActive(), sh = ss.getSheetByName(n);
  if (!sh && (n === 'Glossary' || n === 'SyllabusLog')) {
    sh = ss.insertSheet(n);
    sh.getRange(1, 1, 1, TABS[n].length).setValues([TABS[n]]).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  if (!sh) fail_('The ' + n + ' tab is missing. Run setup() first.');
  return sh;
}
function rows_(n) {
  var v = sheet_(n).getDataRange().getValues(), head = v[0] || [], out = [];
  for (var i = 1; i < v.length; i++) {
    var o = { _row: i + 1 };
    for (var j = 0; j < head.length; j++) o[head[j]] = v[i][j];
    out.push(o);
  }
  return out;
}
function findRow_(n, col, val) {
  var all = rows_(n);
  for (var i = 0; i < all.length; i++) if (String(all[i][col]) === String(val)) return all[i];
  return null;
}
// Text that looks like a formula is stored as plain text.
function cell_(v) { return (typeof v === 'string' && /^[=+\-@]/.test(v)) ? "'" + v : v; }
function appendObj_(n, o) { sheet_(n).appendRow(TABS[n].map(function (h) { return cell_(o[h] === undefined ? '' : o[h]); })); }
function updateRow_(n, row, o) {
  var sh = sheet_(n), head = TABS[n];
  Object.keys(o).forEach(function (k) { var c = head.indexOf(k); if (c > -1) sh.getRange(row, c + 1).setValue(cell_(o[k])); });
}
function deleteWhere_(n, col, val) {
  var sh = sheet_(n), all = rows_(n);
  for (var i = all.length - 1; i >= 0; i--) if (String(all[i][col]) === String(val)) sh.deleteRow(all[i]._row);
}
function purgeSessions_() {
  var sh = sheet_('Sessions'), all = rows_('Sessions'), now = Date.now();
  for (var i = all.length - 1; i >= 0; i--) if (Number(all[i].expires) < now) sh.deleteRow(all[i]._row);
}
