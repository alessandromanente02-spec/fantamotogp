/* FantaMotoGP 2026 — app (vanilla JS, nessuna build). */
"use strict";

const view = document.getElementById("view");
/* S.base = cartella dei dati della lega corrente ("data/leghe/<id>/"), oppure "data/"
   (risultati di piloti e team senza giocatori) per chi non e' in nessuna lega.
   S.leghe = le mie leghe (le_mie_leghe), S.io = il mio account (chi_sono). */
const S = { league: null, standings: null, season: null, config: null, rounds: {}, chart: null, timer: null,
  base: "data/", leghe: null, io: null, profili: null, nomeId: null, riepilogo: null };

/* ------------------------------------------------------------------ util */
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const NF = new Intl.NumberFormat("it-IT", { maximumFractionDigits: 2 });
const fmt = (n) => NF.format(n ?? 0).replace("-", "−");
const fmtS = (n) => (n > 0 ? "+" : "") + fmt(n);
const sign = (n) => (n > 0 ? "plus" : n < 0 ? "minus" : "");
const abbr = (nome) => {
  const p = String(nome || "").split(" ");
  return p.length < 2 ? nome : p[0][0] + ". " + p.slice(1).join(" ");
};
const lsGet = (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
const lsSet = (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch {} };

const dayDate = (iso) => { const [y, m, d] = iso.split("-").map(Number); return new Date(y, m - 1, d); };
const fDate = (d, opt = { day: "numeric", month: "short" }) => d.toLocaleDateString("it-IT", opt);
const fDateTime = (d) => d.toLocaleString("it-IT", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

async function getJSON(path) {
  const r = await fetch(path, { cache: "no-cache" });
  if (!r.ok) throw new Error(path + ": " + r.status);
  return r.json();
}
async function getRound(n) {
  if (!S.rounds[n]) S.rounds[n] = await getJSON(`${S.base}rounds/${String(n).padStart(2, "0")}.json`);
  return S.rounds[n];
}

/* ------------------------------------------------------------- leghe */
// lega corrente: fm_lega nel telefono (resta tra un'apertura e l'altra)
const legaCorrente = () => (S.leghe || []).find((l) => l.lega_id === lsGet("fm_lega")) || null;

// dati della lega corrente (o quelli senza giocatori). Una lega appena creata non
// ha ancora i suoi file (arrivano col prossimo aggiornamento dei risultati): intanto
// valgono i dati comuni, con i membri presi da Supabase.
async function caricaDati() {
  let L = legaCorrente();
  if (!L && S.leghe?.length) { lsSet("fm_lega", S.leghe[0].lega_id); L = S.leghe[0]; }
  const file = (base) => Promise.all(["league", "standings", "season"].map((f) => getJSON(`${base}${f}.json`)));
  let dati = null, base = "data/";
  if (L) {
    try { dati = await file(`data/leghe/${L.lega_id}/`); base = `data/leghe/${L.lega_id}/`; } catch { dati = null; }
  }
  if (!dati) dati = await file("data/");
  [S.league, S.standings, S.season] = dati;
  S.base = base;
  S.rounds = {};
  S.riepilogo = null;
  if (L) {
    // chi e' entrato dopo l'ultimo aggiornamento compare subito
    const ids = new Set(S.league.giocatori.map((g) => g.id));
    S.league.giocatori = S.league.giocatori.concat(
      L.membri.filter((m) => !ids.has(m.player_id)).map((m) => ({ id: m.player_id, nome: m.nome })));
  }
}

/* formule delle leghe (stesse regole di formule.py e leghe.sql): fino a 7 giocatori
   quella standard; da 8 a 11 una di queste, scelta dall'admin prima dell'asta.
   In tutte il team e' di un solo giocatore. */
const SOGLIA_FORMULA = 7;
const FORMULE = {
  A: { titolo: "2 piloti + team, senza riserva",
    testo: "Ogni pilota è di un solo giocatore. La formazione è automatica: non si invia niente. Chi salta la gara tiene i punti già fatti nel weekend." },
  B: { titolo: "3 piloti + team, massimo 2 proprietari",
    testo: "Lo stesso pilota può essere di 2 giocatori al massimo. La formazione si invia per ogni GP, con la riserva." },
  C: { titolo: "3 piloti + team, senza limiti",
    testo: "Lo stesso pilota può essere di più giocatori, senza limite. La formazione si invia per ogni GP, con la riserva." },
};
const formulaDi = (L) => (L && FORMULE[L.formula] ? L.formula : "standard");
const formazioneAuto = (L) => formulaDi(L) === "A";
const formulaHTML = (k) => `<span class="formula-k">${k}</span>
  <span class="grow"><b>${esc(FORMULE[k].titolo)}</b><small>${esc(FORMULE[k].testo)}</small></span>`;

async function setLega(id, dove) {
  lsSet("fm_lega", id);
  await caricaDati();
  if (dove && location.hash !== dove) location.hash = dove;   // hashchange -> route()
  else await route();
}

// le mie leghe da Supabase (+ nickname e foto dei membri). true se qualcosa e' cambiato
async function caricaLeghe() {
  const a = authGet();
  if (!a || !sbOK()) return false;
  try {
    const r = await rpc("le_mie_leghe", { p_player: a.id, p_pin: a.pin });
    if (!r.ok) {
      if (/scadut|errat/i.test(r.errore || "")) { authSet(null); return true; }
      return false;
    }
    const prima = JSON.stringify(S.leghe);
    S.leghe = r.leghe;
    lsSet("fm_leghe", r.leghe);
    aggiornaProfili();
    return JSON.stringify(S.leghe) !== prima;
  } catch { return false; }
}

// nickname e foto: dai membri delle mie leghe + il mio account. Indicizzati per
// player_id; nomeId porta dal nome (unico in tutta l'app) all'id.
function aggiornaProfili() {
  const p = {}, n = {};
  for (const l of S.leghe || []) for (const m of l.membri) {
    p[m.player_id] = { nickname: m.nickname, foto: m.foto };
    n[m.nome] = m.player_id;
  }
  if (S.io) { p[S.io.player_id] = { nickname: S.io.nickname, foto: S.io.foto }; n[S.io.nome] = S.io.player_id; }
  S.profili = p;
  S.nomeId = n;
  iconaProfilo();
}

const TEAM_COLORS = {
  "Ducati Lenovo": "#e10600", "Gresini": "#5fb0f0", "VR46": "#f5c400", "Pramac": "#9b5de5",
  "Aprilia Racing": "#8a94a6", "Trackhouse": "#2563eb", "KTM Factory": "#f97316",
  "Tech3": "#14b8a6", "Honda HRC": "#f43f5e", "LCR Honda": "#22a55b", "Yamaha Factory": "#4f46e5",
};
const teamColor = (t) => TEAM_COLORS[t] || "#8d95a8";
const PLAYER_COLORS = ["#e10600", "#2f7cf6", "#e8b100", "#16a34a", "#9b5de5", "#f97316", "#0d9488",
  "#ec4899", "#64748b", "#84cc16", "#06b6d4"];      // fino a 11 giocatori
const playerColor = (nome) => {
  const i = (S.league?.giocatori || []).findIndex((g) => g.nome === nome);
  return PLAYER_COLORS[(i < 0 ? 0 : i) % PLAYER_COLORS.length];
};
const riderInfo = (nome) => (S.league?.piloti || []).find((p) => p.nome === nome) || {};
/* accesso: fm_auth = {id, pin, nome}, dove "pin" e' il gettone di sessione "t:..."
   dato da accedi_utente()/registrati() e "nome" il nome utente. "Ricordami" ->
   localStorage, altrimenti sessionStorage (sparisce chiudendo l'app). */
const authGet = () => {
  const a = lsGet("fm_auth");
  if (a) return a;
  try { return JSON.parse(sessionStorage.getItem("fm_auth")); } catch { return null; }
};
const authRicordato = () => !!lsGet("fm_auth");
function authSet(a, ricorda = true) {
  lsSet("fm_auth", null);
  try { sessionStorage.removeItem("fm_auth"); } catch {}
  if (!a) {
    S.profili = S.nomeId = S.leghe = S.io = null;
    lsSet("fm_profili", null);
    lsSet("fm_leghe", null);
    iconaProfilo();
    return;
  }
  if (ricorda) lsSet("fm_auth", a);
  else try { sessionStorage.setItem("fm_auth", JSON.stringify(a)); } catch {}
}
// il mio account: {id, nome} (nome = nome utente, uguale al nome nei dati delle leghe)
const utente = () => {
  const a = authGet();
  if (!a) return null;
  const nome = a.nome || S.io?.nome || (S.league?.giocatori || []).find((g) => g.id === a.id)?.nome;
  return { id: a.id, nome: nome || a.id };
};
const me = () => utente()?.nome || null;
/* nickname e foto (tabella profili): solo per chi ha fatto l'accesso, altrimenti
   si vedono i nomi utente. I dati restano agganciati al nome vero. */
const profiloDi = (nome) => {
  if (!S.profili) return null;
  const id = S.nomeId?.[nome] || (S.league?.giocatori || []).find((x) => x.nome === nome)?.id;
  return id ? S.profili[id] || null : null;
};
const nick = (nome) => profiloDi(nome)?.nickname || nome;
const mini = (nome) => {
  const f = profiloDi(nome)?.foto;
  return f ? `<img class="pfp" src="${esc(f)}" alt="">` : "";
};
const avatarHTML = (nome, stile = "") => {
  const f = profiloDi(nome)?.foto;
  return f ? `<img class="avatar" src="${esc(f)}" alt="" style="${stile}">`
           : `<div class="avatar" style="background:${playerColor(nome)};${stile}">${esc(nick(nome)[0])}</div>`;
};

const medal = (pos, extra = "") => `<span class="medal ${pos <= 3 ? "p" + pos : ""} ${extra}">${pos}</span>`;
const teamChip = (t) => t ? `<span class="chip"><span class="team-dot" style="background:${teamColor(t)}"></span>${esc(t)}</span>` : "";
const ownerChip = (o) => Array.isArray(o)      // piu' proprietari (formule B e C)
  ? o.slice(0, 3).map(ownerChip).join(" ") + (o.length > 3 ? ` <span class="chip">+${o.length - 3}</span>` : "")
  : o
  ? `<span class="chip" style="color:${playerColor(o)}">● ${esc(nick(o))}</span>`
  : `<span class="chip">libero</span>`;
const racenum = (n) => n != null ? `<span class="racenum">${esc(n)}</span>` : "";
const CHEV = `<svg class="chev" viewBox="0 0 24 24"><path d="M6 9l6 6 6-6"/></svg>`;
const SKULL = "💀";
// bandiere del box del GP in Home (site/flags/xx.svg, da flag-icons, licenza MIT):
// se il calendario aggiunge un paese, va aggiunto qui e scaricata la sua bandiera
const FLAG_CODES = {
  "Australia": "au", "Austria": "at", "Brasile": "br", "Francia": "fr", "Germania": "de",
  "Giappone": "jp", "Indonesia": "id", "Italia": "it", "Malesia": "my", "Paesi Bassi": "nl",
  "Portogallo": "pt", "Qatar": "qa", "Regno Unito": "gb", "Rep. Ceca": "cz", "San Marino": "sm",
  "Spagna": "es", "Thailandia": "th", "USA": "us", "Ungheria": "hu",
};
// bandiera "al vento" ma ferma: un'onda (sinusoide obliqua, piu' ampia verso il
// lato libero) sposta la stoffa (feDisplacementMap) e la stessa onda, sfasata,
// disegna luci e ombre delle pieghe. Tutto calcolato: sempre uguale, niente rumore.
const FLAG_WAVE = (() => {
  const N = 48, mappa = [], pieghe = [];
  for (let i = 0; i <= N; i++) {
    const t = i / N, fase = 2 * Math.PI * (1.75 * t + 0.08), amp = 0.35 + 0.65 * t;
    const off = (t * 100).toFixed(1) + "%";
    const g = Math.round(255 * (0.5 + 0.42 * amp * Math.sin(fase)));
    const r = Math.round(255 * (0.5 + 0.18 * amp * Math.cos(fase)));
    mappa.push(`<stop offset='${off}' stop-color='rgb(${r},${g},128)'/>`);
    const luce = -Math.cos(fase) * amp;          // pendenza dell'onda: verso la luce o in ombra
    pieghe.push(`<stop offset="${off}" stop-color="${luce > 0 ? "#fff" : "#000"}" stop-opacity="${(luce > 0 ? 0.24 : 0.34) * Math.abs(luce)}"/>`);
  }
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='480' height='320'><linearGradient id='g' x1='0' y1='0' x2='1' y2='.35'>${
    mappa.join("")}</linearGradient><rect width='480' height='320' fill='url(#g)'/></svg>`;
  return { mappa: "data:image/svg+xml," + encodeURIComponent(svg), pieghe: pieghe.join("") };
})();
const heroFlag = (paese) => {
  const code = FLAG_CODES[paese];
  return code ? `<svg class="hero-flag" viewBox="0 0 400 240" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
    <defs>
      <filter id="vento" filterUnits="userSpaceOnUse" x="-40" y="-40" width="480" height="320" color-interpolation-filters="sRGB">
        <feImage href="${FLAG_WAVE.mappa}" x="-40" y="-40" width="480" height="320" preserveAspectRatio="none" result="onda"/>
        <feDisplacementMap in="SourceGraphic" in2="onda" scale="44" xChannelSelector="R" yChannelSelector="G"/>
        <feGaussianBlur stdDeviation="0.5"/><!-- ammorbidisce i bordi seghettati dello spostamento -->
      </filter>
      <linearGradient id="pieghe" x1="0" y1="0" x2="1" y2=".35">${FLAG_WAVE.pieghe}</linearGradient>
    </defs>
    <image href="flags/${code}.svg" x="-40" y="-40" width="480" height="320" preserveAspectRatio="xMidYMid slice" filter="url(#vento)"/>
    <rect x="-40" y="-40" width="480" height="320" fill="url(#pieghe)"/>
  </svg>` : "";
};
const ANNULLATA = "Contano prove, qualifiche e Sprint; i team prendono classifica e premi della Sprint.";

/* -------------------------------------------------------- calendario */
function nextRaces() {
  const now = new Date();
  const oggi = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const cal = S.league.calendario;
  // GP "attuale": il primo non ancora importato la cui gara non e' passata da piu' di 2 giorni
  const current = cal.find((c) => !c.importato && dayDate(c.data) >= new Date(oggi - 2 * 864e5));
  // GP per cui si schiera: il primo con deadline futura
  const lineup = cal.find((c) => c.deadline && new Date(c.deadline) > now);
  return { current, lineup };
}

function countdownHTML(target) {
  let ms = Math.max(0, new Date(target) - new Date());
  const d = Math.floor(ms / 864e5); ms -= d * 864e5;
  const h = Math.floor(ms / 36e5); ms -= h * 36e5;
  const m = Math.floor(ms / 6e4);
  const s = Math.floor((ms - m * 6e4) / 1000);
  const cell = (v, l) => `<div><b class="num">${String(v).padStart(2, "0")}</b><span>${l}</span></div>`;
  return (d ? cell(d, "giorni") : "") + cell(h, "ore") + cell(m, "min") + (d ? "" : cell(s, "sec"));
}
function startCountdown(id, target) {
  clearInterval(S.timer);
  const tick = () => {
    const el = document.getElementById(id);
    if (!el) return clearInterval(S.timer);
    el.innerHTML = countdownHTML(target);
    // allo scadere ridisegna la Home: formazioni chiuse, compaiono le segnalazioni
    if (new Date(target) <= new Date()) {
      clearInterval(S.timer);
      if (/^(#\/?)?$/.test(location.hash)) setTimeout(route, 1500);
    }
  };
  tick();
  S.timer = setInterval(tick, 1000);
}

/* ------------------------------------------------------------ rendering */
function setTab(name) {
  document.querySelectorAll(".tabbar a").forEach((a) => a.classList.toggle("active", a.dataset.tab === name));
  document.querySelectorAll(".top-actions a").forEach((a) => a.classList.toggle("on", a.getAttribute("href") === "#/" + name));
}

function moveHTML(pos, prev) {
  if (prev == null) return "";
  const d = prev - pos;
  if (d > 0) return `<span class="move up">▲${d}</span>`;
  if (d < 0) return `<span class="move down">▼${-d}</span>`;
  return `<span class="move same">=</span>`;
}

// invito a entrare in una lega (chi non ha fatto l'accesso o non e' in nessuna lega)
function invitoLega() {
  const u = utente();
  return `<a class="card pad seg-card" href="#/leghe">
      <span class="seg-ico">🏆</span>
      <div class="grow"><div class="name">${u ? "Entra in una lega" : "Gioca con i tuoi amici"}</div>
        <div class="meta muted small">${u ? "Crea la tua lega o entra in quella di un amico con il codice invito"
          : "Accedi o registrati, poi crea una lega o entra con un codice invito"}</div></div>
      <span class="chip accent">${u ? "Leghe →" : "Entra →"}</span></a>`;
}

// nome della lega in cima alle pagine della lega (tocca per cambiarla)
function legaBar() {
  const L = legaCorrente();
  if (!L) return "";
  const altre = (S.leghe || []).length > 1;
  return `<a class="lega-bar" href="#/leghe"><span>🏆</span><b>${esc(L.nome)}</b>
    <small>${altre ? "cambia lega →" : "la tua lega →"}</small></a>`;
}

function standingsRows(limit) {
  const io = me();
  const rows = S.standings.tabella.slice(0, limit || 99);
  if (!legaCorrente()) return `<div class="empty">La classifica dei giocatori è quella della tua lega: <a href="#/leghe">entra in una lega →</a></div>`;
  if (!rows.length || !(S.standings.giocati_lega || S.standings.giocati).length)
    return `<div class="empty">La classifica parte dal primo GP schierato dalla lega</div>`;
  return `<div class="list">` + rows.map((r) => `
    <a class="row" href="#/squadre/${encodeURIComponent(r.nome)}" ${r.nome === io ? 'style="background:var(--accent-soft)"' : ""}>
      ${medal(r.pos)}${mini(r.nome)}
      <div class="grow">
        <div class="name">${esc(nick(r.nome))}${r.nome === io ? ' <span class="chip accent">tu</span>' : ""}</div>
        <div class="meta">${moveHTML(r.pos, r.pos_prec)} ultimo GP ${fmt(r.ultimo_gp)} pt</div>
      </div>
      <div class="right">
        <div class="pts big num">${fmt(r.tot)}</div>
        <div class="gap num">${r.distacco ? "−" + fmt(r.distacco) : "leader"}</div>
      </div>
    </a>`).join("") + `</div>`;
}

/* ================================================================ HOME */
async function viewHome() {
  setTab("home");
  if (stagioneFinita()) return viewStagione(true);      // fine campionato: podio e riepilogo
  const { current, lineup } = nextRaces();
  const last = S.league.ultimo_round;
  const pv = S.league.provvisorio;
  let hero = "";
  // GP del box: quello in corso, o il prossimo; passati 2 giorni dalla gara senza
  // risultati completi resta quello dei provvisori (altrimenti spariscono)
  const c = current || lineup || (pv && S.league.calendario.find((r) => r.round === pv.round)) || null;
  if (c) {
    const aperta = lineup && lineup.round === c.round;
    const auto = formazioneAuto(legaCorrente());   // formula A: niente da inviare
    const bandiera = heroFlag(c.paese);
    hero = `
    <section class="hero${bandiera ? " flag" : ""}">${bandiera}
      <div class="hero-top"><span>Round ${c.round} / ${S.league.calendario.length}</span><span>${fDate(dayDate(c.data), { weekday: "short", day: "numeric", month: "long" })}</span></div>
      <h2>GP ${esc(c.gp)}</h2>
      <div class="circuit">${esc(c.circuito)} · ${esc(c.paese)}${c.sprint ? " · con Sprint" : ""}</div>
      <div class="hero-row">
        ${aperta ? `<div><div class="hero-label">${auto ? "Formazioni automatiche tra" : "Formazioni chiudono tra"}</div><div class="countdown" id="cd"></div></div>
                    ${auto ? `<a class="btn light" href="#/squadre">Vedi le squadre</a>`
                           : `<a class="btn light" href="#/formazione">Schiera la formazione</a>`}`
                 : `<div><div class="hero-label">Formazioni chiuse</div><b>Weekend in corso</b></div>
                    ${auto ? `<a class="btn light" href="#/squadre">Vedi le squadre</a>`
                           : `<a class="btn light" href="#/formazione">Vedi le formazioni</a>`}`}
      </div>
    </section>`;
  } else {
    // tutte le deadline passate ma l'ultimo GP non ancora importato
    const manca = S.league.calendario.find((r) => !r.importato);
    hero = `<section class="hero"><div class="hero-top">Stagione ${esc(S.league.stagione)}</div>
            <h2>${manca ? "Ultimi risultati in arrivo" : "Stagione conclusa"}</h2>
            <div class="circuit">${manca ? `Manca il GP ${esc(manca.gp)}, poi la classifica finale` : "Grazie a tutti, ci vediamo all'asta!"}</div></section>`;
  }

  // risultati provvisori del weekend in corso (importato solo fino alla Sprint)
  let provv = "";
  if (pv && c && pv.round === c.round) {
    try {
      const P = await getJSON(S.base + "provvisorio.json");
      const io = me();
      const FASI_PROVV = {
        prove: ["dopo le prove del venerdì", "Qualifiche, Sprint e gara completano il punteggio."],
        qualifiche: ["dopo le qualifiche", "Sprint e gara completano il punteggio."],
        sprint: ["dopo la Sprint", "La gara di domenica completa il punteggio."],
      };
      const [quando, nota] = FASI_PROVV[P.fase] || FASI_PROVV.sprint;
      provv = `
      <section class="provv">
        <div class="provv-head"><span>Risultati provvisori · ${esc(quando)}</span>
          <small>agg. ${esc(fDateTime(new Date(P.aggiornato)))}</small></div>
        ${P.giocatori.length ? P.giocatori.map((g) => `
          <details class="x">
            <summary class="row">
              ${medal(g.pos)}${mini(g.nome)}
              <div class="grow"><div class="name">${esc(nick(g.nome))}${g.nome === io ? ' <span class="chip accent">tu</span>' : ""}</div>
                <div class="meta">${g.piloti.map((p) => esc(abbr(p.nome))).join(" · ")}</div></div>
              <div class="pts big num ${sign(g.tot)}">${fmt(g.tot)}</div>${CHEV}
            </summary>
            <div class="xbody">
              ${g.piloti.map((p) => riderBlock(p, p.pt)).join("")}
              ${g.team && (g.team.voci.length || g.team.pt) ? teamBlock(g.team) : ""}
            </div>
          </details>`).join("") : legaCorrente() ? `<div class="empty">Nessuna formazione per questo GP</div>`
          : P.piloti.slice(0, 5).map((p) => `<div class="row">${medal(p.pos)} ${racenum(p.numero)}
              <div class="grow"><div class="name">${esc(p.nome)}</div><div class="meta">${teamChip(p.team)}</div></div>
              <div class="pts big num ${sign(p.tot)}">${fmt(p.tot)}</div></div>`).join("")}
        <p class="provv-note">Provvisori: ${esc(nota)}</p>
      </section>`;
    } catch (e) { provv = ""; }
  }
  if (provv) hero = hero.replace('<section class="hero', '<section class="hero joined');

  // weekend in corso con provvisori (da venerdi' a "weekend.py gp"): classifica
  // generale, ultimo GP e top piloti si confonderebbero con i provvisori
  const weekend = !!pv;
  const L = legaCorrente();
  let lastGP = "";
  if (last && !weekend) {
    // risultati dei giocatori nell'ultimo GP, come nella pagina GP, in un box blu;
    // senza lega: i migliori piloti del GP
    const R = await getRound(last);
    const io = me();
    const piloti = R.piloti.slice(0, 5).map((p) => `<a class="row" href="#/gp/${last}/piloti">${medal(p.pos)} ${racenum(p.numero)}
        <div class="grow"><div class="name">${esc(p.nome)}</div><div class="meta">${teamChip(p.team)}</div></div>
        <div class="pts big num ${sign(p.tot)}">${fmt(p.tot)}</div></a>`).join("");
    lastGP = `
      <section class="provv solo">
        <div class="provv-head"><span>Ultimo GP · R${last} ${esc(R.gp)}</span><a href="#/gp/${last}${L ? "" : "/piloti"}">Dettagli →</a></div>
        ${R.gara_annullata ? `<div class="alert info">🌧️ <b>Gara annullata.</b> ${ANNULLATA}</div>` : ""}
        ${!L ? piloti : R.giocatori.length ? R.giocatori.map((g) => rigaGiocatore(g, io, "x", false)).join("")
          : `<div class="empty">Nessuna rosa compilata per questo GP</div>`}
      </section>`;
  }

  view.innerHTML = `
    ${legaBar()}
    ${hero}${provv}${lastGP}
    ${L ? "" : invitoLega()}
    ${segnalaCard()}
    <div id="notif"></div>
    ${weekend || !L ? "" : `<div class="section-title"><span>Classifica generale</span><a href="#/classifica">Completa →</a></div>
    <div class="card">${standingsRows(5)}</div>`}
    <p class="foot">Dati aggiornati al ${esc(fDateTime(new Date(S.league.aggiornato)))}</p>
    <p class="foot" id="notif-foot"></p>`;
  if (c && lineup && lineup.round === c.round) startCountdown("cd", lineup.deadline);
  contaSegnalazioni();
  notifUI();
}

/* ======================================================= FINE STAGIONE */
/* A stagione finita (tutti i GP importati, nessun provvisorio) la Home diventa il
   riepilogo: podio col campione che alza la coppa, la tua stagione, classifica
   finale, premi, posizioni GP per GP, numeri, piloti e team. La stessa pagina e'
   sempre raggiungibile da #/stagione ("La stagione finora"). Premi e numeri li
   calcola riepilogo.py (riepilogo.json): qui si mostrano soltanto. */
const stagioneFinita = () => {
  const cal = S.league?.calendario || [];
  return cal.length > 0 && cal.every((c) => c.importato) && !S.league.provvisorio;
};
async function caricaRiepilogo() {
  // file mancante (export vecchio, lega appena creata): resta podio + classifica
  if (!S.riepilogo) S.riepilogo = await getJSON(S.base + "riepilogo.json").catch(() => ({}));
  return S.riepilogo;
}
const gpNome = (n) => S.league.calendario.find((c) => c.round === n)?.gp || "";

// coriandoli: posizioni "casuali" ma fisse (stesso disegno a ogni apertura)
function coriandoliHTML(colori) {
  const caso = (i, k) => { const x = Math.sin((i + 1) * 12.9898 + k * 78.233) * 43758.5453; return x - Math.floor(x); };
  return `<div class="coriandoli" aria-hidden="true">${Array.from({ length: 28 }, (_, i) =>
    `<i style="--x:${(caso(i, 1) * 100).toFixed(1)}%;--dx:${((caso(i, 2) - .5) * 70).toFixed(0)}px;` +
    `--d:${(-caso(i, 3) * 7).toFixed(2)}s;--t:${(4.5 + caso(i, 4) * 3).toFixed(2)}s;` +
    `--r:${(360 + caso(i, 5) * 540).toFixed(0)}deg;--w:${(6 + caso(i, 6) * 4).toFixed(1)}px;--c:${colori[i % colori.length]}"></i>`).join("")}</div>`;
}

/* Il campione sul gradino piu' alto: la testa e' la foto profilo (o l'iniziale),
   il corpo ha il suo colore e alza la coppa sopra la testa, in loop. Braccia e
   coppa si muovono con SMIL negli stessi tempi (le mani restano sui manici).
   Con "riduci movimento" niente animazione: resta la posa con la coppa alzata. */
function ominoSVG({ colore, foto, iniziale }) {
  const fermo = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const dy = [84, 0, -9, 0, -9, 0, 0, 84, 84];          // coppa: al petto -> su -> due spinte -> giu'
  const tempi = `dur="3.6s" repeatCount="indefinite" keyTimes="0;.2;.3;.4;.5;.6;.75;.9;1"`;
  const curva = `calcMode="spline" keySplines="${Array(dy.length - 1).fill(".45 0 .25 1").join(";")}"`;
  const braccio = (spalla, gomito, mano) => (d) => `M${spalla} 86 Q${gomito} ${(104 + d) / 2} ${mano} ${18 + d}`;
  const sx = braccio(40, 20, 42), dx = braccio(80, 100, 78);
  const inizio = fermo ? 0 : dy[0];
  const anima = (f) => fermo ? "" : `<animate attributeName="d" ${tempi} ${curva} values="${dy.map(f).join(";")}"/>`;
  const testa = foto
    ? `<clipPath id="fc-testa"><circle cx="60" cy="61" r="18"/></clipPath>
       <image href="${esc(foto)}" x="42" y="43" width="36" height="36" clip-path="url(#fc-testa)" preserveAspectRatio="xMidYMid slice"/>`
    : `<circle cx="60" cy="61" r="18" fill="${colore}"/><text x="60" y="67.5" text-anchor="middle" class="omino-ini">${esc(iniziale)}</text>`;
  const stella = (x, y, s) => `<path class="omino-luce" transform="translate(${x} ${y}) scale(${s})"
      d="M0 -6 L1.4 -1.4 L6 0 L1.4 1.4 L0 6 L-1.4 1.4 L-6 0 L-1.4 -1.4 Z">${fermo ? ""
      : `<animate attributeName="opacity" ${tempi} values="0;.2;1;.4;1;.4;0;0;0"/>`}</path>`;
  return `<svg class="omino" viewBox="0 -16 120 166" aria-hidden="true">
    <defs><linearGradient id="fc-oro" x1="0" x2="1">
      <stop offset="0" stop-color="#b8860b"/><stop offset=".45" stop-color="#ffe066"/><stop offset="1" stop-color="#c99a06"/>
    </linearGradient></defs>
    <rect class="omino-gamba" x="44" y="124" width="13" height="26" rx="5"/>
    <rect class="omino-gamba" x="63" y="124" width="13" height="26" rx="5"/>
    <path d="M42 80 Q60 73 78 80 L83 130 Q60 136 37 130 Z" fill="${colore}"/>
    <path d="M45 79 Q60 74 75 79" stroke="rgba(255,255,255,.6)" stroke-width="3" fill="none"/>
    <path class="omino-braccio" stroke="${colore}" d="${sx(inizio)}">${anima(sx)}</path>
    <path class="omino-braccio" stroke="${colore}" d="${dx(inizio)}">${anima(dx)}</path>
    ${testa}<circle cx="60" cy="61" r="18" fill="none" stroke="#fff" stroke-width="2.5"/>
    <g transform="translate(0 ${inizio})">${fermo ? ""
      : `<animateTransform attributeName="transform" type="translate" ${tempi} ${curva} values="${dy.map((d) => "0 " + d).join(";")}"/>`}
      <path d="M46 10 Q37 10 38 17 Q39 23 48 22 M74 10 Q83 10 82 17 Q81 23 72 22" stroke="#e0b21a" stroke-width="3" fill="none"/>
      <path d="M46 6 H74 Q75 24 60 28 Q45 24 46 6 Z" fill="url(#fc-oro)"/>
      <rect x="44" y="3" width="32" height="4" rx="2" fill="#ffe680"/>
      <path d="M51 9 Q51 19 56 24" stroke="rgba(255,255,255,.75)" stroke-width="2" fill="none"/>
      <rect x="57" y="27" width="6" height="7" fill="#c99a06"/>
      <rect x="50" y="33" width="20" height="6" rx="1.5" fill="#8a5a00"/>
      <circle class="omino-guanto" cx="42" cy="18" r="5"/><circle class="omino-guanto" cx="78" cy="18" r="5"/>
      ${stella(32, 2, 1)}${stella(89, 8, .8)}${stella(60, -9, .65)}
    </g>
  </svg>`;
}

// podio 2-1-3: x = {nome, tot, av (HTML), fig (dati dell'omino)}
function podioHTML(tre) {
  const gradino = (k) => {
    const x = tre[k - 1];
    if (!x) return `<div class="step s${k}"></div>`;
    return `<div class="step s${k}">
      ${k === 1 ? `<div class="campione-box"><div class="raggi"></div>${ominoSVG(x.fig)}</div>` : `<div class="podio-av">${x.av}</div>`}
      <div class="who">${esc(x.nome)}</div>
      <div class="val num">${fmt(x.tot)} pt</div>
      <div class="block">${k}</div></div>`;
  };
  return `<div class="podium">${gradino(2)}${gradino(1)}${gradino(3)}</div>`;
}

// andamento della posizione in classifica (1 = in testa) per la card personale
function sparkPos(pos, n) {
  const w = 96, h = 34, pad = 4;
  const x = (i) => pos.length === 1 ? w / 2 : pad + (i * (w - 2 * pad)) / (pos.length - 1);
  const y = (p) => pad + ((p - 1) * (h - 2 * pad)) / Math.max(1, n - 1);
  const d = pos.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p).toFixed(1)}`).join(" ");
  const u = pos.length - 1;
  return `<svg class="spark-pos" viewBox="0 0 ${w} ${h}" aria-label="posizione GP per GP">
    <path d="M${pad},${pad} H${w - pad}" stroke="var(--line)" stroke-dasharray="2 3" stroke-width="1"/>
    <path d="${d}" stroke="var(--accent)" stroke-width="2.2"/>
    <circle cx="${x(u)}" cy="${y(pos[u])}" r="3" fill="var(--accent)" stroke="none"/></svg>`;
}

function tuaStagioneHTML(G, io) {
  const s = G?.personali?.[io];
  const r = S.standings.tabella.find((x) => x.nome === io);
  if (!s || !r) return "";
  const n = S.standings.tabella.length;
  const cella = (tit, val, sotto) => `<div class="stat"><small>${tit}</small><b class="num">${val}</b>
    <span>${sotto ? esc(sotto) : "&nbsp;"}</span></div>`;
  const gp = (x) => x ? `R${x.round} ${gpNome(x.round)}` : "";
  const premi = (G.premi || []).filter((p) => p.nomi.includes(io));
  const riserva = !formazioneAuto(legaCorrente());
  return `
    <div class="section-title"><span>La tua stagione</span></div>
    <div class="card pad tua">
      <div class="tua-head">${avatarHTML(io)}
        <div class="grow"><div class="name">${esc(nick(io))}</div>
          <div class="meta">${r.pos}º su ${n} · ${fmt(r.tot)} pt${r.distacco ? ` · −${fmt(r.distacco)} dal 1º` : ""}</div></div>
        ${s.posizioni.length > 1 ? sparkPos(s.posizioni, n) : ""}
      </div>
      <div class="stats">
        ${cella("GP vinti", s.vittorie, `su ${s.gp} GP`)}
        ${cella("Podi", s.podi, "di giornata")}
        ${cella("GP in testa", s.gp_in_testa, "alla generale")}
        ${cella("Miglior GP", s.migliore ? fmt(s.migliore.pt) : "–", gp(s.migliore))}
        ${cella("Peggior GP", s.peggiore ? fmt(s.peggiore.pt) : "–", gp(s.peggiore))}
        ${cella("Media", s.media != null ? fmt(s.media) : "–", "pt a GP")}
        ${cella("Miglior posizione", s.pos_migliore ? s.pos_migliore + "º" : "–", s.pos_peggiore ? `peggiore ${s.pos_peggiore}º` : "")}
        ${cella("Dal team", fmt(s.team_pt), "pt")}
        ${riserva ? cella("Dalle riserve", fmt(s.riserva_pt), "pt") : cella("Ultimo di giornata", s.ultimi, "volte")}
      </div>
      ${s.mvp ? `<div class="note-line">🏍️ Il tuo MVP: <b>${esc(s.mvp.nome)}</b> · ${fmt(s.mvp.pt)} pt in ${s.mvp.gp} GP</div>` : ""}
      ${riserva && s.rimpianti ? `<div class="note-line">🛋️ Punti lasciati in panchina: <b>${fmt(s.rimpianti)}</b></div>` : ""}
      ${premi.length ? `<div class="tua-premi">${premi.map((p) => `<span class="chip accent">${p.icona} ${esc(p.titolo)}</span>`).join("")}</div>` : ""}
    </div>`;
}

// card dei premi (giocatori) e dei record (piloti): icona, chi, valore, dettaglio
function premiHTML(lista, io, giocatori) {
  return `<div class="premi">${lista.map((p) => {
    const val = p.testo || `${fmt(p.valore)}${p.unita ? " " + p.unita : ""}`;
    const facce = giocatori ? p.nomi.slice(0, 3).map((n) => avatarHTML(n)).join("") : "";
    // piloti a pari merito: nomi abbreviati (M. Marquez, M. Bezzecchi)
    const chi = p.nomi.map((n) => giocatori ? nick(n) : p.nomi.length > 1 ? abbr(n) : n).join(", ");
    return `<div class="premio${io && p.nomi.includes(io) ? " mio" : ""}">
      <div class="premio-top"><span class="premio-ico">${p.icona}</span><small>${esc(p.titolo)}</small></div>
      <div class="premio-chi">${facce}<span>${esc(chi)}</span></div>
      <b class="num">${esc(val)}</b>
      ${p.dettaglio ? `<span class="premio-det">${esc(p.dettaglio)}</span>` : ""}
      ${p.desc ? `<p class="premio-desc">${esc(p.desc)}</p>` : ""}
    </div>`;
  }).join("")}</div>`;
}

const numeriHTML = (lista) => `<div class="stats">${lista.map((x) => `<div class="stat"><small>${esc(x.titolo)}</small>
    <b class="num">${fmt(x.valore)}${x.unita ? `<em>${esc(x.unita)}</em>` : ""}</b>
    <span>${esc((x.nomi || []).map(nick).join(", ")) || "&nbsp;"}</span>
    ${x.dettaglio ? `<span class="small det">${esc(x.dettaglio)}</span>` : ""}</div>`).join("")}</div>`;

function pilotiTeamHTML(R) {
  if (!S.standings.giocati.length) return "";
  const riga = (serie) => {
    const rk = rankOf(serie.map((s) => s.tot));
    return `<div class="card"><div class="list">${serie.slice(0, 3).map((s, i) => s.riga(rk[i])).join("")}</div></div>`;
  };
  const rec = R.piloti?.record || [];
  return `
    <div class="section-title"><span>Piloti · fanta-punti</span><a href="#/classifica/piloti">Classifica →</a></div>
    ${riga(serieClassifica("piloti"))}
    <div class="section-title"><span>Team</span><a href="#/classifica/team">Classifica →</a></div>
    ${riga(serieClassifica("team"))}
    ${rec.length ? `<div class="section-title"><span>Record dei piloti</span></div>${premiHTML(rec, null, false)}` : ""}`;
}

function graficoPosizioni(io) {
  const st = S.standings, el = document.getElementById("chart-pos");
  if (!el || typeof Chart === "undefined") return;
  const css = getComputedStyle(document.documentElement);
  const muted = css.getPropertyValue("--muted").trim(), line = css.getPropertyValue("--line").trim();
  const font = { family: "Titillium Web" };
  const n = st.giocatori.length;
  if (S.chart) S.chart.destroy();
  S.chart = new Chart(el, {
    type: "line",
    data: {
      labels: st.storico.map((s) => "R" + s.round + " " + gpNome(s.round).slice(0, 3)),
      datasets: st.giocatori.map((g, i) => ({
        label: nick(g.nome), data: st.storico.map((s) => s.posizioni[i]),
        borderColor: playerColor(g.nome), backgroundColor: playerColor(g.nome),
        borderWidth: g.nome === io ? 5 : 2.5, tension: .35,
        pointRadius: st.storico.length > 12 ? 0 : 3, pointHoverRadius: 5 })),
    },
    options: {
      maintainAspectRatio: false, interaction: { mode: "index", intersect: false },
      plugins: {
        legend: { position: "bottom", labels: { color: muted, usePointStyle: true, pointStyle: "circle", boxWidth: 8, boxHeight: 8,
                  font: { ...font, size: 13, weight: 600 } } },
        tooltip: { itemSort: (a, b) => a.parsed.y - b.parsed.y, callbacks: { label: (c) => ` ${c.parsed.y}º ${c.dataset.label}` } },
      },
      scales: {
        x: { grid: { display: false }, ticks: { color: muted, font } },
        y: { reverse: true, min: 1, max: Math.max(2, n), grid: { color: line }, border: { display: false },
             ticks: { stepSize: 1, precision: 0, color: muted, font, callback: (v) => v + "º" } },
      },
    },
  });
}

async function viewStagione(home) {
  if (!home) setTab("classifica");
  const R = await caricaRiepilogo();
  const L = legaCorrente(), io = me(), st = S.standings;
  const fin = stagioneFinita(), anno = S.league.stagione || "";
  const totGP = S.league.calendario.length;
  const giocati = L ? (st.giocati_lega || st.giocati) : st.giocati;
  const conGiocatori = !!(L && st.tabella.length && giocati.length);
  const G = conGiocatori ? R.giocatori : null;
  const titolo = home ? "" : `<h1 class="page-title">${fin ? `La stagione ${anno}` : "La stagione finora"}</h1>
    <p class="page-sub">${fin ? `${totGP} GP · classifica finale` : `${st.giocati.length} GP disputati su ${totGP} · classifica non ancora definitiva`}</p>`;
  if (!st.giocati.length) {
    view.innerHTML = `${legaBar()}${titolo}<div class="card"><div class="empty">La stagione non è ancora iniziata</div></div>`;
    return;
  }

  // podio: giocatori della lega, oppure piloti (fanta-punti) per chi non e' in una lega
  let tre, nomeTop, sotto, colori;
  if (conGiocatori) {
    const righe = st.tabella, c = G?.campione;
    tre = righe.slice(0, 3).map((r) => ({ nome: nick(r.nome), tot: r.tot, av: avatarHTML(r.nome),
      fig: { colore: playerColor(r.nome), foto: profiloDi(r.nome)?.foto, iniziale: nick(r.nome)[0] } }));
    nomeTop = righe.filter((r) => r.pos === 1).map((r) => nick(r.nome)).join(" e ");
    sotto = [`${fmt(righe[0].tot)} pt`, c?.margine ? `+${fmt(c.margine)} sul 2º` : "",
      c?.in_testa_da ? (c.sempre ? "in testa dal primo GP" : `in testa da R${c.in_testa_da} ${gpNome(c.in_testa_da)}`) : ""];
    colori = [playerColor(righe[0].nome)];
  } else {
    const p = S.season.piloti.slice(0, 3);
    tre = p.map((x) => {
      const info = riderInfo(x.nome);
      return { nome: abbr(x.nome), tot: x.tot,
        av: `<div class="avatar" style="background:${teamColor(info.team)}">${esc(info.numero ?? x.nome[0])}</div>`,
        fig: { colore: teamColor(info.team), iniziale: String(info.numero ?? x.nome[0]) } };
    });
    nomeTop = p[0]?.nome || "";
    sotto = [`${fmt(p[0]?.tot)} fanta-punti`, riderInfo(p[0]?.nome).team || ""];
    colori = [teamColor(riderInfo(p[0]?.nome).team)];
  }
  colori = colori.concat(["#ffd84d", "#ffffff", "#c3cad6", "#f2c230", "#7dd3fc", "#fb7185"]);
  const etichetta = conGiocatori ? (fin ? `🏆 Campione ${anno}` : `In testa dopo ${giocati.length} GP`)
                                 : (fin ? `Re dei fanta-punti ${anno}` : `Piloti · dopo ${st.giocati.length} GP`);
  const hero = `
    <section class="hero finale">
      ${coriandoliHTML(colori)}
      <div class="hero-top"><span>${etichetta}</span><span>${fin ? "Classifica finale" : `su ${totGP}`}</span></div>
      <h2>${esc(nomeTop)}</h2>
      <div class="circuit">${esc(sotto.filter(Boolean).join(" · "))}</div>
      ${podioHTML(tre)}
    </section>`;

  view.innerHTML = `
    ${legaBar()}${titolo}
    ${hero}
    ${conGiocatori ? tuaStagioneHTML(G, io) : ""}
    ${conGiocatori ? `<div class="section-title"><span>${fin ? "Classifica finale" : "Classifica"}</span><a href="#/classifica">Dettagli →</a></div>
      <div class="card">${standingsRows()}</div>` : ""}
    ${L ? "" : invitoLega()}
    ${G?.premi?.length ? `<div class="section-title"><span>Premi della stagione</span></div>${premiHTML(G.premi, io, true)}` : ""}
    ${conGiocatori && (st.storico || []).length > 1 ? `<div class="section-title"><span>Posizioni GP per GP</span></div>
      <div class="card"><div class="chart-box tall"><canvas id="chart-pos"></canvas></div></div>` : ""}
    ${G?.numeri?.length ? `<div class="section-title"><span>Numeri della stagione</span></div>${numeriHTML(G.numeri)}` : ""}
    ${pilotiTeamHTML(R)}
    ${home ? `${segnalaCard()}<div id="notif"></div>` : ""}
    ${fin ? `<p class="foot finale-grazie">Grazie a tutti, ci vediamo all'asta ${anno ? anno + 1 : ""}! 🏁</p>` : ""}
    <p class="foot">Dati aggiornati al ${esc(fDateTime(new Date(S.league.aggiornato)))}</p>
    ${home ? `<p class="foot" id="notif-foot"></p>` : ""}`;
  graficoPosizioni(io);
  if (home) { contaSegnalazioni(); notifUI(); }
}

/* ------------------------------------------------------------- notifiche */
// Web Push: il telefono si iscrive (chiave pubblica in config.json), l'indirizzo
// va su Supabase e notifica.py sul PC invia i risultati.
const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const isStandalone = () => matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
const pushOK = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window &&
  !!S.config?.push_public_key && sbOK();
const chiaveVapid = (b64) => {
  const s = atob((b64 + "=".repeat((4 - b64.length % 4) % 4)).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
};
async function iscrizionePush() {
  const reg = await navigator.serviceWorker.ready;
  return { reg, sub: await reg.pushManager.getSubscription() };
}
async function salvaIscrizione(sub) {
  const j = sub.toJSON();
  const args = { p_endpoint: j.endpoint, p_p256dh: j.keys.p256dh, p_auth: j.keys.auth };
  const a = authGet();
  // con l'accesso l'iscrizione si aggancia all'account: la notifica dice la mia posizione nelle mie leghe
  const res = a ? await rpc("push_iscrivi_utente", { ...args, p_player: a.id, p_pin: a.pin })
                    .catch((e) => rpcMancante(e) ? rpc("push_iscrivi", args) : Promise.reject(e))
                : await rpc("push_iscrivi", args);
  if (!res.ok) throw new Error(res.errore || "iscrizione rifiutata");
}

async function notifUI() {
  const top = document.getElementById("notif"), foot = document.getElementById("notif-foot");
  if (!top || !foot) return;
  const card = (testo, bottone) => `
    <div class="card notif-card">
      <div class="notif-ico">🔔</div>
      <div class="grow"><b>Notifiche dei risultati</b><div class="meta">${testo}</div></div>
      ${bottone || ""}
    </div>`;
  // iPhone: le notifiche esistono solo con l'app aggiunta alla schermata Home
  if (isIOS() && !isStandalone()) {
    if (S.config?.push_public_key && !lsGet("fm_notif_no"))
      top.innerHTML = card("Su iPhone: Condividi → <b>Aggiungi alla schermata Home</b>, poi apri l'app da lì per attivarle.",
        `<button class="btn ghost sm" id="notif-no">Ok</button>`);
    document.getElementById("notif-no")?.addEventListener("click", () => { lsSet("fm_notif_no", true); top.innerHTML = ""; });
    return;
  }
  if (!pushOK()) return;
  let sub = null;
  try { ({ sub } = await iscrizionePush()); } catch { return; }
  top.innerHTML = foot.innerHTML = "";
  if (Notification.permission === "denied") {
    foot.textContent = "🔕 Notifiche bloccate: riattivale dalle impostazioni del telefono per questa app.";
  } else if (sub && Notification.permission === "granted") {
    foot.innerHTML = `🔔 Notifiche attive · <a href="javascript:void 0" id="notif-off">disattiva</a>`;
    document.getElementById("notif-off").addEventListener("click", disattivaNotifiche);
    if (!S.pushSync) {                  // una volta per apertura: l'indirizzo resta aggiornato su Supabase
      S.pushSync = true;
      salvaIscrizione(sub).catch(() => {});
    }
  } else if (lsGet("fm_notif_no")) {
    foot.innerHTML = `<a href="javascript:void 0" id="notif-on">🔔 Attiva le notifiche dei risultati</a>`;
    document.getElementById("notif-on").addEventListener("click", attivaNotifiche);
  } else {
    top.innerHTML = card("Avviso sul telefono quando escono i provvisori del venerdì e del sabato e i risultati del GP.",
      `<div class="notif-btns"><button class="btn sm" id="notif-on">Attiva</button>
       <button class="btn ghost sm" id="notif-no">Non ora</button></div>`);
    document.getElementById("notif-on").addEventListener("click", attivaNotifiche);
    document.getElementById("notif-no").addEventListener("click", () => { lsSet("fm_notif_no", true); notifUI(); });
  }
}

async function attivaNotifiche() {
  const top = document.getElementById("notif");
  try {
    if (await Notification.requestPermission() !== "granted") return notifUI();
    let { reg, sub } = await iscrizionePush();
    const key = chiaveVapid(S.config.push_public_key);
    const vecchia = sub?.options?.applicationServerKey;
    if (sub && vecchia && new Uint8Array(vecchia).join() !== key.join()) {
      await sub.unsubscribe();          // iscrizione fatta con chiavi vecchie: la rifaccio
      sub = null;
    }
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    await salvaIscrizione(sub);
    S.pushSync = true;
    lsSet("fm_notif_no", null);
    notifUI();
  } catch (e) {
    if (top) top.innerHTML = `<div class="card pad"><div class="alert ko">Notifiche non attivate: ${esc(e.message)}</div></div>`;
  }
}

async function disattivaNotifiche() {
  try {
    const { sub } = await iscrizionePush();
    if (sub) {
      rpc("push_disiscrivi", { p_endpoint: sub.endpoint }).catch(() => {});
      await sub.unsubscribe();
    }
  } catch {}
  lsSet("fm_notif_no", true);
  notifUI();
}

/* ========================================================== CLASSIFICA */
const RIDER_COLORS = ["#e10600", "#2f7cf6", "#e8b100", "#16a34a", "#9b5de5", "#f97316", "#0d9488",
  "#ec4899", "#64748b", "#84cc16", "#06b6d4", "#a16207"];
const rankOf = (vals) => vals.map((v) => 1 + vals.filter((w) => w > v + 1e-9).length);
const SEL = {};                                   // linee scelte nel grafico, per tab

/* Le tre classifiche condividono la stessa forma: una "serie" per riga. */
function serieClassifica(tab) {
  const st = S.standings;
  const last = st.giocati[st.giocati.length - 1];
  if (tab === "piloti") {
    return S.season.piloti.map((p, i) => ({
      nome: p.nome, punti: p.punti, tot: p.tot, color: RIDER_COLORS[i % RIDER_COLORS.length],
      // media sui GP corsi davvero (non assente)
      corso: (n) => !!p.stati[n - 1] && p.stati[n - 1] !== "ASSENTE",
      riga: (pos) => {
        const info = riderInfo(p.nome);
        return `<div class="row">${medal(pos)} ${racenum(info.numero)}
          <div class="grow"><div class="name">${esc(p.nome)}</div>
            <div class="meta">${teamChip(info.team)} ${ownerChip(p.owner)}</div></div>
          <div class="right"><div class="pts big num ${sign(p.tot)}">${fmt(p.tot)}</div>
            <div class="gap">ultimo GP ${fmt(last ? p.punti[last - 1] : 0)}</div></div></div>`;
      },
    }));
  }
  if (tab === "team") {
    return S.season.team.map((t) => ({
      nome: t.nome, punti: t.punti, tot: t.tot, color: teamColor(t.nome), corso: () => true,
      riga: (pos) => `<div class="row">${medal(pos)}
          <span class="team-dot" style="background:${teamColor(t.nome)};width:12px;height:12px"></span>
          <div class="grow"><div class="name">${esc(t.nome)}</div><div class="meta">${ownerChip(t.owner)}</div></div>
          <div class="right"><div class="pts big num ${sign(t.tot)}">${fmt(t.tot)}</div>
            <div class="gap">ultimo GP ${fmt(last ? t.punti[last - 1] : 0)}</div></div></div>`,
    }));
  }
  return st.tabella.map((r) => {
    const g = st.giocatori.find((x) => x.nome === r.nome);
    return { nome: r.nome, punti: g.punti, tot: r.tot, color: playerColor(r.nome), corso: () => true, riga: null };
  });
}

function recordHTML(serie, giocati) {
  const R = (n) => S.league.calendario.find((c) => c.round === n);
  let best = null, avg = null, ult = null;
  const last = giocati[giocati.length - 1];
  for (const s of serie) {
    for (const n of giocati) {
      if (!best || s.punti[n - 1] > best.v) best = { v: s.punti[n - 1], nome: s.nome, n };
    }
    const corsi = giocati.filter((n) => s.corso(n));
    if (corsi.length) {
      const m = corsi.reduce((a, n) => a + s.punti[n - 1], 0) / corsi.length;
      if (!avg || m > avg.v) avg = { v: Math.round(m * 100) / 100, nome: s.nome, k: corsi.length };
    }
    if (!ult || s.punti[last - 1] > ult.v) ult = { v: s.punti[last - 1], nome: s.nome };
  }
  const cella = (tit, r, sotto) => `<div class="stat"><small>${tit}</small><b class="num">${r ? fmt(r.v) : "–"}</b>
    <span>${r ? esc(nick(r.nome)) : ""}</span>${sotto ? `<span class="small">${esc(sotto)}</span>` : ""}</div>`;
  return `<div class="stats">
    ${cella("Miglior GP", best, best ? `R${best.n} ${R(best.n).gp}` : "")}
    ${cella("Media più alta", avg, avg && avg.k < giocati.length ? `su ${avg.k} GP` : "")}
    ${cella("Ultimo GP", ult, last ? R(last).gp : "")}
  </div>`;
}

function viewClassifica(tabArg) {
  setTab("classifica");
  const tabs = ["giocatori", "piloti", "team"];
  const tab = tabs.includes(tabArg) ? tabArg : "giocatori";
  const st = S.standings;
  // giocatori: solo i GP della lega (una lega nata a stagione in corso parte dopo)
  const giocati = tab !== "giocatori" ? st.giocati : legaCorrente() ? (st.giocati_lega || st.giocati) : [];
  const R = (n) => S.league.calendario.find((c) => c.round === n);
  const serie = serieClassifica(tab);
  const rk = rankOf(serie.map((s) => s.tot));
  const etichetta = { giocatori: "Giocatore", piloti: "Pilota", team: "Team" }[tab];
  if (!SEL[tab]) SEL[tab] = new Set(tab === "giocatori" ? serie.map((s) => s.nome) : serie.slice(0, 5).map((s) => s.nome));

  const classifica = tab === "giocatori" ? standingsRows()
    : `<div class="list">${serie.map((s, i) => s.riga(rk[i])).join("")}</div>`;

  const matrix = giocati.length ? `
    <div class="section-title"><span>Punti GP per GP</span></div>
    <div class="card table-wrap"><table class="grid">
      <thead><tr><th>${etichetta}</th>${giocati.map((n) => `<th title="${esc(R(n).gp)}">R${n}<br><span style="text-transform:none">${esc(R(n).gp.slice(0, 3))}</span></th>`).join("")}<th>Tot</th></tr></thead>
      <tbody>${serie.map((s) => `<tr><td><b>${esc(tab === "piloti" ? abbr(s.nome) : nick(s.nome))}</b></td>${giocati.map((n) => {
          const v = s.punti[n - 1];
          const top = Math.max(...serie.map((x) => x.punti[n - 1]));
          return `<td class="num ${v === top && v ? "best" : ""}">${fmt(v)}</td>`;
        }).join("")}<td class="num"><b>${fmt(s.tot)}</b></td></tr>`).join("")}</tbody>
    </table></div>` : "";

  const chips = tab === "giocatori" ? "" : `
    <div class="chips" id="chart-pick">${serie.map((s) => `<button type="button" data-n="${esc(s.nome)}"
      class="${SEL[tab].has(s.nome) ? "on" : ""}" style="--c:${s.color}"><i></i>${esc(tab === "piloti" ? abbr(s.nome) : s.nome)}</button>`).join("")}</div>
    <p class="muted small" style="margin:6px 4px 0">Tocca un nome per aggiungerlo o toglierlo dal grafico.</p>`;

  view.innerHTML = `
    ${legaBar()}
    <h1 class="page-title">Classifica</h1>
    <p class="page-sub">${giocati.length} GP disputati su ${S.league.calendario.length}${tab === "giocatori" ? "" : " · punti fanta"}</p>
    <div class="seg">${tabs.map((t) => `<button class="${t === tab ? "on" : ""}" onclick="location.hash='#/classifica/${t}'">${t[0].toUpperCase() + t.slice(1)}</button>`).join("")}</div>
    <div class="card">${classifica}</div>
    ${giocati.length ? `
    <div class="section-title"><span>Record</span><a href="#/stagione">Premi e riepilogo →</a></div>
    ${recordHTML(serie, giocati)}
    <div class="section-title"><span>Andamento</span></div>
    <div class="seg" id="chart-mode"><button class="on" data-m="cum">Totale</button><button data-m="gp">Per GP</button></div>
    <div class="card"><div class="chart-box"><canvas id="chart"></canvas></div></div>
    ${chips}` : ""}
    ${matrix}`;

  if (!giocati.length) return;
  let mode = "cum";
  const draw = () => {
    if (typeof Chart === "undefined") return;
    const css = getComputedStyle(document.documentElement);
    const muted = css.getPropertyValue("--muted").trim();
    const line = css.getPropertyValue("--line").trim();
    const labels = giocati.map((n) => "R" + n + " " + R(n).gp.slice(0, 3));
    const datasets = serie.filter((s) => SEL[tab].has(s.nome)).map((s) => {
      let acc = 0;
      const dati = giocati.map((n) => mode === "cum" ? (acc += s.punti[n - 1]) : s.punti[n - 1]);
      return { label: tab === "piloti" ? abbr(s.nome) : nick(s.nome), data: mode === "cum" ? [0, ...dati] : dati,
               borderColor: s.color, backgroundColor: s.color,
               tension: .3, borderWidth: 3, pointRadius: giocati.length > 12 ? 2 : 4, pointHoverRadius: 6, borderRadius: 4 };
    });
    if (S.chart) S.chart.destroy();
    S.chart = new Chart(document.getElementById("chart"), {
      type: mode === "cum" ? "line" : "bar",
      data: { labels: mode === "cum" ? ["Start", ...labels] : labels, datasets },
      options: {
        maintainAspectRatio: false, interaction: { mode: "index", intersect: false },
        plugins: { legend: { position: "bottom", labels: { color: muted, usePointStyle: true, pointStyle: "circle", boxWidth: 8, boxHeight: 8,
                     font: { family: "Titillium Web", size: 13, weight: 600 } } },
                   tooltip: { callbacks: { label: (c) => ` ${c.dataset.label}: ${fmt(c.parsed.y)} pt` } } },
        scales: { x: { grid: { display: false }, ticks: { color: muted, font: { family: "Titillium Web" } } },
                  y: { grid: { color: line }, border: { display: false }, ticks: { color: muted, font: { family: "Titillium Web" } } } },
      },
    });
  };
  draw();
  document.getElementById("chart-mode").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    document.querySelectorAll("#chart-mode button").forEach((x) => x.classList.toggle("on", x === b));
    mode = b.dataset.m;
    draw();
  });
  document.getElementById("chart-pick")?.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    const n = b.dataset.n;
    if (SEL[tab].has(n)) SEL[tab].delete(n); else SEL[tab].add(n);
    b.classList.toggle("on", SEL[tab].has(n));
    draw();
  });
}

/* ================================================================== GP */
function resultsPills(p) {
  const one = (l, v) => v == null ? "" :
    `<span class="res ${/^P/.test(v) || typeof v === "number" ? "" : "bad"}"><small>${l}</small>${esc(typeof v === "number" ? "P" + v : v)}</span>`;
  return `<div class="results">${one("Qual", p.q)}${one("Sprint", p.s)}${one("Gara", p.g)}</div>`;
}

/* Q4 · S3 · G DNF */
function compatto(p) {
  const one = (l, v) => v == null ? l + "–" : /^P\d/.test(v) ? l + v.slice(1) : l + " " + v;
  return [one("Q", p.q != null ? "P" + p.q : null), one("S", p.s), one("G", p.g)].join(" · ");
}

function phasesHTML(fasi) {
  if (!fasi || !fasi.length) return `<div class="note-line">Nessun punto</div>`;
  return fasi.map((f) => `
    <div class="phase">
      <div class="ph">${esc(f.nome)}${f.ctx ? `<small>${esc(f.ctx)}</small>` : ""}</div>
      <div class="voci">${f.voci.length ? f.voci.map((v) =>
        `<span class="voce ${v.pt > 0 ? "p" : v.pt < 0 ? "n" : ""}">${esc(v.l)}<b class="num">${fmtS(v.pt)}</b></span>`).join("")
        : `<span class="muted small">—</span>`}</div>
      <div class="sub num ${sign(f.sub)}">${fmtS(f.sub)}</div>
    </div>`).join("");
}

function riderBlock(p, pts) {
  if (!p || !p.nome) return `<div class="rider"><div class="muted">⚠️ Nessun pilota valido</div></div>`;
  return `
    <div class="rider">
      <div class="rider-head">
        ${racenum(p.numero)}
        <div class="grow">
          <div class="name">${esc(p.nome)} ${p.subentrato_a ? `<span class="tag-sub">⇄ riserva per ${esc(abbr(p.subentrato_a))}</span>` : ""}</div>
          <div class="meta">${teamChip(p.team)}</div>
        </div>
        <div class="pts big num ${sign(pts)}">${fmt(pts)}</div>
      </div>
      ${p.assente && !pts ? `<div class="note-line">Assente nel weekend</div>` : resultsPills(p) + phasesHTML(p.fasi)}
    </div>`;
}

function teamBlock(t) {
  if (!t) return "";
  return `
    <div class="rider">
      <div class="rider-head">
        <span class="racenum" style="background:${teamColor(t.nome)};color:#fff">T</span>
        <div class="grow"><div class="name">${esc(t.nome)}</div>
          <div class="meta">${t.corridori.map((c) => `${esc(abbr(c.pilota))} <b>${esc(c.esito)}</b>`).join(" · ") || "nessun pilota in gara"}</div></div>
        <div class="pts big num ${sign(t.pt)}">${fmt(t.pt)}</div>
      </div>
      <div class="voci" style="margin-top:10px">${t.voci.length ? t.voci.map((v) =>
        `<span class="voce ${v.pt > 0 ? "p" : v.pt < 0 ? "n" : ""}">${esc(v.l)}<b class="num">${fmtS(v.pt)}</b></span>`).join("")
        : `<span class="muted small">Nessun bonus né malus</span>`}</div>
    </div>`;
}

/* riga apribile di un giocatore in un GP (pagina GP e box "Ultimo GP" in Home) */
function rigaGiocatore(g, io, cls, aperto) {
  return `
      <details class="${cls}" ${aperto ? "open" : ""}>
        <summary class="row">
          ${medal(g.pos)}${mini(g.nome)}
          <div class="grow"><div class="name">${esc(nick(g.nome))}${g.nome === io ? ' <span class="chip accent">tu</span>' : ""}</div>
            <div class="meta">${g.piloti.map((p) => esc(abbr(p.nome))).join(" · ")}${g.team ? " · " + esc(g.team.nome) : ""}</div></div>
          <div class="pts big num">${fmt(g.tot)}</div>${CHEV}
        </summary>
        <div class="xbody">
          ${g.stato_rosa && String(g.stato_rosa).toUpperCase() !== "OK" ? `<div class="alert ko">Rosa: ${esc(g.stato_rosa)}</div>` : ""}
          ${g.piloti.map((p) => riderBlock(p, p.pt)).join("")}
          ${teamBlock(g.team)}
          ${g.riserva_panchina ? `<div class="note-line">🪑 Riserva <b>${esc(g.riserva_panchina.nome)}</b> non entrata
            ${g.riserva_panchina.assente ? "(assente)" : `(avrebbe fatto ${fmt(g.riserva_panchina.avrebbe)} pt)`}</div>` : ""}
        </div>
      </details>`;
}

async function viewGP(nArg, tabArg) {
  setTab("gp");
  const giocati = S.standings.giocati;
  if (!giocati.length) {
    view.innerHTML = `<h1 class="page-title">GP</h1><div class="card empty">Nessun GP ancora disputato</div>`;
    return;
  }
  const n = giocati.includes(+nArg) ? +nArg : giocati[giocati.length - 1];
  const tab = ["giocatori", "piloti", "team"].includes(tabArg) ? tabArg : "giocatori";
  view.innerHTML = `<div class="loading"><div class="spinner"></div></div>`;
  const R = await getRound(n);
  const cal = S.league.calendario;
  const io = me();

  const pills = `<div class="scroller" id="rounds">${giocati.slice().reverse().map((r) => {
    const c = cal.find((x) => x.round === r);
    return `<a class="round-pill ${r === n ? "on" : ""}" href="#/gp/${r}/${tab}"><small>ROUND ${r}</small><b>${esc(c.gp)}</b></a>`;
  }).join("")}</div>`;

  let body = "";
  if (tab === "giocatori") {
    body = !legaCorrente() ? invitoLega()
      : R.giocatori.length ? R.giocatori.map((g) =>
        rigaGiocatore(g, io, "x card", g.nome === io || R.giocatori.length <= 3 && g.pos === 1)).join("")
      : `<div class="card empty">Nessuna rosa compilata per questo GP</div>`;
  } else if (tab === "piloti") {
    body = `<div class="card">` + R.piloti.map((p) => `
      <details class="x">
        <summary class="row">
          ${p.maglia_nera ? `<span class="medal" title="Maglia nera">${SKULL}</span>` : medal(p.pos)}
          ${racenum(p.numero)}
          <div class="grow"><div class="name">${esc(p.nome)}</div>
            <div class="meta">${teamChip(p.team)} ${p.ospite ? `<span class="chip accent">${esc(p.ruolo || "ospite")}</span>` : ownerChip(p.owner)}</div></div>
          <div class="right"><div class="pts big num ${sign(p.tot)}">${fmt(p.tot)}</div>
            <div class="gap">${compatto(p)}</div></div>
          ${CHEV}
        </summary>
        <div class="xbody">${resultsPills(p)}${phasesHTML(p.fasi)}</div>
      </details>`).join("") + `</div>
      ${R.assenti.length ? `<p class="muted small" style="margin:12px 4px">🚫 Assenti: ${R.assenti.map(esc).join(", ")}</p>` : ""}
      <p class="muted small" style="margin:8px 4px">Sostituti e wild card: punti indicativi, contano solo per il team.</p>`;
  } else {
    body = `<div class="card">` + R.team.map((t) => `
      <details class="x">
        <summary class="row">
          ${medal(t.pos)}
          <span class="team-dot" style="background:${teamColor(t.nome)};width:12px;height:12px"></span>
          <div class="grow"><div class="name">${esc(t.nome)}</div>
            <div class="meta">${ownerChip(t.owner)} ${t.corridori.map((c) => `${esc(abbr(c.pilota))} ${esc(c.esito)}`).join(" · ")}</div></div>
          <div class="pts big num ${sign(t.tot)}">${fmt(t.tot)}</div>${CHEV}
        </summary>
        <div class="xbody"><div class="voci">${t.voci.length ? t.voci.map((v) =>
          `<span class="voce ${v.pt > 0 ? "p" : v.pt < 0 ? "n" : ""}">${esc(v.l)}<b class="num">${fmtS(v.pt)}</b></span>`).join("")
          : `<span class="muted small">Nessun bonus né malus</span>`}</div></div>
      </details>`).join("") + `</div>`;
  }

  view.innerHTML = `
    ${legaBar()}
    ${pills}
    <h1 class="page-title">GP ${esc(R.gp)}</h1>
    <p class="page-sub">Round ${R.round} · ${esc(R.circuito)} · ${esc(R.data)}</p>
    ${R.gara_annullata ? `<div class="alert info">🌧️ <b>Gara annullata.</b> ${ANNULLATA}</div>` : ""}
    <div class="seg">
      ${["giocatori", "piloti", "team"].map((t) => `<button class="${t === tab ? "on" : ""}" onclick="location.hash='#/gp/${n}/${t}'">${t[0].toUpperCase() + t.slice(1)}</button>`).join("")}
    </div>
    ${body}
    ${R.avvisi.length ? `<p class="muted small center" style="margin-top:14px">⚠️ ${R.avvisi.length} voci con rettifica rispetto all'Excel</p>` : ""}`;
  const on = document.querySelector("#rounds .on");
  if (on) on.scrollIntoView({ inline: "center", block: "nearest" });
}

/* ============================================================= SQUADRE */
function sparkline(values, color) {
  if (!values.length) return "";
  const w = 70, h = 24, pad = 3;
  const min = Math.min(0, ...values), max = Math.max(1, ...values);
  const x = (i) => values.length === 1 ? w / 2 : pad + (i * (w - 2 * pad)) / (values.length - 1);
  const y = (v) => h - pad - ((v - min) * (h - 2 * pad)) / (max - min || 1);
  const d = values.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  const last = values.length - 1;
  return `<svg class="spark" viewBox="0 0 ${w} ${h}"><path d="${d}" stroke="${color}"/>
    <circle cx="${x(last)}" cy="${y(values[last])}" r="2.6" fill="${color}" stroke="none"/></svg>`;
}

function viewSquadre(arg) {
  // le classifiche di piloti e team ora stanno in Classifica
  if (arg === "piloti" || arg === "team") { location.replace("#/classifica/" + arg); return; }
  setTab("squadre");
  const focus = arg && arg !== "giocatori" ? arg : null;
  const giocati = S.standings.giocati;
  const seasonP = Object.fromEntries(S.season.piloti.map((p) => [p.nome, p]));
  const seasonT = Object.fromEntries(S.season.team.map((t) => [t.nome, t]));
  const tot = Object.fromEntries(S.standings.tabella.map((r) => [r.nome, r]));
  let body = "";

  {
    const asta = S.league.asta.slice().sort((a, b) => (tot[a.nome]?.pos ?? 99) - (tot[b.nome]?.pos ?? 99));
    body = asta.map((a) => {
      const col = playerColor(a.nome);
      const rose = Object.entries(S.league.rose).map(([r, l]) => [+r, l.find((x) => x.giocatore === a.nome)])
        .filter(([, x]) => x).sort((x, y) => y[0] - x[0]);
      return `
      <div class="card" id="sq-${esc(a.nome)}">
        <div class="team-card-head">
          ${avatarHTML(a.nome)}
          <div class="grow" style="flex:1;min-width:0">
            <div class="name" style="font-weight:900;font-size:19px">${esc(nick(a.nome))}</div>
            <div class="meta muted small">${tot[a.nome] ? `${tot[a.nome].pos}° in classifica` : ""} · asta ${fmt(a.speso)} crediti${a.stato && a.stato !== "OK"
              ? ` <span class="chip ko">⚠ ${esc(a.stato === "SFORATO" ? "Sforato" : a.stato.charAt(0) + a.stato.slice(1).toLowerCase())}</span>` : ""}</div>
          </div>
          <div class="right"><div class="pts big num">${fmt(tot[a.nome]?.tot ?? 0)}</div><div class="gap">punti</div></div>
        </div>
        <div class="list">
          ${a.piloti.map((p) => {
            const s = seasonP[p.nome] || { punti: [], tot: 0 };
            return `<div class="row">
              ${racenum(p.numero)}
              <div class="grow"><div class="name">${esc(p.nome)}</div>
                <div class="meta">${teamChip(p.team)} <span class="chip">${fmt(p.prezzo)} cr</span></div></div>
              ${sparkline(giocati.map((n) => s.punti[n - 1] || 0), col)}
              <div class="right"><div class="pts num">${fmt(s.tot)}</div><div class="gap">pt pilota</div></div>
            </div>`;
          }).join("")}
          ${a.team ? (() => {
            const s = seasonT[a.team.nome] || { punti: [], tot: 0 };
            return `<div class="row">
              <span class="racenum" style="background:${teamColor(a.team.nome)};color:#fff">T</span>
              <div class="grow"><div class="name">${esc(a.team.nome)}</div>
                <div class="meta"><span class="chip">Team</span> <span class="chip">${fmt(a.team.prezzo)} cr</span></div></div>
              ${sparkline(giocati.map((n) => s.punti[n - 1] || 0), col)}
              <div class="right"><div class="pts num">${fmt(s.tot)}</div><div class="gap">pt team</div></div>
            </div>`;
          })() : ""}
        </div>
        ${rose.length ? `
        <details class="x" ${focus === a.nome ? "open" : ""}>
          <summary class="row"><div class="grow"><b>Formazioni schierate</b> <span class="muted small">(${rose.length})</span></div>${CHEV}</summary>
          <div class="list">${rose.map(([r, x]) => {
            const c = S.league.calendario.find((k) => k.round === r);
            return `<a class="row" href="#/gp/${r}">
              <div class="grow"><div class="name small" style="font-size:14px">R${r} · ${esc(c?.gp || "")}</div>
                <div class="meta">${x.tit.map((t, i) => x.eff[i] && x.eff[i] !== t
                  ? `<s>${esc(abbr(t))}</s> → ${esc(abbr(x.eff[i]))}` : esc(abbr(t))).join(" · ")}${
                  x.riserva || !formazioneAuto(S.league.lega) ? ` · 🪑 ${esc(abbr(x.riserva))}` : ""}</div></div>
              <div class="right pts num">${c?.importato ? fmt(x.tot) : "–"}</div></a>`;
          }).join("")}</div>
        </details>` : ""}
      </div>`;
    }).join("");
  }

  if (!legaCorrente()) body = invitoLega();
  else if (!S.league.asta.some((a) => a.piloti.length))
    body = `<div class="card pad"><div class="alert info">Le rose compaiono qui dopo l'asta della lega,
      quando l'admin dell'app le importa.</div></div>`;
  view.innerHTML = `
    ${legaBar()}
    <h1 class="page-title">Squadre</h1>
    <p class="page-sub">Rose d'asta e formazioni schierate · <a href="#/classifica/piloti" style="color:var(--accent)">classifiche piloti e team →</a></p>
    ${body}`;
  if (focus) document.getElementById("sq-" + focus)?.scrollIntoView({ block: "start" });
}

/* ========================================================== FORMAZIONE */
const sbOK = () => S.config?.supabase_url && S.config?.supabase_anon_key && !/INSERISCI/.test(S.config.supabase_url + S.config.supabase_anon_key);
async function rpc(fn, args) {
  const key = S.config.supabase_anon_key;
  const headers = { apikey: key, "Content-Type": "application/json" };
  if (key.startsWith("eyJ")) headers.Authorization = "Bearer " + key;
  const base = S.config.supabase_url.trim().replace(/\/+$/, "").replace(/\/rest\/v1$/, "");
  const r = await fetch(base + "/rest/v1/rpc/" + fn,
    { method: "POST", headers, body: JSON.stringify(args) });
  if (!r.ok) throw new Error("Server non raggiungibile (" + r.status + ")");
  return r.json();
}

// membri di una lega come {id, nome} (dalle mie leghe su Supabase)
const membriDi = (L) => L.membri.map((m) => ({ id: m.player_id, nome: m.nome }));

function statusList(st, membri, conPiloti) {
  if (st.ok === false) return `<div class="empty">${esc(st.errore)}</div>`;
  const inviate = Object.fromEntries((st.inviate || []).map((x) => [x.player_id, x]));
  return `<div class="list">` + membri.map((g) => {
    const x = inviate[g.id];
    return `<div class="row">
      ${avatarHTML(g.nome, "width:34px;height:34px;font-size:15px;border-radius:10px")}
      <div class="grow"><div class="name">${esc(nick(g.nome))}</div>
        <div class="meta">${x ? (conPiloti && x.tit1
          ? `${esc(abbr(x.tit1))} · ${esc(abbr(x.tit2))} · 🪑 ${esc(abbr(x.riserva))}`
          : "inviata " + esc(fDateTime(new Date(x.submitted_at)))) : "non ancora inviata"}</div></div>
      ${x ? `<span class="chip ok">✓</span>` : `<span class="chip ko">—</span>`}
    </div>`;
  }).join("") + `</div>`;
}

const TITOLO_FORM = "Asta e Formazione";

async function viewFormazione() {
  setTab("formazione");
  if (!sbOK()) {
    view.innerHTML = `<h1 class="page-title">${TITOLO_FORM}</h1>
      <div class="card pad"><div class="alert info">L'invio delle formazioni dall'app non è ancora attivo.
      L'admin deve configurare Supabase (vedi GUIDA_APP.md).</div></div>`;
    return;
  }
  const titolo = `<h1 class="page-title">${TITOLO_FORM}</h1>`;
  const player = utente();
  if (!player) {
    view.innerHTML = `${titolo}<p class="page-sub">Entra per fare l'asta e schierare la formazione nelle tue leghe</p>${loginHTML()}`;
    attivaLogin(viewFormazione);
    return;
  }
  view.innerHTML = `${titolo}<div class="loading"><div class="spinner"></div></div>`;
  await caricaLeghe();                  // asta aperta/chiusa e membri aggiornati
  if (!S.leghe?.length) {
    view.innerHTML = `${titolo}${invitoLega()}`;
    return;
  }
  // lega per cui si schiera: quella scelta qui, altrimenti la lega corrente
  const L = S.leghe.find((l) => l.lega_id === S.formLega) || legaCorrente() || S.leghe[0];
  S.formLega = L.lega_id;
  const auth = authGet();
  const cred = { p_player: player.id, p_pin: auth.pin, p_lega: L.lega_id };
  const membri = membriDi(L);
  const auto = formazioneAuto(L);       // formula A: la formazione non si invia

  const { lineup } = nextRaces();
  const now = new Date();
  // GP con formazioni chiuse ma risultati non ancora pubblicati
  const inCorso = S.league.calendario.filter((c) => !c.importato && c.deadline && new Date(c.deadline) <= now).pop();
  // asta: il form c'e' solo quando l'admin della lega la apre
  const asta = L.asta_aperta
    ? await rpc("lega_asta_stato", cred).then((a) => (a && a.ok && a.aperta ? a : null)).catch(() => null) : null;

  const scegli = S.leghe.length > 1 ? `
    <div class="field"><label for="form-lega">Lega</label>
      <select class="input" id="form-lega">${S.leghe.map((l) => `<option value="${esc(l.lega_id)}" ${
        l.lega_id === L.lega_id ? "selected" : ""}>${esc(l.nome)}${l.asta_aperta ? " · asta aperta" : ""}</option>`).join("")}
      </select></div>` : `<p class="page-sub" style="margin-top:-12px">Lega <b>${esc(L.nome)}</b></p>`;

  let main = "";
  if (!lineup && !asta) {
    main = `<div class="card pad"><div class="alert info">Non ci sono GP con formazioni aperte${
      L.sono_admin ? ". L'asta della lega la apri tu dalla pagina <a href=\"#/leghe\">Leghe</a>." : "."}</div></div>`;
  } else {
    const attesa = `<div class="loading" style="padding:30px 0"><div class="spinner"></div></div>`;
    main = (asta ? `${lineup ? `<div class="section-title"><span>Asta · la tua rosa</span></div>` : ""}
        <div class="card pad" id="asta-box">${attesa}</div>` : "")
      + (lineup ? `${asta ? `<div class="section-title"><span>Formazione · R${lineup.round}</span></div>` : ""}
        <div class="card pad" id="lineup-box">${attesa}</div>` : "");
  }

  view.innerHTML = `
    ${titolo}
    ${asta ? `<p class="page-sub"><b>Asta aperta</b> · dichiara piloti e team presi e i crediti spesi</p>` : ""}
    ${lineup ? `<p class="page-sub"${asta ? ` style="margin-top:-12px"` : ""}>Round ${lineup.round} · <b>GP ${esc(lineup.gp)}</b> · ${
      auto ? "formazione automatica" : "chiude " + esc(fDateTime(new Date(lineup.deadline)))}</p>` : ""}
    <p class="page-sub" style="margin-top:-12px">Ciao <b>${esc(nick(player.nome))}</b> · <a class="linkbtn" href="#/profilo">Profilo</a> · <button class="linkbtn" id="logout">Esci</button></p>
    ${scegli}
    ${main}
    ${segnalaCard()}
    ${asta ? `<div class="section-title"><span>Rose d'asta inviate · ${esc(L.nome)}</span></div>
      <div class="card" id="asta-list">${listaAsta(asta, membri)}</div>` : ""}
    ${lineup && !auto ? `<div class="section-title"><span>Chi ha già schierato · R${lineup.round}</span></div>
      <div class="card" id="status-next"><div class="empty">…</div></div>` : ""}
    ${inCorso && !auto ? `<div class="section-title"><span>Formazioni GP ${esc(inCorso.gp)}</span></div>
      <div class="card" id="status-now"><div class="empty">…</div></div>` : ""}`;

  document.getElementById("logout")?.addEventListener("click", async () => { await esci(); viewFormazione(); });
  document.getElementById("form-lega")?.addEventListener("change", (e) => { S.formLega = e.target.value; viewFormazione(); });
  contaSegnalazioni();

  const stato = (id, rnd, conPiloti) => rpc("lega_lineup_status", { ...cred, p_round: rnd })
    .then((st) => { const el = document.getElementById(id); if (el) el.innerHTML = statusList(st, membri, conPiloti); })
    .catch((e) => { const el = document.getElementById(id); if (el) el.innerHTML = `<div class="empty">${esc(e.message)}</div>`; });
  if (lineup && !auto) stato("status-next", lineup.round, false);
  if (inCorso && !auto) stato("status-now", inCorso.round, true);

  if (asta) editorAsta(player, cred, asta, L);
  if (lineup && auto) squadraAutomatica(cred, lineup, L);
  else if (lineup) editorFormazione(player, cred, lineup, L, () => stato("status-next", lineup.round, false));
}

/* accesso con password (formazione, asta, segnalazioni, profilo): nel telefono
   resta solo il gettone di sessione di accedi(), in fm_auth */
function loginHTML() {
  return `
      <div class="card pad">
        <div class="seg" id="login-mode"><button type="button" class="on" data-m="accedi">Accedi</button>
          <button type="button" data-m="registrati">Registrati</button></div>
        <form id="login">
          <div class="field"><label for="user">Nome utente</label>
            <input class="input" id="user" autocomplete="username" autocapitalize="none" spellcheck="false"
              maxlength="20" placeholder="Il tuo nome utente" required></div>
          <div class="field"><label for="pin">Password</label>
            <input class="input" id="pin" type="password" autocomplete="current-password" placeholder="La tua password" required></div>
          <div class="field" id="pin2-box" hidden><label for="pin2">Ripeti la password</label>
            <input class="input" id="pin2" type="password" autocomplete="new-password" minlength="6" maxlength="64"></div>
          <label class="check"><input type="checkbox" id="ricordami" checked> Ricordami su questo dispositivo</label>
          <div id="login-msg"></div>
          <button class="btn block" type="submit" id="login-btn">Entra</button>
        </form>
        <p class="muted small center" style="margin:12px 0 0" id="login-nota">Giocavi già? Il nome utente è il tuo nome nella lega,
          la password è quella di sempre.</p>
      </div>`;
}

const rpcMancante = (e) => /\((404|400)\)/.test(e.message);   // database senza le funzioni nuove

async function esci() {
  const a = authGet();
  if (a?.pin?.startsWith("t:")) await rpc("esci", { p_token: a.pin }).catch(() => {});
  authSet(null);
  await caricaDati().catch(() => {});   // senza accesso: dati senza giocatori
}

// il mio account (nome, nickname, foto) e le mie leghe; copia nel telefono per l'avvio
async function caricaProfili() {
  const a = authGet();
  if (!a || !sbOK()) return false;
  try {
    const r = await rpc("chi_sono", { p_player: a.id, p_pin: a.pin });
    if (r.ok) {
      S.io = r;
      if (a.nome !== r.nome) authSet({ ...a, nome: r.nome }, authRicordato());
    } else if (/scadut|errat/i.test(r.errore || "")) {
      authSet(null);                     // gettone scaduto o password cambiata altrove
      return true;
    }
  } catch { /* offline: restano i dati salvati */ }
  const cambiate = await caricaLeghe();
  lsSet("fm_profili", { io: S.io });
  aggiornaProfili();
  return cambiate;
}

// icona in alto a destra: la propria foto quando si e' collegati
function iconaProfilo() {
  const b = document.getElementById("profilo-btn");
  if (!b) return;
  const io = me();
  const f = io && profiloDi(io)?.foto;
  b.classList.toggle("foto", !!f);
  b.innerHTML = f ? `<img src="${esc(f)}" alt="">`
    : `<svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="4"/><path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6"/></svg>`;
}

// accesso o registrazione (stesso modulo); poi le mie leghe e i dati della lega corrente.
// Chi non e' ancora in nessuna lega va alla pagina Leghe.
function attivaLogin(dopo) {
  let modo = "accedi";
  const btn = document.getElementById("login-btn");
  const msg = document.getElementById("login-msg");
  document.getElementById("login-mode").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    modo = b.dataset.m;
    document.querySelectorAll("#login-mode button").forEach((x) => x.classList.toggle("on", x === b));
    const reg = modo === "registrati";
    document.getElementById("pin2-box").hidden = !reg;
    document.getElementById("pin2").required = reg;
    document.getElementById("pin").autocomplete = reg ? "new-password" : "current-password";
    document.getElementById("pin").placeholder = reg ? "Almeno 6 caratteri" : "La tua password";
    document.getElementById("user").placeholder = reg ? "Da 3 a 20 caratteri" : "Il tuo nome utente";
    document.getElementById("login-nota").textContent = reg
      ? "Il nome utente è quello che vedono gli altri giocatori (poi puoi aggiungere un nickname)."
      : "Giocavi già? Il nome utente è il tuo nome nella lega, la password è quella di sempre.";
    btn.textContent = reg ? "Crea account" : "Entra";
    msg.innerHTML = "";
  });
  document.getElementById("login").addEventListener("submit", async (e) => {
    e.preventDefault();
    const user = document.getElementById("user").value.trim();
    const pwd = document.getElementById("pin").value;
    const ricorda = document.getElementById("ricordami").checked;
    if (modo === "registrati" && pwd !== document.getElementById("pin2").value) {
      msg.innerHTML = `<div class="alert ko">Le due password non coincidono.</div>`;
      return;
    }
    btn.disabled = true;
    try {
      const r = await rpc(modo === "registrati" ? "registrati" : "accedi_utente",
        { p_username: user, p_password: pwd, p_ricordami: ricorda })
        .catch((err) => { throw rpcMancante(err) ? new Error("Accesso non disponibile: l'admin deve aggiornare il database") : err; });
      if (!r.ok) throw new Error(r.errore);
      authSet({ id: r.player_id, pin: r.token, nome: r.nome }, ricorda);
      await caricaProfili();
      await caricaDati();
      if (!S.leghe?.length && location.hash !== "#/leghe") location.hash = "#/leghe";
      else dopo();
    } catch (err) {
      msg.innerHTML = `<div class="alert ko">${esc(err.message)}</div>`;
      btn.disabled = false;
    }
  });
}

