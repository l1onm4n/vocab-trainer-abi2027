const db = supabase.createClient(SUPABASE_URL, SUPABASE_KEY);
const app = document.getElementById('app');
const userbar = document.getElementById('userbar');
let user = null;

const KAT_LABEL = { gruen: 'gekonnt', gelb: 'unsicher', rot: 'nicht gekonnt' };
const GAST_KEY = 'vokabel-verlauf-gast';

// ---------- Hilfsfunktionen ----------
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function normalize(s) {
  return s.trim().toLowerCase().replace(/\s+/g, ' ');
}
// Mehrere richtige Antworten werden mit "/" getrennt, z. B. "to see/to look"
function isCorrect(input, answer) {
  const given = normalize(input);
  return answer.split('/').map(normalize).filter(Boolean).includes(given);
}
function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}
function check(error) { if (error) throw error; }
function formatDate(iso) {
  return new Date(iso).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' });
}
function currentTheme() {
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}

// ---------- Start, Anmeldung, Routing ----------
async function init() {
  const { data } = await db.auth.getSession();
  user = data.session?.user ?? null;
  db.auth.onAuthStateChange(async (event, session) => {
    user = session?.user ?? null;
    if (event === 'SIGNED_IN' && user) await migrateGast();
    route();
  });
  route();
}

function renderUserbar() {
  const target = currentTheme() === 'dark' ? 'Hell' : 'Dunkel';
  userbar.innerHTML = `
    <button id="theme" class="secondary small" title="Farbschema wechseln">${target}</button>
    ${user ? `<span class="who">${esc(user.email)}</span> <button id="logout" class="secondary small">Abmelden</button>` : ''}`;
  document.getElementById('theme').onclick = () => {
    const next = currentTheme() === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    localStorage.setItem('theme', next);
    renderUserbar();
  };
  const btn = document.getElementById('logout');
  if (btn) btn.onclick = () => db.auth.signOut();
}

window.addEventListener('hashchange', route);