/* rose d'asta inviate da tutti (l'asta e' gia' avvenuta dal vivo: niente di segreto) */
function listaAsta(st, membri) {
  const budget = st.budget ?? S.league.asta_regole?.budget;
  const inviate = Object.fromEntries((st.inviate || []).map((x) => [x.player_id, x]));
  return `<div class="list">` + membri.map((g) => {
    const x = inviate[g.id];
    const voci = x ? x.piloti.map((p) => `${esc(abbr(p.nome))} ${fmt(p.prezzo)}`)
      .concat(x.team ? [`${esc(x.team)} ${fmt(x.prezzo_team)}`] : []) : [];
    const speso = x ? x.piloti.reduce((s, p) => s + (+p.prezzo || 0), 0) + (+x.prezzo_team || 0) : 0;
    const sfora = x && budget != null && speso > budget;
    return `<div class="row">
      ${avatarHTML(g.nome, "width:34px;height:34px;font-size:15px;border-radius:10px")}
      <div class="grow"><div class="name">${esc(nick(g.nome))}</div>
        <div class="meta">${x ? voci.join(" · ") : "non ancora inviata"}</div></div>
      ${x ? `<div class="right"><div class="pts num ${sfora ? "minus" : ""}">${fmt(speso)}</div><div class="gap">${sfora ? "⚠ sforato" : "crediti"}</div></div>`
          : `<span class="chip ko">—</span>`}
    </div>`;
  }).join("") + `</div>`;
}

// risposta negativa di una funzione della lega: accesso scaduto -> si rientra
function erroreAccesso(box, r) {
  const scaduto = /scadut|errat/i.test(r.errore || "");
  if (scaduto) authSet(null);
  box.innerHTML = `<div class="alert ko">${esc(r.errore)}</div>${scaduto
    ? `<button class="btn ghost block" onclick="location.reload()">Accedi di nuovo</button>` : ""}`;
}

async function editorAsta(player, cred, asta, L) {
  const box = document.getElementById("asta-box");
  let saved = null;
  try {
    const r = await rpc("lega_my_asta", cred);
    if (!r.ok) return erroreAccesso(box, r);
    saved = r.rosa;
  } catch (e) {
    box.innerHTML = `<div class="alert ko">${esc(e.message)}</div>`;
    return;
  }
  const reg = S.league.asta_regole || {};
  const budget = asta.budget ?? reg.budget ?? 1000;
  const nP = asta.n_piloti ?? reg.n_piloti ?? 3;
  const nT = asta.n_team ?? reg.n_team ?? 1;
  const listino = (tipo) => (asta.listino || []).filter((x) => x.tipo === tipo).map((x) => x.nome);
  const listP = listino("pilota"), listT = listino("team");
  // piloti e team esclusivi: quelli dichiarati dagli altri non si possono scegliere
  // (con le formule B e C un pilota si blocca solo al limite, o mai; il team sempre)
  const maxP = asta.max_proprietari === undefined ? 1 : asta.max_proprietari;
  const presi = {};
  for (const x of asta.inviate || []) {
    if (x.player_id === player.id) continue;
    x.piloti.forEach((p) => (presi[p.nome] ||= []).push(x.nome));
    if (x.team) (presi[x.team] ||= []).push(x.nome);
  }
  // [bloccato, scritta accanto al nome]
  const statoPreso = (nome, team) => {
    const chi = presi[nome] || [], limite = team ? 1 : maxP;
    if (!chi.length) return [false, ""];
    if (limite === 1) return [true, ` · preso da ${nick(chi[chi.length - 1])}`];
    const di = chi.length > 2 ? `${chi.length} giocatori` : chi.map(nick).join(" e ");
    return [limite != null && chi.length >= limite, ` · già di ${di}${limite ? ` (${chi.length}/${limite})` : ""}`];
  };
  // scelte correnti: piloti 0..nP-1, poi il team
  const sel = Array.from({ length: nP }, (_, i) => ({
    nome: saved?.piloti?.[i]?.nome || "", prezzo: saved?.piloti?.[i] ? String(saved.piloti[i].prezzo) : "" }));
  if (nT > 0) sel.push({ nome: saved?.team || "", prezzo: saved?.team ? String(saved.prezzo_team ?? "") : "", team: true });
  const firma = (v) => JSON.stringify(v.map((x) => [x.nome, x.prezzo]));
  let inviata = saved ? firma(sel) : null;
  const intero = (s) => /^\d{1,5}$/.test(String(s).trim());

  const riga = (x, i) => {
    const lista = x.team ? listT : listP;
    const altri = new Set(sel.filter((y, j) => j !== i && !!y.team === !!x.team).map((y) => y.nome));
    return `<div class="asta-row">
      <select class="input" data-i="${i}" aria-label="${x.team ? "Team" : "Pilota " + (i + 1)}">
        <option value="">${x.team ? "Scegli il team…" : `Scegli il pilota ${i + 1}…`}</option>
        ${lista.map((n) => {
          const [bloccato, scritta] = statoPreso(n, x.team);
          return `<option value="${esc(n)}" ${n === x.nome ? "selected" : ""} ${bloccato || altri.has(n) ? "disabled" : ""}>${esc(n)}${
            esc(scritta)}</option>`;
        }).join("")}
      </select>
      <input class="input cr num" data-i="${i}" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="5"
        placeholder="crediti" aria-label="Crediti spesi" value="${esc(x.prezzo)}">
    </div>`;
  };

  // totale, avviso tetto e pulsante: aggiornati a ogni tasto senza ridisegnare i campi
  const aggiorna = () => {
    const speso = sel.reduce((s, x) => s + (intero(x.prezzo) ? +x.prezzo : 0), 0);
    const completa = sel.every((x) => x.nome && intero(x.prezzo));
    const oltre = speso - budget;
    box.querySelector("#asta-tot").innerHTML = `
      <div class="asta-tot"><span>Speso <b class="num">${fmt(speso)}</b></span>
        <span>Residuo <b class="num ${oltre > 0 ? "minus" : ""}">${fmt(budget - speso)}</b> su ${fmt(budget)}</span></div>
      ${oltre > 0 ? `<div class="alert ko">⚠️ <b>Superi il tetto di ${fmt(oltre)} crediti.</b> Controlla i prezzi: puoi inviare lo stesso, ma l'admin vedrà l'avviso.</div>` : ""}`;
    const btn = box.querySelector("#asta-send");
    const cambiata = firma(sel) !== inviata;
    btn.disabled = !completa || !cambiata;
    btn.textContent = !completa ? "Completa piloti, team e crediti"
      : inviata ? (cambiata ? "Aggiorna rosa d'asta" : "Rosa d'asta già inviata") : "Invia rosa d'asta";
  };

  const render = (msg = "") => {
    box.innerHTML = `
      ${msg}
      ${saved ? `<div class="alert ok">✓ Rosa d'asta inviata il ${esc(fDateTime(new Date(saved.submitted_at)))}</div>`
              : `<div class="alert info">Indica i ${nP} piloti${nT ? " e il team" : ""} che hai preso all'asta e i crediti spesi per ognuno.</div>`}
      <div class="field"><label>Piloti</label></div>
      ${sel.filter((x) => !x.team).map((x) => riga(x, sel.indexOf(x))).join("")}
      ${nT ? `<div class="field" style="margin-top:6px"><label>Team</label></div>${riga(sel[nP], nP)}` : ""}
      <div id="asta-tot"></div>
      <button class="btn block" id="asta-send" style="margin-top:12px"></button>
      <p class="muted small center" style="margin:10px 0 0">Puoi correggerla finché l'asta di <b>${esc(L.nome)}</b> è aperta.
        Vale per le formazioni dopo l'import dell'admin dell'app.</p>`;
    box.querySelectorAll("select[data-i]").forEach((s) => s.addEventListener("change", () => {
      sel[+s.dataset.i].nome = s.value;
      render();                  // aggiorna i piloti disabilitati negli altri campi
    }));
    box.querySelectorAll("input[data-i]").forEach((inp) => inp.addEventListener("input", () => {
      sel[+inp.dataset.i].prezzo = inp.value.trim();
      aggiorna();
    }));
    box.querySelector("#asta-send").addEventListener("click", invia);
    aggiorna();
  };

  const invia = async () => {
    const btn = box.querySelector("#asta-send");
    btn.disabled = true;
    btn.textContent = "Invio…";
    const piloti = sel.filter((x) => !x.team).map((x) => ({ nome: x.nome, prezzo: +x.prezzo }));
    const team = sel.find((x) => x.team);
    try {
      const r = await rpc("lega_submit_asta", { ...cred, p_piloti: piloti,
        p_team: team ? team.nome : null, p_prezzo_team: team ? +team.prezzo : null });
      if (!r.ok) throw new Error(r.errore);
      saved = { piloti, team: team?.nome, prezzo_team: team ? +team.prezzo : null, submitted_at: r.submitted_at };
      inviata = firma(sel);
      render(`<div class="alert ok"><b>Fatto!</b> Rosa d'asta inviata: ${fmt(r.speso)} crediti spesi.</div>`);
      rpc("lega_asta_stato", cred).then((st) => {
        const el = document.getElementById("asta-list");
        if (el && st.ok) el.innerHTML = listaAsta(st, membriDi(L));
      });
    } catch (e) {
      render(`<div class="alert ko">${esc(e.message)}</div>`);
    }
  };
  render();
}