async function route() {
  document.onkeydown = null;
  renderUserbar();
  const parts = location.hash.replace(/^#/, '').split('/');
  try {
    await loadTage();
    if (parts[0] === 'set' && parts[1]) return await viewSet(parts[1]);
    if (parts[0] === 'study' && parts[1] && parts[2]) return await viewStudy(parts[1], parts[2]);
    return await viewLists();
  } catch (e) {
    app.innerHTML = `<p class="error">Fehler: ${esc(e.message)}</p>`;
  }
}

// ---------- Anmeldung (versteckt unten auf der Startseite) ----------
function accountHTML() {
  return `
  <details class="card account">
    <summary>Anmelden oder Konto erstellen</summary>
    <p class="muted small-text">Mit einem Konto legst du eigene Lernsets an und hast deinen Fortschritt auf allen Geräten.</p>
    <form id="login" class="stack">
      <input name="email" type="email" placeholder="E-Mail" required autocomplete="email">
      <input name="password" type="password" placeholder="Passwort (mind. 6 Zeichen)" required autocomplete="current-password">
      <div class="row">
        <button>Anmelden</button>
        <button type="button" id="signup" class="secondary">Konto erstellen</button>
      </div>
    </form>
  </details>`;
}

function bindAccount() {
  const form = document.getElementById('login');
  form.onsubmit = async e => {
    e.preventDefault();
    const f = new FormData(form);
    const { error } = await db.auth.signInWithPassword({
      email: f.get('email'),
      password: f.get('password'),
    });
    if (error) alert(error.message);
  };
  document.getElementById('signup').onclick = async () => {
    if (!form.reportValidity()) return;
    const f = new FormData(form);
    const { data, error } = await db.auth.signUp({
      email: f.get('email'),
      password: f.get('password'),
    });
    if (error) return alert(error.message);
    if (!data.session) alert('Bitte bestätige zuerst deine E-Mail, dann kannst du dich anmelden.');
  };
}

// ---------- Lernverlauf: jede Antwort zählt als ein Durchgang ----------
// Mit Konto: Datenbank (Tabelle lernverlauf). Ohne Konto: Browser des Geräts.
let verlaufMap = {};
let verlaufWarned = false;

function readJSON(key) {
  try { return JSON.parse(localStorage.getItem(key) || '{}'); } catch { return {}; }
}
function readGast() {
  return readJSON(GAST_KEY);
}
function writeGast(obj) {
  localStorage.setItem(GAST_KEY, JSON.stringify(obj));
}

async function loadVerlauf(ids) {
  verlaufMap = {};
  if (!ids.length) return;
  if (!user) {
    const gast = readGast();
    ids.forEach(id => { if (gast[id]) verlaufMap[id] = gast[id]; });
    return;
  }
  const { data, error } = await db.from('lernverlauf')
    .select('*').eq('user_id', user.id).in('vokabel_id', ids);
  if (error) return console.warn('Lernverlauf nicht geladen:', error.message);
  data.forEach(r => { verlaufMap[r.vokabel_id] = r; });
}

// Beim Anmelden: lokalen Verlauf und Lerntage in die Datenbank übernehmen (vorhandene Einträge bleiben erhalten)
async function migrateGast() {
  const gast = readGast();
  const rows = Object.entries(gast).map(([vid, e]) => ({ ...e, vokabel_id: vid, user_id: user.id }));
  if (rows.length) {
    const { error } = await db.from('lernverlauf')
      .upsert(rows, { onConflict: 'user_id,vokabel_id', ignoreDuplicates: true });
    if (error) return console.warn('Gastverlauf nicht übernommen:', error.message);
  }
  const tage = readJSON(TAG_KEY);
  const tagRows = Object.entries(tage).map(([tag, durchgaenge]) => ({ user_id: user.id, tag, durchgaenge }));
  if (tagRows.length) {
    const { error } = await db.from('lerntage')
      .upsert(tagRows, { onConflict: 'user_id,tag', ignoreDuplicates: true });
    if (error) return console.warn('Gasttage nicht übernommen:', error.message);
  }
  localStorage.removeItem(GAST_KEY);
  localStorage.removeItem(TAG_KEY);
}

// ---------- Lernserie: Tage in Folge mit mindestens einer Antwort ----------
const TAG_KEY = 'vokabel-tage-gast';
let tageMap = {};

function keyOf(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

async function loadTage() {
  tageMap = {};
  if (!user) { tageMap = readJSON(TAG_KEY); return; }
  const { data, error } = await db.from('lerntage').select('tag, durchgaenge').eq('user_id', user.id);
  if (error) return console.warn('Lerntage nicht geladen:', error.message);
  data.forEach(r => { tageMap[r.tag] = r.durchgaenge; });
}

// Heute noch nichts gelernt: die Serie aus gestern zählt weiter, bis der Tag um ist
function serie() {
  let count = 0;
  const d = new Date();
  if (!tageMap[keyOf(d)]) d.setDate(d.getDate() - 1);
  while (tageMap[keyOf(d)]) {
    count++;
    d.setDate(d.getDate() - 1);
  }
  return count;
}

async function recordTag() {
  const key = keyOf(new Date());
  tageMap[key] = (tageMap[key] || 0) + 1;
  if (!user) {
    const tage = readJSON(TAG_KEY);
    tage[key] = tageMap[key];
    localStorage.setItem(TAG_KEY, JSON.stringify(tage));
    return;
  }
  const { error } = await db.from('lerntage')
    .upsert({ user_id: user.id, tag: key, durchgaenge: tageMap[key] }, { onConflict: 'user_id,tag' });
  if (error) console.warn('Lerntag nicht gespeichert:', error.message);
}

function streakHTML() {
  const s = serie();
  const heute = tageMap[keyOf(new Date())] || 0;
  if (!s) return '<p class="streak muted">Noch keine Serie. Eine Vokabel heute üben, dann startet sie.</p>';
  return `<p class="streak"><strong>${s} ${s === 1 ? 'Tag' : 'Tage'}</strong> in Folge gelernt${heute ? '' : ' · heute noch offen'}</p>`;
}

// Kategorie nach den letzten 3 Durchgängen: 3 richtig = grün, 1–2 = gelb, 0 = rot.
// null = noch nie geübt.
function kategorie(eintrag) {
  if (!eintrag || !eintrag.anzahl) return null;
  const richtig = eintrag.verlauf.slice(-3).filter(Boolean).length;
  return richtig === 3 ? 'gruen' : richtig === 0 ? 'rot' : 'gelb';
}

async function recordResult(w, ok) {
  const old = verlaufMap[w.id] || { verlauf: [], anzahl: 0, richtig: 0 };
  const neu = {
    vokabel_id: w.id,
    verlauf: [...old.verlauf, ok].slice(-3),
    anzahl: old.anzahl + 1,
    richtig: old.richtig + (ok ? 1 : 0),
    updated_at: new Date().toISOString(),
  };
  verlaufMap[w.id] = neu;
  recordTag();

  if (!user) {
    const gast = readGast();
    gast[w.id] = neu;
    writeGast(gast);
    return;
  }
  const { error } = await db.from('lernverlauf')
    .upsert({ ...neu, user_id: user.id }, { onConflict: 'user_id,vokabel_id' });
  if (error) {
    console.warn('Lernverlauf nicht gespeichert:', error.message);
    if (!verlaufWarned) {
      verlaufWarned = true;
      alert('Dein Lernverlauf konnte nicht gespeichert werden: ' + error.message);
    }
  }
}

function verlaufCell(w) {
  const e = verlaufMap[w.id];
  if (!e || !e.anzahl) return '<span class="muted small-text">noch nicht geübt</span>';
  const k = kategorie(e);
  return `<span class="status ${k}">${KAT_LABEL[k]}</span> <span class="muted small-text">${e.anzahl}× geübt</span>`;
}

function progressCardHTML(words) {
  const counts = { gruen: 0, gelb: 0, rot: 0, neu: 0 };
  words.forEach(w => { counts[kategorie(verlaufMap[w.id]) || 'neu']++; });
  const geuebt = words.length - counts.neu;
  return `
  <section class="card">
    <h3>Dein Fortschritt in diesem Lernset</h3>
    ${geuebt ? '' : '<p class="muted">Noch nichts geübt. Starte oben mit einem Lernmodus.</p>'}
    <div class="result-grid">
      <div class="result gruen"><div class="num">${counts.gruen}</div>${KAT_LABEL.gruen}</div>
      <div class="result gelb"><div class="num">${counts.gelb}</div>${KAT_LABEL.gelb}</div>
      <div class="result rot"><div class="num">${counts.rot}</div>${KAT_LABEL.rot}</div>
      <div class="result"><div class="num">${counts.neu}</div>noch nicht geübt</div>
    </div>
    <p class="muted small-text">Die Kategorie richtet sich nach den letzten 3 Durchgängen: 3 richtig = gekonnt, 1–2 = unsicher, 0 = nicht gekonnt. Ein Durchgang ist jede Antwort in Karteikarten, Abfrage oder Test.</p>
    ${user ? '' : '<p class="muted small-text">Dieser Fortschritt wird nur auf diesem Gerät gespeichert. Mit einem Konto ist er überall verfügbar.</p>'}
  </section>`;
}

// ---------- Startseite ----------
function listHTML(sets, emptyText) {
  if (!sets.length) return `<p class="muted">${emptyText}</p>`;
  return `<ul class="sets">${sets.map(s => `
    <li><a href="#set/${s.id}">${esc(s.name)}</a>
      ${s.is_public ? '<span class="tag">öffentlich</span>' : ''}
      <span class="muted small-text"> · ${formatDate(s.created_at)}</span></li>`).join('')}</ul>`;
}

async function viewLists() {
  const { data: pub, error: pubErr } = await db.from('lernsets')
    .select('*').eq('is_public', true).order('created_at');
  check(pubErr);

  let mineHTML = '';
  if (user) {
    const { data: mine, error } = await db.from('lernsets')
      .select('*').eq('user_id', user.id).order('created_at');
    check(error);
    mineHTML = `
    <section class="card">
      <h2>Meine Lernsets</h2>
      <form id="newSet" class="add-form">
        <label class="field"><span>Neues Lernset</span>
          <input name="name" required autocomplete="off" placeholder="z. B. Englisch Kapitel 3"></label>
        <button>Anlegen</button>
      </form>
      ${listHTML(mine, 'Noch keine eigenen Lernsets. Lege oben dein erstes an.')}
    </section>`;
  }

  const others = pub.filter(s => !user || s.user_id !== user.id);
  app.innerHTML = `
  ${streakHTML()}
  ${user ? '' : '<p class="muted intro">Wähle ein öffentliches Lernset zum Üben. Zum Anlegen eigener Lernsets kannst du dich unten anmelden.</p>'}
  ${mineHTML}
  <section class="card">
    <h2>Öffentliche Lernsets</h2>
    ${listHTML(others, 'Gerade gibt es keine öffentlichen Lernsets von anderen.')}
  </section>
  ${user ? '' : accountHTML()}`;

  const newSet = document.getElementById('newSet');
  if (newSet) {
    newSet.onsubmit = async e => {
      e.preventDefault();
      const name = new FormData(e.target).get('name').trim();
      const { data, error } = await db.from('lernsets').insert({ name }).select().single();
      if (error) return alert(error.message);
      location.hash = `#set/${data.id}`;
    };
  }
  if (!user) bindAccount();
}

// ---------- Lernset-Ansicht ----------
function addFormHTML() {
  return `
  <form id="addWord" class="add-form">
    <label class="field"><span>Deutsch</span>
      <input name="deutsch" required autocomplete="off" placeholder="z. B. Haus"></label>
    <label class="field"><span>Englisch <small>(mehrere mit / trennen)</small></span>
      <input name="englisch" required autocomplete="off" placeholder="z. B. house/home"></label>
    <button>Hinzufügen</button>
  </form>
  <p class="muted small-text">Nach dem Hinzufügen springt der Cursor wieder ins deutsche Feld, du kannst direkt weitertippen.</p>
  <details>
    <summary>Mehrere auf einmal einfügen</summary>
    <form id="bulk" class="stack">
      <textarea name="text" rows="6" placeholder="Eine Vokabel pro Zeile, z. B.&#10;Haus;house&#10;Hund;dog"></textarea>
      <div><button>Alle hinzufügen</button></div>
    </form>
  </details>`;
}

function settingsHTML(set) {
  return `
  <details class="card">
    <summary>Einstellungen des Lernsets</summary>
    <div class="stack">
      <label class="check"><input type="checkbox" id="pub" ${set.is_public ? 'checked' : ''}> Öffentlich: andere können es ansehen und kopieren</label>
      <div class="row">
        <button id="rename" class="secondary">Umbenennen</button>
        <button id="delset" class="danger">Lernset löschen</button>
      </div>
    </div>
  </details>`;
}

async function viewSet(id) {
  const { data: set, error } = await db.from('lernsets').select('*').eq('id', id).single();
  check(error);
  const { data: words, error: wErr } = await db.from('vokabeln')
    .select('*').eq('set_id', id).order('created_at');
  check(wErr);
  await loadVerlauf(words.map(w => w.id));

  const isOwner = !!user && set.user_id === user.id;
  const count = words.length;

  app.innerHTML = `
  <p><a href="#">← ${isOwner ? 'Meine Lernsets' : 'Alle Lernsets'}</a></p>
  <h2>${esc(set.name)} ${set.is_public ? '<span class="tag">öffentlich</span>' : ''}</h2>
  <p class="muted small-text">${count} ${count === 1 ? 'Vokabel' : 'Vokabeln'} · erstellt am ${formatDate(set.created_at)}</p>
  ${streakHTML()}

  <section class="card">
    <h3>Lernen</h3>
    ${count ? `
    <div class="modes">
      <a class="mode" href="#study/${id}/cards"><strong>Karteikarten</strong><span>Wort ansehen, umdrehen, selbst einschätzen</span></a>
      <a class="mode" href="#study/${id}/quiz"><strong>Abfragen</strong><span>Englische Übersetzung eintippen</span></a>
      <a class="mode" href="#study/${id}/match"><strong>Zuordnen</strong><span>Paare so schnell wie möglich finden</span></a>
      <a class="mode" href="#study/${id}/mix"><strong>Gemischt</strong><span>Karten und Abfragen, beide Richtungen durcheinander</span></a>
      <a class="mode" href="#study/${id}/test"><strong>Test</strong><span>20 zufällige Wörter, Ergebnis in Grün, Gelb, Rot</span></a>
    </div>` : '<p class="muted">Füge unten zuerst Vokabeln hinzu, dann kannst du lernen.</p>'}
    ${user && !isOwner ? '<div class="row"><button id="copy" class="secondary">In meine Lernsets kopieren</button></div>' : ''}
  </section>

  ${count ? progressCardHTML(words) : ''}

  <section class="card">
    <div class="list-head">
      <h3>Vokabeln${count ? ` (${count})` : ''}</h3>
      ${count ? '<input type="search" id="filter" class="search" placeholder="Suchen …" aria-label="Vokabeln durchsuchen">' : ''}
    </div>
    ${isOwner ? addFormHTML() : ''}
    ${count ? `
    <table>
      ${words.map(w => `
      <tr data-row="${esc(normalize(w.deutsch + ' ' + w.englisch))}">
        <td>${esc(w.deutsch)}</td>
        <td>${esc(w.englisch)}</td>
        <td>${verlaufCell(w)}</td>
        <td>${isOwner ? `<button class="danger small" data-del="${w.id}" aria-label="Vokabel löschen">✕</button>` : ''}</td>
      </tr>`).join('')}
    </table>` : ''}
  </section>

  ${isOwner ? settingsHTML(set) : ''}`;

  if (isOwner) {
    document.getElementById('pub').onchange = async e => {
      const { error: uErr } = await db.from('lernsets').update({ is_public: e.target.checked }).eq('id', id);
      if (uErr) alert(uErr.message); else route();
    };
    document.getElementById('rename').onclick = async () => {
      const name = prompt('Neuer Name:', set.name);
      if (!name || !name.trim()) return;
      const { error: rErr } = await db.from('lernsets').update({ name: name.trim() }).eq('id', id);
      if (rErr) alert(rErr.message); else route();
    };
    document.getElementById('delset').onclick = async () => {
      if (!confirm(`„${set.name}“ wirklich löschen? Alle Vokabeln gehen verloren.`)) return;
      const { error: dErr } = await db.from('lernsets').delete().eq('id', id);
      if (dErr) alert(dErr.message); else location.hash = '';
    };
    document.getElementById('addWord').onsubmit = async e => {
      e.preventDefault();
      const f = new FormData(e.target);
      const { error: aErr } = await db.from('vokabeln').insert({
        set_id: id,
        deutsch: f.get('deutsch').trim(),
        englisch: f.get('englisch').trim(),
      });
      if (aErr) return alert(aErr.message);
      await route();
      document.querySelector('#addWord [name=deutsch]')?.focus();
    };
    document.getElementById('bulk').onsubmit = async e => {
      e.preventDefault();
      const rows = new FormData(e.target).get('text').split('\n')
        .map(line => line.split(';').map(x => x.trim()))
        .filter(([d, en]) => d && en)
        .map(([deutsch, englisch]) => ({ set_id: id, deutsch, englisch }));
      if (!rows.length) return alert('Keine gültigen Zeilen gefunden. Format: deutsch;englisch');
      const { error: bErr } = await db.from('vokabeln').insert(rows);
      if (bErr) alert(bErr.message); else route();
    };
    app.querySelectorAll('[data-del]').forEach(btn => {
      btn.onclick = async () => {
        const { error: dErr } = await db.from('vokabeln').delete().eq('id', btn.dataset.del);
        if (dErr) alert(dErr.message); else route();
      };
    });
  }

  if (user && !isOwner) {
    document.getElementById('copy').onclick = async () => {
      const { data: copy, error: cErr } = await db.from('lernsets')
        .insert({ name: set.name }).select().single();
      if (cErr) return alert(cErr.message);
      if (words.length) {
        const { error: vErr } = await db.from('vokabeln').insert(
          words.map(w => ({ set_id: copy.id, deutsch: w.deutsch, englisch: w.englisch }))
        );
        if (vErr) return alert(vErr.message);
      }
      location.hash = `#set/${copy.id}`;
    };
  }

  const filter = document.getElementById('filter');
  if (filter) {
    filter.oninput = () => {
      const q = normalize(filter.value);
      app.querySelectorAll('tr[data-row]').forEach(tr => {
        tr.hidden = !!q && !tr.dataset.row.includes(q);
      });
    };
  }
}

// ---------- Lernmodi ----------
function speakBtn() {
  return '<button type="button" id="speak" class="secondary small">Aussprache</button>';
}
function speakRowHTML() {
  return `<div class="row" style="justify-content:center">${speakBtn()}</div>`;
}
function bindSpeak(container, text) {
  const btn = container.querySelector('#speak');
  if (btn) btn.onclick = () => speak(text);
}
// Spricht englisch über die Sprachausgabe des Browsers. Bei „Hand/hand“ nur den ersten Teil.
function speak(text) {
  if (!('speechSynthesis' in window)) return alert('Dein Browser unterstützt keine Sprachausgabe.');
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text.split('/')[0].trim());
  u.lang = 'en-US';
  u.rate = 0.9;
  speechSynthesis.speak(u);
}

async function viewStudy(id, mode) {
  const { data: set, error } = await db.from('lernsets').select('name').eq('id', id).single();
  check(error);
  const { data: words, error: wErr } = await db.from('vokabeln')
    .select('*').eq('set_id', id).order('created_at');
  check(wErr);
  await loadVerlauf(words.map(w => w.id));

  app.innerHTML = `<p><a href="#set/${id}">← Zurück zu „${esc(set.name)}“</a></p>`;
  if (!words.length) {
    app.insertAdjacentHTML('beforeend', '<p class="muted">Dieses Lernset hat noch keine Vokabeln.</p>');
    return;
  }
  const box = document.createElement('div');
  app.appendChild(box);

  if (mode === 'cards') cardsMode(words, id, box);
  else if (mode === 'quiz') quizMode(words, id, box);
  else if (mode === 'match') matchMode(words, id, box);
  else if (mode === 'test') testMode(words, id, box);
  else if (mode === 'mix') mixMode(words, id, box);
  else box.innerHTML = '<p class="muted">Unbekannter Modus.</p>';
}

// Karteikarten: Deutsch vorne. Tastatur: Leertaste/Enter umdrehen, G = gewusst, N = nochmal
function cardsMode(words, setId, box) {
  let queue = shuffle([...words]);
  let repeatList = [];
  let i = 0;
  let known = 0;
  let firstRound = true;

  function show() {
    document.onkeydown = null;
    if (i >= queue.length) {
      if (repeatList.length) {
        queue = shuffle(repeatList);
        repeatList = [];
        i = 0;
        firstRound = false;
        return show();
      }
      box.innerHTML = `
        <section class="card center">
          <h2>Fertig!</h2>
          <p>${known} von ${words.length} im ersten Durchgang gewusst.</p>
          <div class="row" style="justify-content:center"><button id="restart">Nochmal von vorne</button></div>
        </section>`;
      box.querySelector('#restart').onclick = () => cardsMode(words, setId, box);
      return;
    }

    const w = queue[i];
    box.innerHTML = `
      <section class="card center">
        <div class="progress">${i + 1} / ${queue.length}</div>
        <div class="face" id="face">${esc(w.deutsch)}</div>
        <div class="row" id="actions" style="justify-content:center"><button id="flip">Umdrehen</button></div>
        <p class="hint">Leertaste oder Enter zum Umdrehen</p>
      </section>`;

    const flip = () => {
      document.onkeydown = null;
      box.querySelector('#face').innerHTML =
        `${esc(w.deutsch)}<div class="answer">${esc(w.englisch)}</div>`;
      box.querySelector('#actions').innerHTML = `
        ${speakBtn()}
        <button id="again" class="secondary">Nochmal</button>
        <button id="know">Gewusst</button>`;
      box.querySelector('.hint').textContent = 'N = nochmal · G = gewusst';
      bindSpeak(box, w.englisch);

      const again = () => { recordResult(w, false); repeatList.push(w); i++; show(); };
      const know = () => { recordResult(w, true); if (firstRound) known++; i++; show(); };
      box.querySelector('#again').onclick = again;
      box.querySelector('#know').onclick = know;
      document.onkeydown = e => {
        if (e.key === 'g' || e.key === 'G') know();
        else if (e.key === 'n' || e.key === 'N') again();
      };
    };

    box.querySelector('#flip').onclick = flip;
    document.onkeydown = e => {
      if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); flip(); }
    };
  }
  show();
}