/* formula A: niente da inviare, si vede la propria squadra (titolari fissi + team) */
async function squadraAutomatica(cred, lineup, L) {
  const box = document.getElementById("lineup-box");
  let rosa = null;
  try {
    const r = await rpc("lega_my_lineup", { ...cred, p_round: lineup.round });
    if (!r.ok) return erroreAccesso(box, r);
    rosa = r.rosa;
  } catch (e) {
    box.innerHTML = `<div class="alert ko">${esc(e.message)}</div>`;
    return;
  }
  if (!rosa || (rosa.piloti || []).length < 2) {
    box.innerHTML = `<div class="alert info">La tua rosa in <b>${esc(L.nome)}</b> non è ancora valida:
      dopo l'asta della lega l'admin dell'app la importa, poi la formazione è automatica.</div>`;
    return;
  }
  const seasonP = Object.fromEntries(S.season.piloti.map((p) => [p.nome, p]));
  box.innerHTML = `
    <div class="alert ok">✓ <b>Formazione automatica.</b> In ${esc(L.nome)} non serve inviarla: i tuoi piloti e il tuo team sono sempre schierati.</div>
    ${rosa.piloti.map((p) => {
      const info = riderInfo(p.nome);
      return `<div class="pick" style="cursor:default">
        ${racenum(info.numero)}
        <div class="grow"><div class="name" style="font-weight:700">${esc(p.nome)}</div>
          <div class="meta muted small">${esc(info.team)} · ${fmt(seasonP[p.nome]?.tot ?? 0)} pt in stagione</div></div>
        <span class="role tit">Titolare</span></div>`;
    }).join("")}
    ${rosa.team ? `<div class="pick" style="cursor:default;margin-top:8px">
        <span class="racenum" style="background:${teamColor(rosa.team)};color:#fff">T</span>
        <div class="grow"><div class="name" style="font-weight:700">${esc(rosa.team)}</div>
          <div class="meta muted small">Team · sempre schierato</div></div>
        <span class="role tit">Team</span></div>` : ""}
    <p class="muted small center" style="margin:10px 0 0">Senza riserva: se un pilota salta la gara restano i punti già fatti nel weekend.</p>`;
}

async function editorFormazione(player, cred, lineup, L, aggiornaStato) {
  const box = document.getElementById("lineup-box");
  let saved = null, valida = null;
  try {
    const r = await rpc("lega_my_lineup", { ...cred, p_round: lineup.round });
    if (!r.ok) return erroreAccesso(box, r);
    saved = r.lineup;
    valida = r.rosa;                    // rosa valida in QUESTA lega (dopo l'import dell'asta)
  } catch (e) {
    box.innerHTML = `<div class="alert ko">${esc(e.message)}</div>`;
    return;
  }
  if (!valida || (valida.piloti || []).length < 3) {
    box.innerHTML = `<div class="alert info">La tua rosa in <b>${esc(L.nome)}</b> non è ancora valida:
      dopo l'asta della lega l'admin dell'app la importa, poi qui schieri la formazione.</div>`;
    return;
  }
  const rosa = {
    piloti: valida.piloti.map((p) => ({ nome: p.nome, numero: riderInfo(p.nome).numero, team: riderInfo(p.nome).team })),
    team: valida.team ? { nome: valida.team } : null,
  };
  const nomi = rosa.piloti.map((p) => p.nome);
  // riserva iniziale: quella salvata, altrimenti quella dell'ultimo GP (se la lega e'
  // quella mostrata), altrimenti il terzo pilota
  const rose = L.lega_id === legaCorrente()?.lega_id ? S.league.rose : {};
  const ultime = Object.keys(rose).map(Number).sort((a, b) => b - a)
    .map((r) => rose[r].find((x) => x.giocatore === player.nome)).filter(Boolean);
  let riserva = saved?.riserva || (ultime[0] && nomi.includes(ultime[0].riserva) ? ultime[0].riserva : nomi[2]);
  const seasonP = Object.fromEntries(S.season.piloti.map((p) => [p.nome, p]));

  const render = (msg = "") => {
    const cambiata = !saved || saved.riserva !== riserva;
    box.innerHTML = `
      ${msg}
      ${saved ? `<div class="alert ok">✓ Formazione inviata il ${esc(fDateTime(new Date(saved.submitted_at)))}</div>`
              : `<div class="alert info">Non hai ancora inviato la formazione per questo GP.</div>`}
      <div class="field"><label>Tocca un pilota per mandarlo in panchina</label></div>
      ${rosa.piloti.map((p) => {
        const bench = p.nome === riserva;
        return `<button type="button" class="pick ${bench ? "bench" : ""}" data-n="${esc(p.nome)}">
          ${racenum(p.numero)}
          <div class="grow"><div class="name" style="font-weight:700">${esc(p.nome)}</div>
            <div class="meta muted small">${esc(p.team)} · ${fmt(seasonP[p.nome]?.tot ?? 0)} pt in stagione</div></div>
          <span class="role ${bench ? "ris" : "tit"}">${bench ? "Riserva" : "Titolare"}</span>
        </button>`;
      }).join("")}
      ${rosa.team ? `<div class="pick" style="cursor:default;margin-top:8px">
          <span class="racenum" style="background:${teamColor(rosa.team.nome)};color:#fff">T</span>
          <div class="grow"><div class="name" style="font-weight:700">${esc(rosa.team.nome)}</div>
            <div class="meta muted small">Team · sempre schierato</div></div>
          <span class="role tit">Team</span></div>` : ""}
      <button class="btn block" id="send" style="margin-top:16px" ${cambiata ? "" : "disabled"}>
        ${saved ? (cambiata ? "Aggiorna formazione" : "Formazione già inviata") : "Invia formazione"}</button>
      <p class="muted small center" style="margin:10px 0 0">Puoi cambiarla fino alla deadline. La riserva entra da sola se un titolare non corre.</p>`;
    box.querySelectorAll(".pick[data-n]").forEach((b) => b.addEventListener("click", () => {
      riserva = b.dataset.n;
      render();
    }));
    box.querySelector("#send").addEventListener("click", invia);
  };

  const invia = async () => {
    const btn = box.querySelector("#send");
    btn.disabled = true;
    btn.textContent = "Invio…";
    const tit = nomi.filter((n) => n !== riserva);
    try {
      const r = await rpc("lega_submit_lineup", { ...cred, p_round: lineup.round,
        p_tit1: tit[0], p_tit2: tit[1], p_riserva: riserva });
      if (!r.ok) throw new Error(r.errore);
      saved = { tit1: tit[0], tit2: tit[1], riserva, submitted_at: r.submitted_at };
      render(`<div class="alert ok"><b>Fatto!</b> ${esc(L.nome)}: titolari ${esc(tit.join(" e "))}, riserva ${esc(riserva)}.</div>`);
      aggiornaStato();
    } catch (e) {
      render(`<div class="alert ko">${esc(e.message)}</div>`);
    }
  };
  render();
}