// Abfrage: Deutsch wird gezeigt, du tippst die englische Übersetzung
function quizMode(words, setId, box) {
  let queue = shuffle([...words]);
  let wrong = [];
  let i = 0;
  let correct = 0;
  const attempted = new Set();
  let answered = false;

  function show() {
    answered = false;
    if (i >= queue.length) {
      if (wrong.length) {
        queue = shuffle(wrong);
        wrong = [];
        i = 0;
        return show();
      }
      box.innerHTML = `
        <section class="card center">
          <h2>Fertig!</h2>
          <p>${correct} von ${words.length} auf Anhieb richtig.</p>
          <div class="row" style="justify-content:center"><button id="restart">Nochmal von vorne</button></div>
        </section>`;
      box.querySelector('#restart').onclick = () => quizMode(words, setId, box);
      return;
    }

    const w = queue[i];
    box.innerHTML = `
      <section class="card center">
        <div class="progress">${i + 1} / ${queue.length}</div>
        <div class="face">${esc(w.deutsch)}</div>
        <form id="answer" class="row" style="justify-content:center">
          <input id="ans" autocomplete="off" placeholder="Englische Übersetzung" required aria-label="Englische Übersetzung">
          <button id="submitBtn">Prüfen</button>
        </form>
        <div id="feedback"></div>
      </section>`;

    const input = box.querySelector('#ans');
    const submitBtn = box.querySelector('#submitBtn');
    input.focus();

    box.querySelector('#answer').onsubmit = e => {
      e.preventDefault();
      if (answered) { i++; return show(); }
      answered = true;

      const ok = isCorrect(input.value, w.englisch);
      recordResult(w, ok);
      if (!attempted.has(w.id)) {
        attempted.add(w.id);
        if (ok) correct++;
      }
      if (!ok) wrong.push(w);

      input.disabled = true;
      const fb = box.querySelector('#feedback');
      fb.innerHTML = ok
        ? '<p class="ok">✔ Richtig</p>'
        : `<p class="bad">✘ Richtig wäre: <strong>${esc(w.englisch)}</strong></p>`;
      fb.insertAdjacentHTML('beforeend', speakRowHTML());
      bindSpeak(fb, w.englisch);

      submitBtn.textContent = 'Weiter';
      submitBtn.focus();
    };
  }
  show();
}

// Zuordnen: Deutsch und Englisch so schnell wie möglich paarweise anklicken
function matchMode(words, setId, box) {
  const round = shuffle([...words]).slice(0, 10);
  const left = shuffle([...round]);
  const right = shuffle([...round]);
  const bestKey = `best-match-${setId}-${round.length}`;
  const best = JSON.parse(localStorage.getItem(bestKey) || 'null');

  let pick = { l: null, r: null };
  let matched = 0;
  let errors = 0;
  let combo = 0;
  let bestCombo = 0;
  let startTime = null;
  let timerId = null;
  let busy = false;
  let finished = false;

  const fmt = ms => (ms / 1000).toFixed(1).replace('.', ',') + ' s';
  const elapsed = () => (startTime ? Date.now() - startTime : 0);
  const tile = (id, side, text) =>
    `<button class="tile" data-id="${id}" data-side="${side}">${esc(text)}</button>`;

  box.innerHTML = `
    <section class="card">
      <div class="row match-stats">
        <span>Zeit <b id="time">0,0 s</b></span>
        <span>Paare <b id="pairs">0 / ${round.length}</b></span>
        <span>Fehler <b id="err">0</b></span>
        <span>Serie <b id="combo">0</b></span>
      </div>
      <div class="match-grid">
        <div class="col">${left.map(w => tile(w.id, 'l', w.deutsch)).join('')}</div>
        <div class="col">${right.map(w => tile(w.id, 'r', w.englisch)).join('')}</div>
      </div>
      <p class="best">${best ? `Beste Zeit: ${fmt(best.ms)}` : 'Noch keine Bestzeit für dieses Set'}</p>
    </section>`;

  function renderStats() {
    box.querySelector('#err').textContent = errors;
    box.querySelector('#combo').textContent = combo;
    box.querySelector('#pairs').textContent = `${matched} / ${round.length}`;
  }

  function tick() {
    if (!box.isConnected) { clearInterval(timerId); return; }
    box.querySelector('#time').textContent = fmt(elapsed());
  }

  function judge() {
    const l = pick.l;
    const r = pick.r;
    if (l.dataset.id === r.dataset.id) {
      matched++;
      combo++;
      bestCombo = Math.max(bestCombo, combo);
      [l, r].forEach(t => {
        t.classList.remove('sel');
        t.classList.add('done');
        t.disabled = true;
      });
      pick = { l: null, r: null };
      renderStats();
      if (matched === round.length) finish();
    } else {
      errors++;
      combo = 0;
      busy = true;
      [l, r].forEach(t => {
        t.classList.remove('sel');
        t.classList.add('wrong');
      });
      renderStats();
      setTimeout(() => {
        [l, r].forEach(t => t.classList.remove('wrong'));
        pick = { l: null, r: null };
        busy = false;
      }, 600);
    }
  }

  function finish() {
    finished = true;
    clearInterval(timerId);
    const ms = elapsed();
    const isNew = !best || ms < best.ms;
    if (isNew) localStorage.setItem(bestKey, JSON.stringify({ ms, errors }));
    const bestLine = isNew ? '<span class="new">Neue Bestzeit!</span>' : `Beste Zeit: ${fmt(best.ms)}`;

    box.innerHTML = `
      <section class="card center">
        <h2>Geschafft!</h2>
        <p>Zeit <b>${fmt(ms)}</b> · Fehler <b>${errors}</b> · Beste Serie <b>${bestCombo}</b></p>
        <p class="best">${bestLine}</p>
        <div class="row" style="justify-content:center">
          <button id="again">Neue Runde</button>
          <button id="back" class="secondary">Zurück zum Set</button>
        </div>
      </section>`;
    box.querySelector('#again').onclick = () => matchMode(words, setId, box);
    box.querySelector('#back').onclick = () => { location.hash = `#set/${setId}`; };
  }

  box.querySelector('.match-grid').onclick = e => {
    const t = e.target.closest('.tile');
    if (!t || busy || finished || t.disabled) return;
    if (!startTime) {
      startTime = Date.now();
      timerId = setInterval(tick, 100);
    }
    const side = t.dataset.side;
    if (pick[side]) pick[side].classList.remove('sel');
    pick[side] = t;
    t.classList.add('sel');
    if (pick.l && pick.r) judge();
  };
}