/* ======================================================== SEGNALAZIONI */
// eventi che gli script non leggono dai PDF (caselle gialle del foglio GP): li
// segnalano i giocatori e segnalazioni.py li porta nel foglio. Stesso elenco in
// segnalazioni.py e supabase/schema.sql.
const EVENTI = [
  { k: "cadute_prove", s: "Prove", l: "Caduta", p: "p_caduta_prove" },
  { k: "ostacolo_prove", s: "Prove", l: "Ha ostacolato un pilota", p: "p_ostacolo_prove" },
  { k: "cadute_qual", s: "Qualifiche", l: "Caduta in Q1/Q2", p: "p_caduta_qual" },
  { k: "ostacolo_qual", s: "Qualifiche", l: "Ha ostacolato un pilota", p: "p_ostacolo_qual" },
  { k: "pen_griglia", s: "Qualifiche", l: "Penalità in griglia", p: "p_pen_griglia" },
  { k: "pen_gp_succ", s: "Sprint", l: "Penalità per il GP successivo", p: "p_spr_pen_next" },
  { k: "gesto", s: "Premi", l: "Gesto iconico", p: "p_gesto_iconico" },
  { k: "strage", s: "Premi", l: "Strage (tira giù altri piloti)", p: "p_strage" },
  { k: "comportamento", s: "Premi", l: "Comportamento scorretto", p: "p_comportamento" },
];
const EVENTO = Object.fromEntries(EVENTI.map((e) => [e.k, e]));
const puntiReg = (param) => {
  for (const s of S.league.regolamento.sezioni) {
    const v = s.voci.find((x) => x.parametro === param);
    if (v) return v.valore;
  }
  return null;
};
const etichettaEvento = (k) => {
  const e = EVENTO[k];
  return e ? (e.s === "Premi" ? e.l : `${e.l} · ${e.s.toLowerCase()}`) : k;
};

// GP con segnalazioni aperte: dalla deadline delle formazioni (fine countdown)
// a 5 giorni dopo (come _segnalazioni_aperte in schema.sql)
function roundSegnalazioni() {
  const now = Date.now();
  return S.league.calendario.find((c) => c.deadline && !c.importato &&
    now >= +new Date(c.deadline) && now <= +new Date(c.deadline) + 5 * 864e5) || null;
}

function segnalaCard() {
  const c = sbOK() && roundSegnalazioni();
  return c ? `<a class="card pad seg-card" href="#/segnala">
      <span class="seg-ico">🚨</span>
      <div class="grow"><div class="name">Segnalazioni · GP ${esc(c.gp)}</div>
        <div class="meta muted small" id="seg-count">Cadute, penalità, premi: segnala quello che vedi</div></div>
      <span class="chip accent">Segnala →</span></a>` : "";
}

function contaSegnalazioni() {
  const c = sbOK() && roundSegnalazioni();
  if (!c) return;
  rpc("segnalazioni_stato", { p_round: c.round }).then((st) => {
    const n = (st.eventi || []).length, el = document.getElementById("seg-count");
    if (el && n) el.textContent = `${n} ${n === 1 ? "evento segnalato" : "eventi segnalati"} finora · tocca per aggiungere`;
  }).catch(() => {});
}

async function viewSegnala() {
  setTab("home");
  const titolo = `<h1 class="page-title">Segnalazioni</h1>`;
  const c = roundSegnalazioni();
  if (!sbOK() || !c) {
    view.innerHTML = `${titolo}<div class="card pad"><div class="alert info">
      ${sbOK() ? "Le segnalazioni si aprono alla chiusura delle formazioni e restano aperte per tutto il weekend."
               : "Le segnalazioni dall'app non sono ancora attive."}</div></div>`;
    return;
  }
  const auth = authGet();
  const player = utente();              // le segnalazioni sono sui piloti: valgono per tutte le leghe
  view.innerHTML = `${titolo}
    <p class="page-sub">Round ${c.round} · <b>GP ${esc(c.gp)}</b> · eventi che i PDF ufficiali non riportano</p>
    ${player ? `<p class="page-sub" style="margin-top:-12px">Ciao <b>${esc(nick(player.nome))}</b> · <button class="linkbtn" id="logout">Esci</button></p>` : ""}
    ${player ? `<div class="card pad" id="seg-form"></div>` : loginHTML()}
    <div class="alert info" style="margin-top:12px">Contano dopo il ricalcolo di fine weekend. Se più giocatori segnalano
      la stessa cosa conta <b>una volta sola</b>: se succede di nuovo, usa <b>+1</b>.</div>
    <div class="section-title"><span>Segnalato finora</span></div>
    <div class="card" id="seg-list"><div class="loading" style="padding:30px 0"><div class="spinner"></div></div></div>`;
  document.getElementById("logout")?.addEventListener("click", async () => { await esci(); viewSegnala(); });
  if (!player) attivaLogin(viewSegnala);

  let st = { eventi: [] };
  let scelta = { pilota: "", campo: "" };
  const lista = document.getElementById("seg-list");
  const form = document.getElementById("seg-form");
  const mia = (ev) => player && ev.chi.find((x) => x.player_id === player.id);

  const invia = async (pilota, campo, n, okMsg) => {
    try {
      const r = await rpc("segnala", { p_player: player.id, p_pin: auth.pin, p_round: c.round,
        p_pilota: pilota, p_campo: campo, p_n: n });
      if (!r.ok) throw new Error(r.errore);
      await carica();
      return `<div class="alert ok">${okMsg}</div>`;
    } catch (e) {
      return `<div class="alert ko">${esc(e.message)}</div>`;
    }
  };

  const disegnaLista = () => {
    const ev = st.eventi || [];
    if (!ev.length) { lista.innerHTML = `<div class="empty">Ancora nessuna segnalazione per questo GP</div>`; return; }
    lista.innerHTML = `<div class="list">${ev.map((e) => {
      const pt = puntiReg(EVENTO[e.campo]?.p), io = mia(e), info = riderInfo(e.pilota);
      return `<div class="row seg-row">
        ${racenum(info.numero)}
        <div class="grow"><div class="name">${esc(e.pilota)}</div>
          <div class="meta">${esc(etichettaEvento(e.campo))}${e.n > 1 ? ` <b>×${e.n}</b>` : ""}${
            pt != null ? ` · <span class="${sign(pt)}">${fmtS(pt * e.n)} pt</span>` : ""}</div>
          <div class="meta muted small">${e.chi.map((x) => esc(nick(x.nome)) + (x.n > 1 ? " ×" + x.n : "")).join(", ")}</div></div>
        ${player ? `<div class="seg-act">
          ${io ? "" : `<button class="btn sm ghost" data-p="${esc(e.pilota)}" data-k="${esc(e.campo)}" data-n="${e.n}">Confermo</button>`}
          ${e.n < 9 ? `<button class="btn sm" data-p="${esc(e.pilota)}" data-k="${esc(e.campo)}" data-n="${e.n + 1}" title="È successo un'altra volta">+1</button>` : ""}
          ${io ? `<button class="btn sm ghost" data-p="${esc(e.pilota)}" data-k="${esc(e.campo)}" data-n="0">Togli</button>` : ""}
        </div>` : ""}
      </div>`;
    }).join("")}</div>`;
  };

  const disegnaForm = (msg = "") => {
    if (!form) return;
    const gruppi = [...new Set(EVENTI.map((e) => e.s))];
    const piloti = S.league.piloti.slice().sort((a, b) => a.nome.localeCompare(b.nome));
    form.innerHTML = `${msg}
      <div class="field"><label for="seg-pilota">Pilota</label>
        <select class="input" id="seg-pilota"><option value="">Scegli il pilota…</option>
          ${piloti.map((p) => `<option value="${esc(p.nome)}" ${p.nome === scelta.pilota ? "selected" : ""}>${
            esc(p.nome)}${p.numero != null ? " #" + esc(p.numero) : ""} · ${esc(p.team)}</option>`).join("")}
        </select></div>
      <div class="field"><label>Cosa è successo</label>
        ${gruppi.map((g) => `<div class="seg-grp"><small>${esc(g)}</small><div class="seg-chips">
          ${EVENTI.filter((e) => e.s === g).map((e) => {
            const pt = puntiReg(e.p);
            return `<button type="button" class="seg-chip ${scelta.campo === e.k ? "on" : ""}" data-k="${e.k}">
              ${esc(e.l)}${pt != null ? ` <span class="${sign(pt)}">${fmtS(pt)}</span>` : ""}</button>`;
          }).join("")}</div></div>`).join("")}</div>
      <button class="btn block" id="seg-send" ${scelta.pilota && scelta.campo ? "" : "disabled"}>Segnala</button>`;
    form.querySelector("#seg-pilota").addEventListener("change", (e) => { scelta.pilota = e.target.value; disegnaForm(); });
    form.querySelectorAll(".seg-chip").forEach((b) => b.addEventListener("click", () => {
      scelta.campo = scelta.campo === b.dataset.k ? "" : b.dataset.k;
      disegnaForm();
    }));
    form.querySelector("#seg-send").addEventListener("click", async (e) => {
      e.target.disabled = true;
      e.target.textContent = "Invio…";
      const gia = (st.eventi || []).find((x) => x.pilota === scelta.pilota && x.campo === scelta.campo);
      const testo = `${esc(scelta.pilota)} · ${esc(etichettaEvento(scelta.campo))}`;
      if (gia && mia(gia)) {
        disegnaForm(`<div class="alert info">Hai già segnalato ${testo}. Se è successo di nuovo, tocca <b>+1</b> nella lista.</div>`);
        return;
      }
      // gia' segnalato da altri: e' la stessa cosa, mi aggiungo senza aumentare il numero
      const m = await invia(scelta.pilota, scelta.campo, gia ? gia.n : 1,
        gia ? `<b>Confermato:</b> ${testo} (l'aveva già segnalato ${esc(gia.chi.map((x) => x.nome).join(", "))})`
            : `<b>Segnalato:</b> ${testo}`);
      if (m.includes("alert ok")) scelta = { pilota: "", campo: "" };
      disegnaForm(m);
    });
  };

  const carica = async () => {
    st = await rpc("segnalazioni_stato", { p_round: c.round });
    disegnaLista();
  };

  lista.addEventListener("click", async (e) => {
    const b = e.target.closest("button[data-k]");
    if (!b || !player) return;
    b.disabled = true;
    const n = +b.dataset.n, testo = `${esc(b.dataset.p)} · ${esc(etichettaEvento(b.dataset.k))}`;
    const m = await invia(b.dataset.p, b.dataset.k, n,
      n === 0 ? `Tolta la tua segnalazione: ${testo}` : `<b>Fatto:</b> ${testo}${n > 1 ? " ×" + n : ""}`);
    disegnaForm(m);
  });

  disegnaForm();
  try { await carica(); }
  catch (e) { lista.innerHTML = `<div class="empty">Segnalazioni non disponibili: l'admin deve aggiornare il database.</div>`; }
}

/* ========================================================== CALENDARIO */
function viewCalendario() {
  setTab("calendario");
  const { current } = nextRaces();
  const oggi = new Date();
  view.innerHTML = `
    <h1 class="page-title">Calendario</h1>
    <p class="page-sub">${S.league.calendario.length} GP · deadline formazioni il giovedì alle ${esc(fDateTime(new Date(S.league.calendario[0].deadline)).split(" ").pop())}</p>
    <div class="card"><div class="list">${S.league.calendario.map((c) => {
      const cls = c.importato ? "done" : current && c.round === current.round ? "next" : dayDate(c.data) < oggi ? "past" : "";
      const tag = c.importato ? `<span class="chip ok">Risultati</span>`
        : current && c.round === current.round ? `<span class="chip accent">Prossimo</span>` : "";
      const inner = `
        <div class="rnd"><span><small>R</small>${c.round}</span></div>
        <div class="grow"><div class="name">GP ${esc(c.gp)}</div>
          <div class="meta">${esc(c.circuito)} · ${esc(fDate(dayDate(c.data), { weekday: "short", day: "numeric", month: "short" }))}${c.sprint ? " · Sprint" : ""}</div></div>
        <div class="right">${tag}</div>`;
      return c.importato ? `<a class="row cal-row ${cls}" href="#/gp/${c.round}">${inner}</a>`
                         : `<div class="row cal-row ${cls}">${inner}</div>`;
    }).join("")}</div></div>`;
}

/* ========================================================= REGOLAMENTO */
function viewRegolamento() {
  setTab("regolamento");
  const reg = S.league.regolamento;
  const tabella = (t, titolo) => `
    <div class="section-title"><span>${titolo}</span></div>
    <div class="card"><div class="pts-grid">${Object.entries(t).map(([k, v]) =>
      `<div><small>${k}°</small><b class="num">${fmt(v)}</b></div>`).join("")}</div></div>`;
  view.innerHTML = `
    <h1 class="page-title">Regolamento</h1>
    <p class="page-sub">Tutti i bonus e malus in vigore, letti dal file della lega</p>
    <a class="btn ghost block" href="regolamento.pdf" target="_blank" rel="noopener">📄 Apri il regolamento completo (PDF)</a>
    ${tabella(reg.tab_gara, "Punti gara")}
    ${tabella(reg.tab_sprint, "Punti sprint")}
    ${tabella(reg.tab_team, "Classifica team del weekend")}
    ${reg.sezioni.map((s) => `
      <div class="section-title"><span>${esc(s.titolo.replace(/^[A-Z]\.\s*/, ""))}</span></div>
      <div class="card">${s.voci.map((v) => `
        <div class="rule">
          <div class="grow">${esc(v.descrizione)}${v.note ? `<small>${esc(v.note)}</small>` : ""}</div>
          <div class="val num ${v.soglia || v.valore == null || typeof v.valore !== "number" ? "" : sign(v.valore)}">
            ${v.valore == null ? "" : typeof v.valore === "number" ? (v.soglia ? fmt(v.valore) : fmtS(v.valore)) : esc(v.valore)}</div>
        </div>`).join("")}</div>`).join("")}
    <div class="section-title"><span>Rose in base ai giocatori</span></div>
    <div class="card pad">
      <div class="formula-opt"><span class="formula-k">≤${SOGLIA_FORMULA}</span>
        <span class="grow"><b>Fino a ${SOGLIA_FORMULA} giocatori: 3 piloti + team</b><small>Ogni pilota è di un solo giocatore. La formazione si invia per ogni GP: 2 titolari e la riserva.</small></span></div>
      <p class="muted small" style="margin:14px 0 4px">Da 8 a 11 giocatori l'admin della lega sceglie prima dell'asta una di queste formule:</p>
      ${Object.keys(FORMULE).map((k) => `<div class="formula-opt ${formulaDi(legaCorrente()) === k ? "on" : ""}">${formulaHTML(k)}</div>`).join("")}
      <p class="muted small" style="margin:12px 0 0">In tutte il team è sempre di un solo giocatore e il tetto di crediti è lo stesso.</p>
    </div>`;
}

/* ============================================================= PROFILO */
// foto scelta dal telefono -> quadrato 256x256 in JPEG (tagliato al centro)
function fotoQuadrata(file) {
  return new Promise((ok, ko) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const lato = Math.min(img.naturalWidth, img.naturalHeight);
      const c = document.createElement("canvas");
      c.width = c.height = 256;
      c.getContext("2d").drawImage(img, (img.naturalWidth - lato) / 2, (img.naturalHeight - lato) / 2,
        lato, lato, 0, 0, 256, 256);
      URL.revokeObjectURL(url);
      let q = 0.85, dati = c.toDataURL("image/jpeg", q);
      while (dati.length > 110000 && q > 0.4) dati = c.toDataURL("image/jpeg", (q -= 0.15));
      ok(dati);
    };
    img.onerror = () => { URL.revokeObjectURL(url); ko(new Error("Immagine non leggibile")); };
    img.src = url;
  });
}

async function viewProfilo() {
  setTab("profilo");
  const titolo = `<h1 class="page-title">Profilo</h1>`;
  if (!sbOK()) {
    view.innerHTML = `${titolo}<div class="card pad"><div class="alert info">L'accesso dall'app non è ancora attivo.</div></div>`;
    return;
  }
  const auth = authGet();
  const player = utente();
  if (!player) {
    view.innerHTML = `${titolo}<p class="page-sub">Entra per schierare, segnalare e personalizzare il tuo profilo</p>${loginHTML()}`;
    attivaLogin(viewProfilo);
    return;
  }
  await caricaProfili();
  if (!authGet()) return viewProfilo();  // accesso scaduto
  const prof = S.profili?.[player.id] || {};
  let foto = prof.foto || null;
  const pos = S.standings.tabella.find((r) => r.nome === player.nome);
  const conGettone = auth.pin.startsWith("t:");

  view.innerHTML = `${titolo}
    <div class="card pad profilo">
      <div class="profilo-head">
        <button type="button" class="profilo-foto" id="foto-btn" aria-label="Cambia foto"></button>
        <div class="grow">
          <div class="name" id="nick-vis"></div>
          <div class="meta muted small">${esc(player.nome)}${pos && legaCorrente() ? ` · ${pos.pos}° in ${esc(legaCorrente().nome)} · ${fmt(pos.tot)} pt` : ""}</div>
          <div class="profilo-azioni"><button type="button" class="linkbtn" id="foto-cambia">Cambia foto</button>
            <button type="button" class="linkbtn" id="foto-togli">Togli foto</button></div>
        </div>
      </div>
      <input type="file" id="foto-file" accept="image/*" hidden>
      <form id="prof-form">
        <div class="field"><label for="nick">Nickname</label>
          <input class="input" id="nick" maxlength="20" placeholder="${esc(player.nome)}" value="${esc(prof.nickname || "")}"></div>
        <p class="muted small" style="margin:-4px 0 12px">Nickname e foto li vedono i giocatori delle tue leghe che hanno fatto l'accesso. Il tuo nome utente resta <b>${esc(player.nome)}</b>.</p>
        <div id="prof-msg"></div>
        <button class="btn block" type="submit" ${conGettone ? "" : "disabled"}>Salva profilo</button>
      </form>
    </div>
    <div class="section-title"><span>Cambia password</span></div>
    <div class="card pad">
      <form id="pwd-form">
        <div class="field"><label for="pwd-old">Password attuale</label>
          <input class="input" id="pwd-old" type="password" autocomplete="current-password" required></div>
        <div class="field"><label for="pwd-new">Nuova password</label>
          <input class="input" id="pwd-new" type="password" autocomplete="new-password" minlength="6" maxlength="64" required placeholder="Almeno 6 caratteri"></div>
        <div class="field"><label for="pwd-new2">Ripeti la nuova password</label>
          <input class="input" id="pwd-new2" type="password" autocomplete="new-password" minlength="6" maxlength="64" required></div>
        <div id="pwd-msg"></div>
        <button class="btn ghost block" type="submit" ${conGettone ? "" : "disabled"}>Cambia password</button>
      </form>
    </div>
    ${conGettone ? "" : `<div class="alert info" style="margin-top:12px">Profilo e password si attivano quando l'admin aggiorna il database.</div>`}
    <a class="btn ghost block" href="#/leghe" style="margin-top:16px">🏆 Le mie leghe</a>
    <button class="btn ghost block" id="logout" style="margin-top:10px">Esci</button>
    <p class="muted small center" style="margin:10px 0 0">${authRicordato() ? "Accesso ricordato su questo dispositivo." : "L'accesso finisce quando chiudi l'app."}</p>`;

  const disegna = () => {
    const nickVal = document.getElementById("nick").value.trim();
    document.getElementById("nick-vis").textContent = nickVal || player.nome;
    document.getElementById("foto-btn").innerHTML = foto ? `<img src="${esc(foto)}" alt="">`
      : `<span style="background:${playerColor(player.nome)}">${esc((nickVal || player.nome)[0])}</span>`;
    document.getElementById("foto-togli").hidden = !foto;
  };
  disegna();
  const file = document.getElementById("foto-file");
  const scegli = () => conGettone && file.click();
  document.getElementById("foto-btn").addEventListener("click", scegli);
  document.getElementById("foto-cambia").addEventListener("click", scegli);
  document.getElementById("foto-togli").addEventListener("click", () => { foto = null; disegna(); });
  document.getElementById("nick").addEventListener("input", disegna);
  file.addEventListener("change", async () => {
    const msg = document.getElementById("prof-msg");
    if (!file.files[0]) return;
    try { foto = await fotoQuadrata(file.files[0]); msg.innerHTML = `<div class="alert info">Foto pronta: tocca <b>Salva profilo</b>.</div>`; }
    catch (e) { msg.innerHTML = `<div class="alert ko">${esc(e.message)}</div>`; }
    file.value = "";
    disegna();
  });

  document.getElementById("prof-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const msg = document.getElementById("prof-msg");
    const btn = e.target.querySelector("button[type=submit]");
    btn.disabled = true;
    try {
      const r = await rpc("salva_profilo", { p_player: player.id, p_pin: auth.pin,
        p_nickname: document.getElementById("nick").value.trim(), p_foto: foto });
      if (!r.ok) throw new Error(r.errore);
      await caricaProfili();
      msg.innerHTML = `<div class="alert ok">✓ Profilo salvato.</div>`;
    } catch (err) {
      msg.innerHTML = `<div class="alert ko">${esc(err.message)}</div>`;
    }
    btn.disabled = false;
  });

  document.getElementById("pwd-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const msg = document.getElementById("pwd-msg");
    const nuova = document.getElementById("pwd-new").value;
    if (nuova !== document.getElementById("pwd-new2").value) {
      msg.innerHTML = `<div class="alert ko">Le due password nuove non coincidono.</div>`;
      return;
    }
    const btn = e.target.querySelector("button[type=submit]");
    btn.disabled = true;
    try {
      const ricorda = authRicordato();
      const r = await rpc("cambia_password", { p_player: player.id, p_attuale: document.getElementById("pwd-old").value,
        p_nuova: nuova, p_ricordami: ricorda });
      if (!r.ok) throw new Error(r.errore);
      authSet({ id: player.id, pin: r.token, nome: player.nome }, ricorda);
      e.target.reset();
      msg.innerHTML = `<div class="alert ok">✓ Password cambiata. Gli altri dispositivi dovranno rifare l'accesso.</div>`;
    } catch (err) {
      msg.innerHTML = `<div class="alert ko">${esc(err.message)}</div>`;
    }
    btn.disabled = false;
  });

  document.getElementById("logout").addEventListener("click", async () => { await esci(); viewProfilo(); });
}