// ---------- Auswertung für den Test ----------
// Tippfehler-Abstand: Anzahl der Fehler (Buchstabe falsch, fehlt, zu viel
// oder zwei nebeneinanderliegende Buchstaben vertauscht)
function tippfehlerAbstand(a, b) {
  const d = [];
  for (let i = 0; i <= a.length; i++) d[i] = [i];
  for (let j = 0; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
  }
  return d[a.length][b.length];
}

// grün: richtig · gelb: nur ein Tippfehler (ab 4 Buchstaben) · rot: falsch
function judgeStatus(input, answer) {
  if (isCorrect(input, answer)) return 'gruen';
  const given = normalize(input);
  const close = answer.split('/').map(normalize)
    .some(a => a.length >= 4 && tippfehlerAbstand(given, a) <= 1);
  return close ? 'gelb' : 'rot';
}

// Test: 20 zufällige Vokabeln, Ergebnis in grün, gelb, rot
function testMode(pool, setId, box) {
  const picked = shuffle([...pool]).slice(0, 20);
  const results = [];
  let i = 0;

  function show() {
    if (i >= picked.length) return finishTest();
    const w = picked[i];
    box.innerHTML = `
      <section class="card center">
        <div class="progress">Test ${i + 1} / ${picked.length}</div>
        <div class="face">${esc(w.deutsch)}</div>
        <form id="answer" class="row" style="justify-content:center">
          <input id="ans" autocomplete="off" placeholder="Englische Übersetzung" required aria-label="Englische Übersetzung">
          <button id="submitBtn">Prüfen</button>
        </form>
        <div id="feedback"></div>
      </section>`;

    const input = box.querySelector('#ans');
    const submitBtn = box.querySelector('#submitBtn');
    let answered = false;
    input.focus();

    box.querySelector('#answer').onsubmit = e => {
      e.preventDefault();
      if (answered) { i++; return show(); }
      answered = true;

      const status = judgeStatus(input.value, w.englisch);
      results.push({ w, status });
      recordResult(w, status === 'gruen');
      input.disabled = true;

      const text = status === 'gruen'
        ? '<p class="ok">✔ Richtig</p>'
        : status === 'gelb'
          ? `<p class="warn">Fast richtig, nur ein Tippfehler. Richtig: <strong>${esc(w.englisch)}</strong></p>`
          : `<p class="bad">✘ Richtig wäre: <strong>${esc(w.englisch)}</strong></p>`;
      const fb = box.querySelector('#feedback');
      fb.innerHTML = text + speakRowHTML();
      bindSpeak(fb, w.englisch);

      submitBtn.textContent = 'Weiter';
      submitBtn.focus();
    };
  }

  function finishTest() {
    const groups = { rot: [], gelb: [], gruen: [] };
    results.forEach(r => groups[r.status].push(r.w));
    const retry = [...groups.rot, ...groups.gelb];

    const section = (key, title) => groups[key].length
      ? `<h3 class="${key}">${title} (${groups[key].length})</h3>
         <ul class="plain">${groups[key].map(w => `<li>${esc(w.deutsch)} – ${esc(w.englisch)}</li>`).join('')}</ul>`
      : '';

    box.innerHTML = `
      <section class="card">
        <h2>Ergebnis</h2>
        <div class="result-grid">
          <div class="result gruen"><div class="num">${groups.gruen.length}</div>grün · gekonnt</div>
          <div class="result gelb"><div class="num">${groups.gelb.length}</div>gelb · unsicher</div>
          <div class="result rot"><div class="num">${groups.rot.length}</div>rot · nicht gekonnt</div>
        </div>
        ${section('rot', 'Rot: nicht gekonnt')}
        ${section('gelb', 'Gelb: unsicher')}
        ${section('gruen', 'Grün: gekonnt')}
        ${!user ? '<p class="muted small-text">Dein Ergebnis wird auf diesem Gerät gespeichert.</p>' : ''}
        <div class="row">
          <button id="retry" ${retry.length ? '' : 'disabled'}>Nur rote und gelbe wiederholen</button>
          <button id="newtest" class="secondary">Neuer Test</button>
          <button id="back" class="secondary">Zurück zum Set</button>
        </div>
      </section>`;

    box.querySelector('#retry').onclick = () => testMode(retry, setId, box);
    box.querySelector('#newtest').onclick = () => testMode(pool, setId, box);
    box.querySelector('#back').onclick = () => { location.hash = `#set/${setId}`; };
  }

  show();
}

// Gemischt: Karteikarten und Abfragen, beide Richtungen, zufällige Reihenfolge.
// Falsche Antworten kommen am Ende der Runde noch einmal.
function mixMode(words, setId, box) {
  const plan = w => ({
    w,
    typ: Math.random() < 0.5 ? 'karte' : 'tippen',
    richtung: Math.random() < 0.5 ? 'de' : 'en', // de: Deutsch zeigen, en: Englisch zeigen
  });
  let queue = shuffle(words.map(plan));
  let wrong = [];
  let i = 0;
  let correct = 0;
  const attempted = new Set();

  // Erste Antwort zählt für die Anzeige, falsche kommen in die Wiederholung
  function score(item, ok) {
    if (!attempted.has(item.w.id)) {
      attempted.add(item.w.id);
      if (ok) correct++;
    }
    if (!ok) wrong.push(item);
  }

  function show() {
    document.onkeydown = null;
    if (i >= queue.length) {
      if (wrong.length) {
        queue = shuffle(wrong);
        wrong = [];
        i = 0;
        return show();
      }
      box.innerHTML = `
        <section class="card center">
          <h2>Fertig!</h2>
          <p>${correct} von ${words.length} auf Anhieb richtig.</p>
          <div class="row" style="justify-content:center"><button id="restart">Nochmal gemischt</button></div>
        </section>`;
      box.querySelector('#restart').onclick = () => mixMode(words, setId, box);
      return;
    }

    const item = queue[i];
    const { w, typ, richtung } = item;
    const frage = richtung === 'de' ? w.deutsch : w.englisch;
    const antwort = richtung === 'de' ? w.englisch : w.deutsch;
    const label = `${typ === 'karte' ? 'Karteikarte' : 'Abfrage'} · ${richtung === 'de' ? 'Deutsch → Englisch' : 'Englisch → Deutsch'}`;
    const kopf = `<div class="progress">${i + 1} / ${queue.length} · ${label}</div>`;

    if (typ === 'karte') {
      box.innerHTML = `
        <section class="card center">
          ${kopf}
          <div class="face" id="face">${esc(frage)}</div>
          <div class="row" id="actions" style="justify-content:center"><button id="flip">Umdrehen</button></div>
          <p class="hint">Leertaste oder Enter zum Umdrehen</p>
        </section>`;

      const flip = () => {
        document.onkeydown = null;
        box.querySelector('#face').innerHTML = `${esc(frage)}<div class="answer">${esc(antwort)}</div>`;
        box.querySelector('#actions').innerHTML = `
          ${speakBtn()}
          <button id="again" class="secondary">Nochmal</button>
          <button id="know">Gewusst</button>`;
        box.querySelector('.hint').textContent = 'N = nochmal · G = gewusst';
        bindSpeak(box, w.englisch);

        const know = () => { recordResult(w, true); score(item, true); i++; show(); };
        const again = () => { recordResult(w, false); score(item, false); i++; show(); };
        box.querySelector('#know').onclick = know;
        box.querySelector('#again').onclick = again;
        document.onkeydown = e => {
          if (e.key === 'g' || e.key === 'G') know();
          else if (e.key === 'n' || e.key === 'N') again();
        };
      };
      box.querySelector('#flip').onclick = flip;
      document.onkeydown = e => {
        if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); flip(); }
      };
      return;
    }

    // Abfrage
    box.innerHTML = `
      <section class="card center">
        ${kopf}
        <div class="face">${esc(frage)}</div>
        <form id="answer" class="row" style="justify-content:center">
          <input id="ans" autocomplete="off" required aria-label="Übersetzung"
            placeholder="${richtung === 'de' ? 'Englische Übersetzung' : 'Deutsche Übersetzung'}">
          <button id="submitBtn">Prüfen</button>
        </form>
        <div id="feedback"></div>
      </section>`;

    const input = box.querySelector('#ans');
    const submitBtn = box.querySelector('#submitBtn');
    let answered = false;
    input.focus();

    box.querySelector('#answer').onsubmit = e => {
      e.preventDefault();
      if (answered) { i++; return show(); }
      answered = true;

      const ok = isCorrect(input.value, antwort);
      recordResult(w, ok);
      score(item, ok);
      input.disabled = true;

      const fb = box.querySelector('#feedback');
      fb.innerHTML = (ok
        ? '<p class="ok">✔ Richtig</p>'
        : `<p class="bad">✘ Richtig wäre: <strong>${esc(antwort)}</strong></p>`) + speakRowHTML();
      bindSpeak(fb, w.englisch);

      submitBtn.textContent = 'Weiter';
      submitBtn.focus();
    };
  }
  show();
}

init();