/* =============================================================== LEGHE */
// le mie leghe (tocca per entrarci), crea, entra con il codice; per la lega
// corrente: codice invito, membri, asta (solo admin), esci dalla lega
async function viewLeghe() {
  setTab("leghe");
  const titolo = `<h1 class="page-title">Leghe</h1>`;
  if (!sbOK()) {
    view.innerHTML = `${titolo}<div class="card pad"><div class="alert info">Le leghe dall'app non sono ancora attive.</div></div>`;
    return;
  }
  const u = utente();
  if (!u) {
    view.innerHTML = `${titolo}<p class="page-sub">Accedi o registrati: poi crei una lega o entri in quella dei tuoi amici con il codice invito</p>${loginHTML()}`;
    attivaLogin(viewLeghe);
    return;
  }
  view.innerHTML = `${titolo}<div class="loading"><div class="spinner"></div></div>`;
  await caricaLeghe();
  if (!authGet()) return viewLeghe();    // accesso scaduto
  const leghe = S.leghe || [];
  const L = legaCorrente();
  const auth = authGet();
  const cred = (l) => ({ p_player: u.id, p_pin: auth.pin, p_lega: l.lega_id });

  // formula: solo con piu' di 7 giocatori (o se e' gia' stata scelta), prima dell'asta
  const tanti = !!L?.formula && !L.excel && L.membri.length > SOGLIA_FORMULA;
  const fAtt = formulaDi(L);
  const manca = tanti && fAtt === "standard";
  const sceglie = tanti && L.sono_admin && !L.asta_iniziata;
  const boxFormula = tanti || fAtt !== "standard" ? `
    <div class="section-title"><span>Formula della lega</span></div>
    <div class="card pad">
      <p class="muted small" style="margin:0 0 10px">${sceglie
        ? `Siete in ${L.membri.length}: con più di ${SOGLIA_FORMULA} giocatori scegli come fare le rose. Si può cambiare finché l'asta non inizia.`
        : manca ? `Siete in ${L.membri.length}: prima dell'asta l'admin sceglie una di queste formule.`
        : L.asta_iniziata ? "L'asta è iniziata: la formula non si può più cambiare."
        : "Formula scelta dall'admin. Può cambiare finché l'asta non inizia."}</p>
      ${Object.keys(FORMULE).filter((k) => sceglie || manca || k === fAtt).map((k) => sceglie
        ? `<button type="button" class="formula-opt ${k === fAtt ? "on" : ""}" data-f="${k}" aria-pressed="${k === fAtt}">${formulaHTML(k)}</button>`
        : `<div class="formula-opt ${k === fAtt ? "on" : ""}">${formulaHTML(k)}</div>`).join("")}
      <p class="muted small" style="margin:10px 0 0">In tutte il team è sempre di un solo giocatore.</p>
      ${sceglie ? `<button type="button" class="btn block" id="formula-ok" style="margin-top:12px" disabled>${manca ? "Scegli una formula" : "Formula salvata"}</button>` : ""}
      <div id="formula-msg"></div>
    </div>` : "";

  const dettaglio = L ? `
    <div class="section-title"><span>${esc(L.nome)}</span></div>
    <div class="card pad">
      <div class="field"><label>Codice invito</label></div>
      <div class="codice-invito"><b class="num">${esc(L.codice)}</b>
        <button type="button" class="btn sm" id="condividi">Condividi</button></div>
      <p class="muted small" style="margin:8px 0 0">Chi lo inserisce in <b>Entra in una lega</b> si unisce a ${esc(L.nome)} (${L.membri.length} su massimo ${L.max_giocatori ?? 7} giocatori).</p>
    </div>
    <div class="card"><div class="list">${L.membri.map((m) => `<div class="row">
        ${avatarHTML(m.nome, "width:34px;height:34px;font-size:15px;border-radius:10px")}
        <div class="grow"><div class="name">${esc(m.nickname || m.nome)}${m.player_id === u.id ? ' <span class="chip accent">tu</span>' : ""}</div>
          <div class="meta">${m.nickname ? esc(m.nome) + " · " : ""}${m.player_id === L.admin ? "admin della lega" : "giocatore"}</div></div>
      </div>`).join("")}</div></div>
    ${boxFormula}
    ${L.sono_admin && !L.excel ? `
    <div class="section-title"><span>Asta della lega</span></div>
    <div class="card pad">
      <div class="alert ${L.asta_aperta ? "ok" : "info"}">${L.asta_aperta
        ? "<b>Asta aperta</b>: i giocatori dichiarano piloti, team e crediti da <a href=\"#/formazione\">Asta e Formazione</a>."
        : manca ? "Asta chiusa. Prima di aprirla scegli la formula della lega, qui sopra."
        : "Asta chiusa. Aprila quando avete fatto l'asta: ognuno dichiara la sua rosa dall'app."}</div>
      <div class="notif-btns" style="margin-top:10px">
        <button type="button" class="btn sm" id="asta-on" ${manca && !L.asta_aperta ? "disabled" : ""}>${L.asta_aperta ? "Chiudi asta" : "Apri asta"}</button>
        <button type="button" class="btn ghost sm" id="asta-svuota">Svuota rose inviate</button></div>
      <div id="asta-msg"></div>
      <p class="muted small" style="margin:10px 0 0">Dopo l'asta l'admin dell'app rende valide le rose: da lì si schierano le formazioni.</p>
    </div>` : ""}
    ${L.excel ? "" : `<button class="btn ghost block" id="esci-lega" style="margin-top:12px">Esci da ${esc(L.nome)}</button>
      <div id="esci-msg"></div>`}` : "";

  view.innerHTML = `${titolo}
    <p class="page-sub">Ciao <b>${esc(nick(u.nome))}</b> · ${leghe.length
      ? (leghe.length > 1 ? "tocca una lega per vederne risultati e classifica" : "la tua lega")
      : "non sei ancora in nessuna lega"}</p>
    ${leghe.length ? `<div class="card"><div class="list">${leghe.map((l) => {
      const on = L && l.lega_id === L.lega_id;
      return `<button type="button" class="row lega-row ${on ? "on" : ""}" data-l="${esc(l.lega_id)}">
        <span class="lega-ico">🏆</span>
        <div class="grow"><div class="name">${esc(l.nome)}</div>
          <div class="meta">${l.membri.length}/${l.max_giocatori ?? 7} giocatori${l.sono_admin ? " · sei l'admin" : ""}${
            l.asta_aperta ? " · asta aperta" : ""}${l.rosa_valida ? "" : " · rosa non ancora valida"}</div></div>
        ${on ? `<span class="chip accent">attuale</span>` : `<span class="chip">entra →</span>`}
      </button>`;
    }).join("")}</div></div>` : ""}
    ${dettaglio}
    <div class="section-title"><span>Entra in una lega</span></div>
    <div class="card pad"><form id="f-entra" class="inline-form">
        <input class="input" id="codice" placeholder="Codice invito" maxlength="12" autocapitalize="characters" spellcheck="false" required>
        <button class="btn" type="submit">Entra</button></form>
      <div id="entra-msg"></div></div>
    <div class="section-title"><span>Crea una lega</span></div>
    <div class="card pad"><form id="f-crea" class="inline-form">
        <input class="input" id="nome-lega" placeholder="Nome della lega" minlength="3" maxlength="30" required>
        <button class="btn" type="submit">Crea</button></form>
      <div id="crea-msg"></div>
      <p class="muted small" style="margin:10px 0 0">Ne diventi l'admin: inviti gli amici con il codice e apri tu l'asta.
        Piloti, team e regolamento sono uguali in tutte le leghe. Fino a 11 giocatori: oltre ${SOGLIA_FORMULA} scegli tu come fare le rose.</p></div>
    <button class="btn ghost block" id="logout" style="margin-top:16px">Esci dall'account</button>`;

  view.querySelectorAll(".lega-row").forEach((b) => b.addEventListener("click", () => setLega(b.dataset.l, "#/")));
  document.getElementById("logout").addEventListener("click", async () => { await esci(); viewLeghe(); });

  const form = (id, msgId, fn) => document.getElementById(id).addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector("button");
    const msg = document.getElementById(msgId);
    btn.disabled = true;
    try { await fn(); } catch (err) { msg.innerHTML = `<div class="alert ko">${esc(err.message)}</div>`; }
    btn.disabled = false;
  });
  form("f-entra", "entra-msg", async () => {
    const r = await rpc("unisciti_lega", { p_player: u.id, p_pin: auth.pin, p_codice: document.getElementById("codice").value });
    if (!r.ok) throw new Error(r.errore);
    await caricaLeghe();
    await setLega(r.lega.lega_id, "#/");
  });
  form("f-crea", "crea-msg", async () => {
    const r = await rpc("crea_lega", { p_player: u.id, p_pin: auth.pin, p_nome: document.getElementById("nome-lega").value });
    if (!r.ok) throw new Error(r.errore);
    await caricaLeghe();
    lsSet("fm_lega", r.lega.lega_id);
    await caricaDati();
    viewLeghe();                         // resta qui: si vede subito il codice da condividere
  });

  if (!L) return;
  document.getElementById("condividi")?.addEventListener("click", async () => {
    const testo = `Entra nella mia lega FantaMotoGP "${L.nome}": codice invito ${L.codice}`;
    const url = location.href.split("#")[0] + "#/leghe";
    try {
      if (navigator.share) await navigator.share({ title: "FantaMotoGP", text: testo, url });
      else { await navigator.clipboard.writeText(`${testo}\n${url}`); document.getElementById("condividi").textContent = "Copiato ✓"; }
    } catch { /* condivisione annullata */ }
  });
  const asta = (aperta, svuota) => async () => {
    if (svuota && !confirm("Cancellare le rose d'asta inviate in questa lega?")) return;
    const r = await rpc("lega_asta_imposta", { ...cred(L), p_aperta: aperta, p_svuota: svuota }).catch((e) => ({ ok: false, errore: e.message }));
    if (!r.ok) { document.getElementById("asta-msg").innerHTML = `<div class="alert ko">${esc(r.errore)}</div>`; return; }
    viewLeghe();
  };
  // scelta della formula: si tocca, poi si salva
  let fScelta = fAtt;
  view.querySelectorAll("button.formula-opt").forEach((b) => b.addEventListener("click", () => {
    fScelta = b.dataset.f;
    view.querySelectorAll("button.formula-opt").forEach((x) => {
      x.classList.toggle("on", x === b);
      x.setAttribute("aria-pressed", x === b);
    });
    const ok = document.getElementById("formula-ok");
    ok.disabled = fScelta === fAtt;
    ok.textContent = fScelta === fAtt ? "Formula salvata" : `Scegli la formula ${fScelta}`;
  }));
  document.getElementById("formula-ok")?.addEventListener("click", async (e) => {
    e.target.disabled = true;
    const r = await rpc("lega_formula_imposta", { ...cred(L), p_formula: fScelta }).catch((err) => ({ ok: false, errore: err.message }));
    if (r.ok) return viewLeghe();
    document.getElementById("formula-msg").innerHTML = `<div class="alert ko" style="margin:12px 0 0">${esc(r.errore)}</div>`;
    e.target.disabled = false;
  });
  document.getElementById("asta-on")?.addEventListener("click", asta(!L.asta_aperta, false));
  document.getElementById("asta-svuota")?.addEventListener("click", asta(L.asta_aperta, true));
  document.getElementById("esci-lega")?.addEventListener("click", async () => {
    if (!confirm(`Uscire da ${L.nome}? La tua rosa d'asta e le formazioni in questa lega vengono cancellate.`)) return;
    const r = await rpc("esci_lega", cred(L)).catch((e) => ({ ok: false, errore: e.message }));
    if (!r.ok) { document.getElementById("esci-msg").innerHTML = `<div class="alert ko">${esc(r.errore)}</div>`; return; }
    lsSet("fm_lega", null);
    await caricaLeghe();
    await caricaDati();
    viewLeghe();
  });
}

/* ============================================================== router */
async function route() {
  clearInterval(S.timer);
  if (S.chart) { S.chart.destroy(); S.chart = null; }
  const [page, a, b] = location.hash.replace(/^#\/?/, "").split("/").map(decodeURIComponent);
  try {
    switch (page) {
      case "classifica": viewClassifica(a); break;
      case "stagione": await viewStagione(false); break;
      case "gp": await viewGP(a, b); break;
      case "squadre": viewSquadre(a); break;
      case "formazione": await viewFormazione(); break;
      case "segnala": await viewSegnala(); break;
      case "calendario": viewCalendario(); break;
      case "regolamento": viewRegolamento(); break;
      case "profilo": await viewProfilo(); break;
      case "leghe": await viewLeghe(); break;
      default: await viewHome();
    }
  } catch (e) {
    console.error(e);
    view.innerHTML = `<div class="card pad"><div class="alert ko">Errore: ${esc(e.message)}</div></div>`;
  }
  window.scrollTo(0, 0);
}

/* ---------------------------------------------------------------- tema */
function applyTheme(t) {
  if (t) document.documentElement.dataset.theme = t;
  else delete document.documentElement.dataset.theme;
}
applyTheme(lsGet("fm_theme"));
document.getElementById("theme-btn").addEventListener("click", () => {
  const dark = document.documentElement.dataset.theme
    ? document.documentElement.dataset.theme === "dark"
    : matchMedia("(prefers-color-scheme: dark)").matches;
  const t = dark ? "light" : "dark";
  lsSet("fm_theme", t);
  applyTheme(t);
  // pagine con grafico (i colori del grafico vengono dal tema)
  if (/^#\/(classifica|stagione)/.test(location.hash) || (stagioneFinita() && /^(#\/?)?$/.test(location.hash))) route();
});

/* ---------------------------------------------------------------- avvio */
const SPLASH_MIN_MS = 900;
const splashStart = Date.now();
function hideSplash() {
  const el = document.getElementById("splash");
  if (!el) return;
  setTimeout(() => {
    el.classList.add("via");
    setTimeout(() => el.remove(), 600);
  }, Math.max(0, SPLASH_MIN_MS - (Date.now() - splashStart)));
}

// all'avvio: chi ha ancora il PIN salvato (versione vecchia dell'app) passa a un
// gettone di sessione senza rifare l'accesso; poi account, leghe, nickname e foto
// aggiornati (se cambia la lega mostrata, ricarico i suoi dati)
async function avvioAccesso() {
  const a = authGet();
  if (!a || !sbOK()) return;
  if (!a.pin.startsWith("t:")) {
    try {
      const r = await rpc("accedi", { p_player: a.id, p_password: a.pin, p_ricordami: authRicordato() });
      if (r.ok) authSet({ id: a.id, pin: r.token, nome: a.nome }, authRicordato());
      else return;
    } catch { return; }
  }
  const base = S.base;
  const cambiate = await caricaProfili();
  if (!cambiate) return;
  await caricaDati().catch(() => {});
  // ridisegno la pagina (non durante la compilazione di un form)
  if (S.base !== base || !/^#\/(formazione|segnala|profilo|leghe)/.test(location.hash)) route();
}

(async function init() {
  try {
    S.config = await getJSON("data/config.json").catch(() => ({}));
    if (authGet()) {
      // ultima copia nel telefono: la lega giusta si vede subito, anche offline
      S.leghe = lsGet("fm_leghe");
      S.io = lsGet("fm_profili")?.io || null;
      aggiornaProfili();
    }
    await caricaDati();
  } catch (e) {
    view.innerHTML = `<div class="card pad"><div class="alert ko">Impossibile caricare i dati (${esc(e.message)}).</div></div>`;
    hideSplash();
    return;
  }
  window.addEventListener("hashchange", route);
  iconaProfilo();
  await route();
  hideSplash();
  avvioAccesso();
  if ("serviceWorker" in navigator && location.protocol !== "file:") {
    // a ogni apertura controlla se e' stata pubblicata una versione nuova; se il
    // service worker cambia, ricarica una volta la pagina per mostrarla subito
    const avevaSW = !!navigator.serviceWorker.controller;
    let ricaricata = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (avevaSW && !ricaricata) { ricaricata = true; location.reload(); }
    });
    navigator.serviceWorker.register("sw.js", { updateViaCache: "none" })
      .then((reg) => reg.update()).catch(() => {});
  }
})();
