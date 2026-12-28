// Conti Cassero: spese, costi fissi, tasse del forfettario, costo della giornata e dei cantieri.
// Legge i dati del Diario di Posa (tabella records) senza mai modificarli; scrive solo in conti_records e nel bucket "social" (dove stanno le foto degli scontrini).

import { preparaFoto, leggiTesto, datiScontrino } from './scontrino.js';

const CFGC = window.CONTI_CONFIG || {};
const sb = window.supabase.createClient(CFGC.supabaseUrl, CFGC.supabaseAnonKey);

/* ---------- utilità ---------- */
const $ = s => document.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const n2 = v => { const x = typeof v === 'number' ? v : parseFloat(String(v ?? '').replace(',', '.')); return Number.isFinite(x) ? x : 0; };
const sum = (a, f) => a.reduce((t, x) => t + n2(f(x)), 0);
const iso = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const pd = s => { const [y, m, d] = String(s).split('-').map(Number); return new Date(y, (m || 1) - 1, d || 1); };
const TODAY = iso(new Date());
const addDays = (s, n) => { const d = pd(s); d.setDate(d.getDate() + n); return iso(d); };
const daysBetween = (a, b) => Math.round((pd(b) - pd(a)) / 864e5);
const MESI = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];
const fmtEur = new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' });
const fmtEur0 = new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });
const eur = v => fmtEur.format(n2(v));
const eur0 = v => fmtEur0.format(Math.round(n2(v)));
const pct = v => (Math.round(v * 1000) / 10).toLocaleString('it-IT') + '%';
const giorno = s => pd(s).toLocaleDateString('it-IT', { weekday: 'long', day: 'numeric', month: 'long' });
const breve = s => pd(s).toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit' });
const fmtData = s => pd(s).toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric' });
const nomeMese = k => { const [y, m] = k.split('-'); return MESI[+m - 1] + ' ' + y; };
const shiftMonth = (k, n) => { const [y, m] = k.split('-').map(Number); const d = new Date(y, m - 1 + n, 1); return iso(d).slice(0, 7); };
const uuid = () => crypto.randomUUID ? crypto.randomUUID() : 'id-' + Date.now().toString(36) + Math.random().toString(36).slice(2);
let toastT = 0;
function toast(t) { const el = $('#toast'); el.textContent = t; el.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => el.hidden = true, 2800); }

/* ---------- regole di dominio ---------- */
const CAT = [['materiale', 'Materiale da posa'], ['carburante', 'Carburante'], ['furgone', 'Furgone'], ['pasti', 'Pranzi e pasti'], ['pedaggi', 'Autostrada e parcheggi'], ['attrezzatura', 'Attrezzatura'], ['dpi', 'Abbigliamento e DPI'], ['telefono', 'Telefono e ufficio'], ['assicurazioni', 'Assicurazioni'], ['commercialista', 'Commercialista e banca'], ['social', 'Pubblicità e social'], ['formazione', 'Corsi e fiere'], ['tasse', 'Tasse e INPS pagati (F24)'], ['prelievo', 'Prelievi per te (non sono spese)'], ['altro', 'Altro']];
const catNome = k => (CAT.find(c => c[0] === k) || CAT[CAT.length - 1])[1];
// smistamento automatico delle spese del Diario segnate "altro"
const REGOLE = [[/pranz|bar\b|bar |ristor|pizz|trattor|panin|caff|tola/i, 'pasti'], [/autostr|telepass|pedagg|parchegg|park/i, 'pedaggi'], [/gasolio|diesel|benzin|carbur|eni\b|q8|ip\b|tamoil/i, 'carburante'], [/tagliand|gomm|revision|bollo|assicur|meccanic|carrozz/i, 'furgone']];
const autoCat = m => { if (m.categoria && m.categoria !== 'altro') return m.categoria; const t = `${m.descrizione || ''} ${m.fornitore || ''}`; for (const [re, c] of REGOLE) if (re.test(t)) return c; return m.categoria || 'altro'; };
const FREQ = [['mese', 'al mese', 12], ['trimestre', 'a trimestre', 4], ['semestre', 'a semestre', 2], ['anno', "all'anno", 1], ['biennio', 'ogni 2 anni', 0.5]];
const freqOf = k => FREQ.find(f => f[0] === k) || FREQ[0];
const CFG0 = { aliquota: 15, coeff: 86, inpsFissi: 4460.64, minimale: 18555, inpsAliq: 24, rid35: false, giorni: 220, inpsNeiFissi: true, camerale: 53, inail: 0, consumo: 6.5, gasolio: 1.75, usuraKm: 0, costoOra: 20, inizio: '2027-01-01', saldoIniziale: null, pImposta: 'Imposta sostitutiva', pInps: 'INPS', pAltre: 'Altre tasse' };

/* ---------- stato ---------- */
const S = { uid: null, owner: null, email: '', diario: { lavori: [], interventi: [], movimenti: [], furgone: {}, azienda: {} }, conti: { spese: [], fissi: [], entrate: [], smista: {}, cantieri: {}, pocket: {}, media: [], cfg: {} } };
const UI = { tab: 'home', day: TODAY, mese: TODAY.slice(0, 7), anno: TODAY.slice(0, 4), spesePer: 'mese', cassaPer: 'mese', cantF: 'tutti', repPer: 'mese', repRef: TODAY, caricati: false };
const CFG = () => ({ ...CFG0, ...S.conti.cfg });
// i conti partono da questa data: prima è tutto a zero
const INIZIO = () => CFG().inizio || CFG0.inizio;
// le tasse pagate con F24 escono dal conto, ma nei costi ci sono già come stima: non si contano due volte
const nonTasse = arr => arr.filter(s => s.categoria !== 'tasse' && s.categoria !== 'prelievo');
// i soldi che prendi per te escono dal conto ma non sono un costo dell'attività
const noPrel = arr => arr.filter(s => s.categoria !== 'prelievo');
// lavori del Diario già compresi negli incassi importati dal file Excel: non si contano due volte
const giaSet = () => memo('gia', () => new Set(CFG().giaInExcel || []));
const lavPag = l => l.amm === 'pag' && !giaSet().has(l.key);
// per le fatture fa fede la data di fatturazione (scritta nella scheda del cantiere); se manca, la data del lavoro
const dataFatt = l => S.conti.cantieri[l.key]?.dataFatt || '';
const dataInc = l => dataFatt(l) || l.data;
// incassi registrati in Conti (importati o scritti a mano); tassabili = fatture, gli altri (cashback, versamenti) entrano solo sul conto
const entrateConti = (da, a, tass = true) => S.conti.entrate.filter(e => e.data && e.data >= da && e.data <= a && e.data >= INIZIO() && (e.tassabile !== false) === tass);

const fatturato = x => n2(x.importoCons != null ? x.importoCons : x.importo != null ? x.importo : x.costo);
// calcoli tenuti in memoria fino al prossimo disegno della pagina
let MEMO = new Map();
const memo = (k, f) => { if (!MEMO.has(k)) MEMO.set(k, f()); return MEMO.get(k); };
const lavoriTutti = () => memo('lavori', _lavoriTutti);
function _lavoriTutti() {
  const extra = x => ({ ind: String(x.indirizzo || ''), ore: n2(x.ore), mat: Array.isArray(x.materiali) ? x.materiali : [], gf: Array.isArray(x.giorniFatti) ? x.giorniFatti : [], sf: !!x.soloFeriali });
  const L = S.diario.lavori.map(x => ({ key: 'lavori:' + x.id, data: x.data, fine: x.dataFine && x.dataFine > x.data ? x.dataFine : x.data, nome: x.cliente || '', descr: String(x.installato || x.riferimento || x.note || ''), imp: fatturato(x), amm: x.amm || 'da_cons', all: x.allegati || [], ...extra(x) }));
  const I = S.diario.interventi.filter(i => i.stato !== 'annullato').map(x => { const d = x.dataProg || x.data; return { key: 'interventi:' + x.id, data: d, fine: d, nome: x.cliente || '', descr: String(x.descrizione || ''), imp: fatturato(x), amm: x.amm || 'da_cons', all: x.allegati || [], ...extra(x), gf: [] }; });
  return [...L, ...I].filter(x => x.data && x.data >= INIZIO()).sort((a, b) => b.data.localeCompare(a.data));
}
// giorni lavorati davvero: quelli segnati nel Diario, altrimenti dall'inizio alla fine (senza sabato e domenica se «solo feriali»)
const lavoraIl = (l, d) => l.data <= d && l.fine >= d && (l.gf?.length ? l.gf.includes(d) : !l.sf || ![0, 6].includes(pd(d).getDay()));
function giorniDi(l) {
  if (l.gf?.length) return l.gf.length;
  let n = 0; for (let d = l.data; d <= l.fine; d = addDays(d, 1)) { const w = pd(d).getDay(); if (!l.sf || (w !== 0 && w !== 6)) n++; }
  return Math.max(1, n);
}
const lavoroDi = key => lavoriTutti().find(l => l.key === key);
const lavoroNome = l => l ? `${breve(l.data)} · ${l.nome}${l.descr ? ' · ' + l.descr.slice(0, 40) : ''}` : '';

const tutteSpese = () => memo('spese', _tutteSpese);
function _tutteSpese() {
  const a = S.conti.spese.map(x => ({ ...x, importo: n2(x.importo), fonte: 'conti' }));
  const b = S.diario.movimenti.filter(m => m.tipo !== 'entrata').map(m => {
    const o = S.conti.smista[m.id] || {};
    return { id: m.id, data: m.data, importo: n2(m.importo), categoria: o.categoria || autoCat(m), descrizione: m.descrizione || (m.righe?.length ? m.righe.length + ' articoli' : ''), fornitore: m.fornitore || '', lavoroId: o.lavoroId || '', fissoId: o.fissoId || '', fonte: 'diario' };
  });
  return [...a, ...b].filter(x => x.data && x.data >= INIZIO()).sort((x, y) => y.data.localeCompare(x.data));
}
const variabili = arr => arr.filter(s => !s.fissoId);

function incassato(da, a) {
  const L = lavoriTutti().filter(l => lavPag(l) && dataInc(l) >= da && dataInc(l) <= a);
  const E = S.diario.movimenti.filter(m => m.tipo === 'entrata' && m.data >= da && m.data <= a && m.data >= INIZIO());
  return sum(L, l => l.imp) + sum(E, m => m.importo) + sum(entrateConti(da, a), e => e.importo);
}

// tasse del forfettario su un incassato annuo
// f = parte dell'anno in cui l'attività è aperta (il primo anno i contributi fissi si pagano solo dai mesi di apertura)
function tasse(inc, f = 1) {
  const c = CFG(), r = c.rid35 ? 0.65 : 1;
  const red = inc * c.coeff / 100;
  const fissi = c.inpsFissi * r * f;
  const inps = fissi + Math.max(0, red - c.minimale) * c.inpsAliq / 100 * r;
  const imponibile = Math.max(0, red - inps);
  const imposta = imponibile * c.aliquota / 100;
  return { red, fissi, inps, inpsVar: inps - fissi, imponibile, imposta, tot: inps + imposta };
}
const tVar = inc => { const t = tasse(inc); return t.imposta + t.inpsVar; };
// quanto se ne va in tasse e INPS (esclusi i contributi fissi) per ogni euro in più, a partire da un incassato già fatto
const marginale = base => { const c = CFG(); const t0 = tVar(base); return Math.max(0, (tVar(base + 1000) - t0) / 1000) || c.coeff / 100 * c.aliquota / 100; };
const fissiAnnui = () => sum(S.conti.fissi, f => n2(f.importo) * freqOf(f.freq)[2]) + (CFG().inpsNeiFissi ? tasse(0).fissi : 0);
const fissoGiorno = () => fissiAnnui() / Math.max(1, n2(CFG().giorni));

/* ---------- dati ---------- */
async function trovaOwner() {
  S.owner = S.uid;
  const { data } = await sb.from('membri').select('titolare,ruolo,stato').eq('user_id', S.uid).maybeSingle();
  if (data && data.ruolo === 'titolare' && data.stato === 'attivo' && data.titolare) S.owner = data.titolare;
}
async function tutteLeRighe(q) {
  const rows = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await q().range(from, from + 999);
    if (error) throw error;
    rows.push(...data);
    if (data.length < 1000) break;
  }
  return rows;
}
async function carica() {
  setSync('Aggiorno…');
  try {
    const [dia, con] = await Promise.all([
      tutteLeRighe(() => sb.from('records').select('kind,id,data').eq('user_id', S.owner).eq('deleted', false).in('kind', ['lavori', 'interventi', 'movimenti', 'cfg'])),
      tutteLeRighe(() => sb.from('conti_records').select('kind,id,data').eq('user_id', S.owner).eq('deleted', false)),
    ]);
    const D = { lavori: [], interventi: [], movimenti: [], furgone: {}, azienda: {} };
    for (const r of dia) { if (r.kind === 'cfg') { if (r.id === 'furgone') D.furgone = r.data || {}; if (r.id === 'azienda') D.azienda = r.data || {}; } else D[r.kind].push({ id: r.id, ...r.data }); }
    const K = { spese: [], fissi: [], entrate: [], smista: {}, cantieri: {}, pocket: {}, media: [], cfg: {} };
    for (const r of con) {
      if (r.kind === 'cfg') K.cfg = r.data || {};
      else if (r.kind === 'smista' || r.kind === 'cantieri' || r.kind === 'pocket') K[r.kind][r.id] = r.data || {};
      else if (K[r.kind]) K[r.kind].push({ id: r.id, ...r.data });
    }
    S.diario = D; S.conti = K; UI.caricati = true;
    // prima della partenza si apre già sul primo mese dei conti
    if (!UI.partito) { UI.partito = true; const d0 = INIZIO(); if (TODAY < d0) { UI.day = d0; UI.mese = d0.slice(0, 7); UI.anno = d0.slice(0, 4); UI.repRef = d0; } }
    setSync('');
    setTimeout(() => kmAutomatici(), 1500);
  } catch (e) { console.warn(e); setSync('Non collegato'); toast('Non riesco a leggere i dati. Controlla la connessione.'); }
  render();
}
async function salva(kind, id, data) {
  id = id || uuid();
  const { error } = await sb.from('conti_records').upsert({ user_id: S.owner, kind, id, data, deleted: false, updated_at: new Date().toISOString() });
  if (error) { console.warn(error); toast('Salvataggio non riuscito'); return null; }
  if (kind === 'cfg') S.conti.cfg = data;
  else if (kind === 'smista' || kind === 'cantieri' || kind === 'pocket') S.conti[kind][id] = data;
  else { const a = S.conti[kind], i = a.findIndex(x => x.id === id); const v = { id, ...data }; if (i >= 0) a[i] = v; else a.push(v); }
  render();
  return id;
}
// salvataggio in sottofondo (km automatici): niente avvisi e niente ridisegno a ogni riga
async function salvaZitto(kind, id, data) {
  const { error } = await sb.from('conti_records').upsert({ user_id: S.owner, kind, id, data, deleted: false, updated_at: new Date().toISOString() });
  if (error) { console.warn(error); return null; }
  S.conti[kind][id] = data; MEMO.clear(); return id;
}
async function elimina(kind, id) {
  const { error } = await sb.from('conti_records').update({ deleted: true, updated_at: new Date().toISOString() }).match({ user_id: S.owner, kind, id });
  if (error) { toast('Eliminazione non riuscita'); return false; }
  if (kind === 'smista' || kind === 'cantieri' || kind === 'pocket') delete S.conti[kind][id]; else S.conti[kind] = S.conti[kind].filter(x => x.id !== id);
  render();
  return true;
}
const stripId = ({ id, fonte, ...r }) => r;

// link firmati per le anteprime, chiesti a gruppi e tenuti per un'ora
const URLS = new Map();
async function riempiAnteprime() {
  const els = [...document.querySelectorAll('[data-src-path]')];
  const per = new Map();
  for (const el of els) {
    const k = el.dataset.srcBucket + '|' + el.dataset.srcPath, c = URLS.get(k);
    if (c && c.exp > Date.now()) { el.src = c.url; continue; }
    if (!per.has(el.dataset.srcBucket)) per.set(el.dataset.srcBucket, new Set());
    per.get(el.dataset.srcBucket).add(el.dataset.srcPath);
  }
  for (const [bucket, paths] of per) {
    const { data, error } = await sb.storage.from(bucket).createSignedUrls([...paths], 3600);
    if (error || !data) continue;
    for (const d of data) if (d.signedUrl) URLS.set(bucket + '|' + d.path, { url: d.signedUrl, exp: Date.now() + 3500e3 });
  }
  for (const el of els) { const c = URLS.get(el.dataset.srcBucket + '|' + el.dataset.srcPath); if (c && el.src !== c.url) el.src = c.url; }
}

/* ---------- interfaccia comune ---------- */
const ICON = {
  home: '<path d="M3 11l9-7 9 7M5 9.5V20h5v-6h4v6h5V9.5"/>',
  calendario: '<path d="M4 6h16v14H4zM4 10h16M8 3v4M16 3v4M9 15h2"/>',
  spese: '<path d="M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6M9 16h3"/>',
  fissi: '<path d="M12 3v18M7 7h7.5a3 3 0 0 1 0 6H9.5a3 3 0 0 0 0 6H17"/>',
  cassa: '<path d="M3 7h18v12H3zM3 11h18M7 15h3"/>',
  cantieri: '<path d="M5 3h14v18H5zM12 3v18M5 12h14"/>',
  report: '<path d="M3 21h18M6 17v-5M11 17V5M16 17V9M21 17v-3"/>',
};
const TABS = [['home', 'Home'], ['calendario', 'Calendario'], ['cantieri', 'Cantieri'], ['spese', 'Spese'], ['fissi', 'Fissi'], ['cassa', 'Tasse'], ['report', 'Report']];
function setSync(t) { $('#sync').textContent = t; }
const F = (label, inner) => `<label class="f"><span>${label}</span>${inner}</label>`;
const inp = (name, value, extra = '') => `<input name="${name}" id="f_${name}" value="${esc(value)}" ${extra}>`;
const sel = (name, opts, v) => `<select name="${name}" id="f_${name}">${opts.map(([k, l]) => `<option value="${esc(k)}"${String(k) === String(v ?? '') ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
function opzioniLavori(intorno) {
  const L = lavoriTutti().filter(l => !intorno || Math.abs(daysBetween(intorno, l.data)) <= 120);
  return [['', '— nessun cantiere —'], ...L.map(l => [l.key, lavoroNome(l)])];
}
const nav = (act, label) => `<div class="nav"><button type="button" data-act="${act}" data-arg="-1" aria-label="Precedente">‹</button><b>${esc(label)}</b><button type="button" data-act="${act}" data-arg="1" aria-label="Successivo">›</button></div>`;
const seg = (act, cur, opts) => `<div class="seg" role="group">${opts.map(([k, l]) => `<button type="button" data-act="${act}" data-arg="${k}" aria-pressed="${k === cur}">${esc(l)}</button>`).join('')}</div>`;

let sheetSubmit = null;
function openSheet(title, body, foot, onSubmit) {
  $('#sheetTitle').textContent = title;
  $('#sheetBody').innerHTML = body;
  $('#sheetFoot').innerHTML = foot;
  sheetSubmit = onSubmit;
  const d = $('#sheet'); if (!d.open) d.showModal();
  riempiAnteprime();
}
const closeSheet = () => { const d = $('#sheet'); if (d.open) d.close(); sheetSubmit = null; };
$('#sheetForm').addEventListener('submit', async e => { e.preventDefault(); if (sheetSubmit) { const ok = await sheetSubmit(new FormData(e.target), e.submitter); if (ok !== false) closeSheet(); } });

/* ---------- Home ---------- */
function graficoAnno(y) {
  const mesi = Array.from({ length: 12 }, (_, i) => `${y}-${String(i + 1).padStart(2, '0')}`);
  const sp = noPrel(tutteSpese());
  const D = mesi.map(m => ({ m, ent: incassato(m + '-01', m + '-31'), usc: sum(sp.filter(s => s.data.startsWith(m)), s => s.importo) }));
  const max = Math.max(1, ...D.map(d => Math.max(d.ent, d.usc)));
  const W = 360, H = 170, top = 10, base = 140, cw = W / 12, bw = cw * 0.34;
  const h = v => v / max * (base - top);
  const tacche = [0.5, 1].map(f => `<line x1="0" x2="${W}" y1="${base - (base - top) * f}" y2="${base - (base - top) * f}" class="gr"/><text x="${W}" y="${base - (base - top) * f - 3}" text-anchor="end" class="ax">${eur0(max * f)}</text>`).join('');
  const barre = D.map((d, i) => { const x = i * cw + cw / 2;
    return `<g><title>${nomeMese(d.m)}: entrate ${eur0(d.ent)}, uscite ${eur0(d.usc)}</title>
      <rect x="${x - bw - 1}" y="${base - h(d.ent)}" width="${bw}" height="${h(d.ent)}" rx="2" fill="var(--c5)"/>
      <rect x="${x + 1}" y="${base - h(d.usc)}" width="${bw}" height="${h(d.usc)}" rx="2" fill="var(--c2)"/>
      <text x="${x}" y="${base + 16}" text-anchor="middle" class="ax${d.m === TODAY.slice(0, 7) ? ' cur' : ''}">${MESI[i].slice(0, 1).toUpperCase()}</text></g>`; }).join('');
  const te = sum(D, d => d.ent), tu = sum(D, d => d.usc);
  return { svg: `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Entrate e uscite mese per mese nel ${y}">${tacche}<line x1="0" x2="${W}" y1="${base}" y2="${base}" class="gr0"/>${barre}</svg>`, te, tu };
}
function quickSpesa() {
  return `<section class="card"><h3>Nuova spesa</h3>
    ${btnScontrino('big')}
    <form id="quickSpesa" class="quick" autocomplete="off">
      <div class="grid2">${F('Importo €', '<input name="importo" inputmode="decimal" placeholder="0,00" required>')}${F('Categoria', sel('categoria', CAT, 'materiale').replace('id="f_categoria"', 'id="q_categoria"'))}</div>
      <div class="grid2">${F('Fornitore', '<input name="fornitore" placeholder="es. Würth, Eni, bar">')}${F('Data', `<input name="data" type="date" value="${TODAY}" required>`)}</div>
      <div class="row between"><button class="linkbtn" type="button" data-act="spesa">Più dettagli (cantiere, costo fisso)</button><button class="btn dark" type="submit">Aggiungi</button></div>
    </form></section>`;
}
function tabellaTasse(y) {
  const c = CFG(), corrente = y === TODAY.slice(0, 4);
  const ytd = incassato(y + '-01-01', corrente ? TODAY : y + '-12-31');
  const d1 = INIZIO() > y + '-01-01' && INIZIO().startsWith(y) ? INIZIO() : y + '-01-01', aperti = daysBetween(d1, y + '-12-31') + 1, fr = Math.min(1, aperti / 365);
  const passati = corrente ? Math.max(1, daysBetween(d1, TODAY) + 1) : aperti;
  const proie = corrente && passati > 30 ? ytd / passati * aperti : ytd;
  const bolli = n => 2 * (lavoriTutti().filter(l => lavPag(l) && dataInc(l).startsWith(y) && (!corrente || n || dataInc(l) <= TODAY) && l.imp > 77.47).length + sum(entrateConti(y + '-01-01', corrente && !n ? TODAY : y + '-12-31'), e => n2(e.importo) > 77.47 ? Math.max(1, n2(e.nFatt)) : 0));
  const righe = (inc, prev) => { const t = tasse(inc, fr); return { inps: t.inps, imposta: t.imposta, irpef: 0, camerale: c.camerale, inail: c.inail, bolli: bolli(prev), red: t.red }; };
  const A = righe(ytd, false), B = righe(proie, true);
  const voci = [
    ['imposta', `Imposta sostitutiva ${c.aliquota}%`, `sul reddito (${c.coeff}% dell'incassato) meno l'INPS`],
    ['inps', `INPS artigiani${c.rid35 ? ' (ridotta 35%)' : ''}`, c.rid35 ? `fissi ${eur0(c.inpsFissi * .65 * fr)}${fr < 1 ? ' (dall\'apertura)' : ''} + ${c.inpsAliq}% sopra il minimale, già ridotti del 35%` : 'senza riduzione: se l\'hai chiesta, attivala in basso'],
    ['irpef', 'IRPEF e addizionali', 'nel forfettario non si pagano: le sostituisce l\'imposta sostitutiva'],
    ['camerale', 'Diritto camerale', 'Camera di Commercio, una volta all\'anno'],
    ['inail', 'INAIL artigiano', c.inail ? 'premio annuo' : 'metti l\'importo del tuo avviso INAIL in Impostazioni'],
    ['bolli', 'Bolli sulle fatture', '2 € per ogni fattura sopra 77,47 €; di solito li rimborsa il cliente'],
  ];
  const tot = R => R.imposta + R.inps + R.irpef + R.camerale + R.inail + R.bolli;
  const mostraB = corrente && proie > ytd + 1;
  return `<section class="card"><div class="row between"><h3>Tasse ${esc(y)}</h3><span class="chip warn">stima</span></div>
    <table class="tt"><thead><tr><th>Voce</th><th>${corrente ? 'Finora' : 'Anno'}</th>${mostraB ? '<th>Previsione anno</th>' : ''}</tr></thead><tbody>
    <tr class="sub"><td>Incassato</td><td>${eur0(ytd)}</td>${mostraB ? `<td>${eur0(proie)}</td>` : ''}</tr>
    ${voci.map(([k, l, n]) => `<tr><td>${esc(l)}<small>${esc(n)}</small></td><td class="num">${eur0(A[k])}</td>${mostraB ? `<td class="num">${eur0(B[k])}</td>` : ''}</tr>`).join('')}
    </tbody><tfoot><tr><td>Totale</td><td class="num">${eur0(tot(A))}</td>${mostraB ? `<td class="num">${eur0(tot(B))}</td>` : ''}</tr>
    <tr class="sub"><td>Su ogni 100 € incassati</td><td class="num">${ytd ? eur0(tot(A) / ytd * 100) : '—'}</td>${mostraB ? `<td class="num">${eur0(tot(B) / proie * 100)}</td>` : ''}</tr></tfoot></table>
    <div class="row"><button class="btn sm" type="button" data-act="impostazioni">Impostazioni tasse</button>${c.rid35 ? '' : '<button class="btn sm" type="button" data-act="rid35">Ho la riduzione INPS del 35%</button>'}</div>
  </section>`;
}
function furgoneAssicurazioni(y) {
  const fu = S.diario.furgone || {}, corrente = y === TODAY.slice(0, 4);
  const sp = tutteSpese().filter(s => s.data.startsWith(y) && !s.fissoId);
  const righe = VOCI_FA().map(v => { const x = fissoDiVoce(v); return { v, x, anno: x ? n2(x.importo) * freqOf(x.freq)[2] : 0, scad: x?.scadenza || v[4] }; });
  const varie = [['Carburante', 'carburante'], ['Autostrada e parcheggi', 'pedaggi'], ['Riparazioni e altre spese furgone', 'furgone']].map(([l, k]) => [l, sum(sp.filter(s => s.categoria === k), s => s.importo)]);
  const fis = sum(righe, r => r.anno), vari = sum(varie, r => r[1]);
  const mancano = righe.filter(r => !r.x && r.v[0] !== 'rata').length;
  const riga = r => `<tr class="tap" data-act="voceFA" data-arg="${r.v[0]}"><td>${esc(r.x?.nome || r.v[1])}<small>${r.x ? `${eur(r.x.importo)} ${freqOf(r.x.freq)[1]}` : r.v[0] === 'rata' ? 'solo se paghi una rata o un noleggio' : 'tocca per inserire l\'importo'}${r.scad ? ` · scade ${fmtData(r.scad)}${daysBetween(TODAY, r.scad) >= 0 && daysBetween(TODAY, r.scad) <= 30 ? ' <b class="neg">tra ' + daysBetween(TODAY, r.scad) + ' giorni</b>' : ''}` : ''}</small></td><td class="num">${r.x ? eur0(r.anno) : '<span class="chip warn">inserisci</span>'}</td></tr>`;
  return `<section class="card"><div class="row between"><h3>Furgone e assicurazioni</h3>${fu.targa ? `<span class="chip">${esc((fu.modello || '').toLowerCase().replace(/(^|\s)\S/g, c => c.toUpperCase()))} ${esc(fu.targa)}</span>` : ''}</div>
    <table class="tt"><thead><tr><th>Costi fissi</th><th>All'anno</th></tr></thead><tbody>${righe.map(riga).join('')}</tbody>
    <tfoot><tr><td>Totale fissi</td><td class="num">${eur0(fis)}</td></tr></tfoot></table>
    <table class="tt"><thead><tr><th>Spese del furgone ${esc(y)}${corrente ? ' finora' : ''}</th><th>Totale</th></tr></thead><tbody>
    ${varie.map(([l, v]) => `<tr><td>${esc(l)}</td><td class="num">${eur0(v)}</td></tr>`).join('')}</tbody>
    <tfoot><tr><td>Totale spese</td><td class="num">${eur0(vari)}</td></tr><tr><td>Furgone e assicurazioni ${esc(y)}</td><td class="num">${eur0(fis + vari)}</td></tr></tfoot></table>
    ${mancano ? `<div class="small muted">Mancano ${mancano} importi: inseriscili una volta e finiscono anche nei costi fissi e nel costo di ogni giornata.</div>` : ''}
  </section>`;
}
function ultimiIncassi() {
  const L = lavoriTutti().filter(l => incassatoL(l) && l.imp > 0 && l.data <= TODAY).slice(0, 4);
  if (!L.length) return '';
  return `<section class="card"><div class="row between"><h3>Ultimi incassi: quanto ti è rimasto</h3></div>
    <div class="list">${L.map(l => { const c = contoCantiere(l); return `<button class="item" type="button" data-act="cantiere" data-arg="${esc(l.key)}"><span class="t">${esc(l.nome || 'Senza cliente')}</span><span class="v ${c.mar < 0 ? 'neg' : 'pos'}">${eur0(c.mar)}</span><span class="s">${breve(l.data)} · incassato ${eur0(l.imp)} · costi e tasse ${eur0(c.costi)}${!c.kmOk ? ' · <b class="neg">km?</b>' : ''}</span></button>`; }).join('')}</div>
    <button class="btn sm" type="button" data-act="tab" data-arg="cantieri">Tutti i cantieri</button></section>`;
}
// soldi sul conto: saldo di partenza + incassi − tutto quello che hai pagato (materiale compreso, quando lo compri)
function contoBanca() {
  const c = CFG(), da = INIZIO(), a = TODAY, s0 = c.saldoIniziale;
  const inc = a >= da ? incassato(da, a) : 0;
  const sp = tutteSpese().filter(s => s.data <= a);
  const matSp = sp.filter(s => s.categoria === 'materiale');
  const mat = sum(matSp, s => s.importo), f24 = sum(sp.filter(s => s.categoria === 'tasse'), s => s.importo);
  const prel = sum(sp.filter(s => s.categoria === 'prelievo'), s => s.importo);
  const extra = a >= da ? sum(entrateConti(da, a, false), e => e.importo) : 0;
  const altre = sum(sp, s => s.importo) - mat - f24 - prel;
  // materiale per il magazzino (non collegato a un cantiere) e quanto ne hai già usato nei cantieri, al prezzo pagato
  const perMag = sum(matSp.filter(s => !s.lavoroId), s => s.importo);
  const usato = sum(lavoriTutti().filter(l => l.data <= a), l => contoCantiere(l).mat);
  // tasse maturate nell'anno: imposta e INPS sull'incassato + la parte dei contributi fissi dei giorni passati, meno gli F24 già pagati
  const y = (a >= da ? a : da).slice(0, 4), d1 = (y + '-01-01' > da ? y + '-01-01' : da);
  const giorni = a >= d1 ? daysBetween(d1, a) + 1 : 0;
  const mat_tx = a >= da ? tVar(incassato(y + '-01-01', a)) + (tasse(0).fissi + n2(c.camerale) + n2(c.inail)) * giorni / 365 : 0;
  const f24y = sum(sp.filter(s => s.categoria === 'tasse' && s.data.startsWith(y)), s => s.importo);
  const tx = Math.max(0, mat_tx - f24y);
  const saldo = n2(s0) + inc + extra - mat - altre - f24 - prel;
  return { s0, inc, extra, prel, mat, f24, altre, perMag, usato, mag: Math.max(0, perMag - usato), maturate: mat_tx, f24y, tx, saldo, liberi: saldo - tx, y, partito: a >= da };
}
function cardConto() {
  const b = contoBanca(), d0 = fmtData(INIZIO());
  if (b.s0 == null) return `<section class="card"><h3>Il tuo conto</h3>
    <div class="notice in">I conti partono dal <b>${d0}</b>: quello che c'è prima non si conta. Quel giorno scrivi quanto hai sul conto e da lì l'app ti dice quanto dovresti avere, togliendo il materiale e le spese.</div>
    <button class="btn dark" type="button" data-act="saldo">Scrivi il saldo del conto al ${d0}</button></section>`;
  const r = (t, v, n, cls = '') => `<tr${cls ? ` class="${cls}"` : ''}><td>${t}${n ? `<small>${n}</small>` : ''}</td><td class="num">${v}</td></tr>`;
  return `<section class="card"><div class="row between"><h3>Il tuo conto</h3><button class="linkbtn" type="button" data-act="saldo">Cambia saldo</button></div>
    ${b.partito ? '' : `<div class="notice in">I conti partono dal <b>${d0}</b>.</div>`}
    <table class="tt"><tbody>
    ${r(`Saldo al ${d0}`, eur0(b.s0))}
    ${r('+ Incassato', eur0(b.inc), 'fatture incassate (dal file Excel) e lavori segnati «Incassato» nel Diario')}
    ${b.extra ? r('+ Altre entrate', eur0(b.extra), 'cashback, versamenti: non si pagano tasse') : ''}
    ${r('− Materiale comprato', b.mat ? eur0(-b.mat) : '—', 'tutto quello che hai pagato, anche quello ancora in magazzino')}
    ${r('− Altre spese', b.altre ? eur0(-b.altre) : '—', 'carburante, pasti, furgone, costi fissi pagati…')}
    ${b.f24 ? r('− Tasse e INPS pagati', eur0(-b.f24), 'F24 e INAIL registrati come spesa') : ''}
    ${b.prel ? r('− Prelievi per te', eur0(-b.prel), 'soldi passati a te: non sono spese dell\'attività') : ''}
    </tbody><tfoot>${r('Sul conto dovresti avere', `<span class="${b.saldo < 0 ? 'neg' : ''}">${eur0(b.saldo)}</span>`)}
    ${b.partito ? r(`Da tenere da parte per tasse e INPS ${b.y}`, b.tx ? eur0(-b.tx) : '—', `maturate finora ${eur0(b.maturate)}${b.f24y ? `, già pagati con F24 ${eur0(b.f24y)}` : ''} · stima`, 'sub') : ''}
    ${b.partito ? r('Davvero tuoi', `<span class="${b.liberi < 0 ? 'neg' : 'pos'}">${eur0(b.liberi)}</span>`) : ''}</tfoot></table>
    ${b.perMag ? `<div class="small muted">Materiale per il magazzino: comprato ${eur0(b.perMag)}, usato nei cantieri ${eur0(b.usato)}${b.mag ? `, in magazzino restano circa <b>${eur0(b.mag)}</b>` : ''}. Ogni cantiere paga solo il materiale che ha usato, al prezzo che l'hai pagato.</div>` : '<div class="small muted">Ogni cantiere paga solo il materiale che ha usato, al prezzo che l\'hai pagato.</div>'}
  </section>`;
}
function formSaldo() {
  const c = CFG();
  openSheet('Saldo del conto', `
    <div class="small muted">Quanto c'era sul conto dell'attività il giorno in cui partono i conti. Da lì l'app aggiunge gli incassi e toglie le spese.</div>
    <div class="grid2">${F('Data di partenza', inp('inizio', INIZIO(), 'type="date" required'))}${F('Saldo quel giorno €', inp('saldoIniziale', c.saldoIniziale == null ? '' : n2(c.saldoIniziale).toFixed(2).replace('.', ','), 'inputmode="decimal" placeholder="0,00"'))}</div>`,
    '<button class="btn dark" type="submit">Salva</button>',
    async fd => {
      const v = String(fd.get('saldoIniziale') || '').trim();
      await salva('cfg', 'impostazioni', { ...S.conti.cfg, inizio: fd.get('inizio') || CFG0.inizio, saldoIniziale: v === '' ? null : n2(v) }); toast('Saldo salvato');
    });
}
function avvisoPocket() {
  const P = pocketAnno(TODAY.slice(0, 4));
  if (P.daSpostare < 0.5) return '';
  const r = P.daFare[P.daFare.length - 1];
  return `<section class="card"><h3>Da spostare nei pocket</h3>
    <div class="small muted">${P.daFare.length === 1 ? `Dall'incasso di ${esc(r.nome)} (${eur(r.imp)}):` : `Da ${P.daFare.length} incassi non ancora divisi:`}</div>
    <div class="pkdiv">${P.nomi.map(n => { const v = sum(P.daFare, x => x.P[n] || 0); return v ? `<div><span>${esc(n)}</span><b class="num">${eur(v)}</b></div>` : ''; }).join('')}</div>
    <button class="btn sm" type="button" data-act="tab" data-arg="cassa">Vedi incasso per incasso</button></section>`;
}
function vistaHome() {
  const y = UI.anno, g = graficoAnno(y), saldo = g.te - g.tu;
  return `
  ${quickSpesa()}
  ${avvisoPocket()}
  ${cardConto()}
  <section class="card"><div class="row between"><h3>Entrate e uscite</h3>${nav('anno', y)}</div>
    <div class="kpis light"><div class="kpi"><b class="pos">${eur0(g.te)}</b><span>Entrate</span></div><div class="kpi"><b class="neg">${eur0(g.tu)}</b><span>Uscite</span></div><div class="kpi"><b>${eur0(saldo)}</b><span>Differenza</span></div></div>
    ${g.svg}
    <div class="legend row"><div><s style="background:var(--c5)"></s><span>Entrate (lavori incassati)</span></div><div><s style="background:var(--c2)"></s><span>Uscite (spese registrate)</span></div></div>
  </section>
  ${ultimiIncassi()}
  ${tabellaTasse(y)}
  ${furgoneAssicurazioni(y)}`;
}

/* ---------- Giornata ---------- */
/* ---------- conti per giorno e per periodo (li usano calendario e report) ---------- */
const speseDelGiorno = () => memo('spDate', () => { const M = new Map(); for (const s of nonTasse(variabili(tutteSpese()))) { if (!M.has(s.data)) M.set(s.data, []); M.get(s.data).push(s); } return M; });
function contoGiorno(d) {
  return memo('g:' + d, () => {
    const L = lavoriTutti().filter(l => lavoraIl(l, d)), CC = L.map(contoCantiere);
    // con i km scritti il carburante è già nei viaggi del cantiere
    const sp = speseDelGiorno().get(d) || [], conKm = CC.some(c => c.km);
    // il materiale comprato per il magazzino conta quando lo usi in cantiere, non quando lo compri
    const mag = sp.filter(s => s.categoria === 'materiale' && !s.lavoroId);
    const spC = sp.filter(s => !mag.includes(s) && !(conKm && s.categoria === 'carburante'));
    const q = f => sum(CC, c => f(c) / c.gg);
    const g = { d, L, CC, sp, lavora: L.length > 0, ricavi: sum(L, l => l.imp / giorniDi(l)), daInc: sum(L.filter(l => !incassatoL(l)), l => l.imp / giorniDi(l)),
      viaggi: q(c => c.viaggio), mat: q(c => c.mat), man: q(c => c.manTot), tx: q(c => c.tx), ore: q(c => c.ore), spese: sum(spC, s => s.importo), magazzino: sum(mag, s => s.importo), carbFuori: sp.filter(s => conKm && s.categoria === 'carburante').length };
    g.diretti = g.viaggi + g.mat + g.man + g.spese;
    g.mar = g.ricavi - g.diretti - g.tx - (g.lavora ? fissoGiorno() : 0);
    return g;
  });
}
// primo giorno con dati: prima di allora non si contano nemmeno i costi fissi
const inizioDati = () => INIZIO();
function contoPeriodo(da, a) {
  return memo(`p:${da}:${a}`, () => {
    const fine = a > TODAY ? TODAY : a, da2 = da < inizioDati() ? inizioDati() : da;
    const R = { da, a, fine, ricavi: 0, daInc: 0, viaggi: 0, mat: 0, man: 0, spese: 0, magazzino: 0, tx: 0, ore: 0, giorni: 0, gcal: 0 };
    for (let d = da2; d <= fine; d = addDays(d, 1)) { const g = contoGiorno(d); for (const k of ['ricavi', 'daInc', 'viaggi', 'mat', 'man', 'spese', 'magazzino', 'tx', 'ore']) R[k] += g[k]; if (g.lavora) R.giorni++; R.gcal++; }
    // costi fissi divisi sui giorni di calendario: si pagano anche quando non lavori
    R.fis = fissiAnnui() * R.gcal / 365;
    R.costi = R.viaggi + R.mat + R.man + R.spese + R.fis + R.tx;
    R.resta = R.ricavi - R.costi;
    R.inc = fine >= da ? incassato(da, fine) : 0;
    return R;
  });
}
const lunedi = d => addDays(d, -((pd(d).getDay() + 6) % 7));
const fineMese = k => addDays(iso(new Date(+k.slice(0, 4), +k.slice(5, 7), 1)), -1);
function periodo(t, ref) {
  const y = ref.slice(0, 4), m = +ref.slice(5, 7);
  if (t === 'settimana') { const da = lunedi(ref); return { da, a: addDays(da, 6) }; }
  if (t === 'mese') return { da: ref.slice(0, 7) + '-01', a: fineMese(ref.slice(0, 7)) };
  if (t === 'semestre') return m <= 6 ? { da: y + '-01-01', a: y + '-06-30' } : { da: y + '-07-01', a: y + '-12-31' };
  return { da: y + '-01-01', a: y + '-12-31' };
}
const spostaPeriodo = (t, ref, n) => t === 'settimana' ? addDays(lunedi(ref), 7 * n) : t === 'mese' ? shiftMonth(ref.slice(0, 7), n) + '-01' : t === 'semestre' ? shiftMonth(ref.slice(0, 7), 6 * n) + '-01' : (+ref.slice(0, 4) + n) + '-01-01';
function nomePeriodo(t, ref) {
  const p = periodo(t, ref), y = p.da.slice(0, 4);
  if (t === 'settimana') { const f = d => pd(d).toLocaleDateString('it-IT', { day: 'numeric', month: 'short' }); return `${f(p.da)} – ${f(p.a)} ${p.a.slice(0, 4)}`; }
  if (t === 'mese') return nomeMese(p.da.slice(0, 7));
  if (t === 'semestre') return `${p.da.slice(5, 7) === '01' ? '1°' : '2°'} semestre ${y}`;
  return y;
}
// pezzi interni del periodo per il grafico dell'andamento
function pezzi(t, p) {
  if (t === 'settimana' || t === 'mese') { const out = []; for (let d = p.da; d <= p.a; d = addDays(d, 1)) out.push({ da: d, a: d, lab: t === 'settimana' ? ['L', 'M', 'M', 'G', 'V', 'S', 'D'][(pd(d).getDay() + 6) % 7] : (+d.slice(8) % 5 === 0 || d.slice(8) === '01' ? String(+d.slice(8)) : ''), tit: giorno(d) }); return out; }
  const out = []; for (let k = p.da.slice(0, 7); k <= p.a.slice(0, 7); k = shiftMonth(k, 1)) out.push({ da: k + '-01', a: fineMese(k), lab: MESI[+k.slice(5) - 1].slice(0, 1).toUpperCase(), tit: nomeMese(k) });
  return out;
}
function graficoPezzi(P) {
  const D = P.map(x => ({ ...x, R: contoPeriodo(x.da, x.a), futuro: x.da > TODAY }));
  const max = Math.max(1, ...D.map(d => Math.max(d.R.ricavi, d.R.costi)));
  const W = 360, top = 10, base = 140, H = 160, cw = W / D.length, bw = Math.max(1.5, cw * 0.36);
  const h = v => Math.max(0, v) / max * (base - top);
  const tacche = [0.5, 1].map(f => `<line x1="0" x2="${W}" y1="${base - (base - top) * f}" y2="${base - (base - top) * f}" class="gr"/><text x="${W}" y="${base - (base - top) * f - 3}" text-anchor="end" class="ax">${eur0(max * f)}</text>`).join('');
  const barre = D.map((d, i) => { const x = i * cw + cw / 2;
    return `<g${d.futuro ? ' opacity=".35"' : ''}><title>${esc(d.tit)}: lavoro ${eur0(d.R.ricavi)}, costi e tasse ${eur0(d.R.costi)}, ti resta ${eur0(d.R.resta)}</title>
      <rect x="${x - bw - 0.5}" y="${base - h(d.R.ricavi)}" width="${bw}" height="${h(d.R.ricavi)}" rx="1.5" fill="var(--c5)"/>
      <rect x="${x + 0.5}" y="${base - h(d.R.costi)}" width="${bw}" height="${h(d.R.costi)}" rx="1.5" fill="var(--c2)"/>
      ${d.lab ? `<text x="${x}" y="${base + 15}" text-anchor="middle" class="ax${d.da <= TODAY && d.a >= TODAY ? ' cur' : ''}">${d.lab}</text>` : ''}</g>`; }).join('');
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Lavoro fatto e costi nel periodo">${tacche}<line x1="0" x2="${W}" y1="${base}" y2="${base}" class="gr0"/>${barre}</svg>`;
}
const corto = v => { const a = Math.abs(v), sg = v < 0 ? '−' : '+'; return a >= 1000 ? sg + (a / 1000).toLocaleString('it-IT', { maximumFractionDigits: 1 }) + 'k' : sg + Math.round(a); };

/* ---------- Calendario ---------- */
function vistaCalendario() {
  const k = UI.mese, primo = k + '-01', ultimo = fineMese(k), R = contoPeriodo(primo, ultimo);
  const celle = [];
  for (let d = lunedi(primo); d <= addDays(lunedi(ultimo), 6); d = addDays(d, 1)) {
    const g = contoGiorno(d), dentro = d.startsWith(k), passato = d <= TODAY;
    const val = passato && (g.lavora || g.spese) ? g.mar : null;
    celle.push(`<button type="button" class="cd${dentro ? '' : ' fuori'}${d === TODAY ? ' oggi' : ''}${d === UI.day ? ' sel' : ''}${g.lavora ? ' lav' : ''}" data-act="calDay" data-arg="${d}" aria-label="${esc(giorno(d))}${g.lavora ? ', ' + g.L.length + ' lavori' : ''}${val != null ? ', ti resta ' + eur0(val) : ''}">
      <span class="n">${+d.slice(8)}</span>${val != null ? `<span class="m ${val < 0 ? 'neg' : 'pos'}">${corto(val)}</span>` : g.lavora ? `<span class="m muted">${eur0(g.ricavi)}</span>` : ''}${g.lavora ? '<i></i>' : ''}</button>`);
  }
  return `
  ${nav('mese', nomeMese(k))}
  <div class="kpis light">
    <div class="kpi"><b>${eur0(R.ricavi)}</b><span>Lavoro fatto</span></div>
    <div class="kpi"><b class="${R.resta < 0 ? 'neg' : 'pos'}">${eur0(R.resta)}</b><span>Ti è rimasto</span></div>
    <div class="kpi"><b>${R.giorni}</b><span>Giorni lavorati</span></div>
  </div>
  <section class="card cal">
    <div class="cal-h">${['Lun', 'Mar', 'Mer', 'Gio', 'Ven', 'Sab', 'Dom'].map(x => `<span>${x}</span>`).join('')}</div>
    <div class="cal-g">${celle.join('')}</div>
    <div class="cal-leg"><span><b class="pos">+120</b> ti è rimasto</span><span><b class="neg">−40</b> in perdita</span><span><i class="dot"></i> lavoro in calendario</span></div>
    <button class="btn sm" type="button" data-act="vaiReport">Report di ${esc(nomeMese(k))}</button>
  </section>
  <div id="giorno">${dettaglioGiorno(UI.day)}</div>`;
}
function dettaglioGiorno(d) {
  const g = contoGiorno(d), fg = fissoGiorno(), futuro = d > TODAY;
  return `
  <div class="hero">
    <div class="lbl">${esc(d === TODAY ? 'Oggi, ' + giorno(d) : giorno(d))}${g.lavora ? (futuro ? ' · in programma' : '') : ' · nessun lavoro in calendario'}</div>
    <div class="big num ${g.lavora ? (g.mar < 0 ? 'neg' : 'pos') : ''}">${eur0(g.lavora ? g.mar : -fg - g.spese)}</div>
    <div class="kpis">
      <div class="kpi"><b>${eur0(g.ricavi)}</b><span>Lavoro della giornata</span></div>
      <div class="kpi"><b>${eur0(g.diretti)}</b><span>${g.viaggi + g.mat + g.man ? 'Spese, viaggi, materiale, manodopera' : 'Spese del giorno'}</span></div>
      <div class="kpi"><b>${eur0(fg)}</b><span>Quota costi fissi</span></div>
      <div class="kpi"><b>${eur0(g.tx)}</b><span>Tasse e INPS</span></div>
    </div>
  </div>
  ${!g.lavora ? `<div class="notice">Anche senza lavori la giornata costa <b>${eur0(fg)}</b> di costi fissi${g.spese ? ` più ${eur0(g.spese)} di spese` : ''}.</div>` : ''}
  <section class="card">
    <div class="row between"><h3>Lavori</h3><span class="small muted">dal Diario di Posa</span></div>
    <div class="list">${g.L.map((l, i) => `<button class="item" type="button" data-act="cantiere" data-arg="${esc(l.key)}"><span class="t">${esc(l.nome || 'Senza cliente')}</span><span class="v">${eur(l.imp / giorniDi(l))}</span><span class="s">${esc(l.descr.slice(0, 80))}${giorniDi(l) > 1 ? ` · ${giorniDi(l)} giorni, ${eur0(l.imp)} in tutto` : ''} · ti resta ${eur0(g.CC[i].mar)}${!g.CC[i].km ? ' · <b class="neg">km?</b>' : ''}</span></button>`).join('') || '<div class="small muted">Nessun lavoro in questa data.</div>'}</div>
  </section>
  <section class="card">
    <div class="row between"><h3>Spese del giorno</h3><div class="row">${btnScontrino('sm')}<button class="btn sm" type="button" data-act="spesa" data-arg="${d}">+ Spesa</button></div></div>
    <div class="list">${g.sp.map(rigaSpesa).join('') || '<div class="small muted">Nessuna spesa registrata.</div>'}</div>
    ${g.carbFuori ? '<div class="small muted">Il carburante di oggi è già contato nei viaggi dei cantieri.</div>' : ''}
    ${g.magazzino ? `<div class="small muted">${eur0(g.magazzino)} di materiale per il magazzino: si conta quando lo usi in un cantiere.</div>` : ''}
  </section>`;
}

/* ---------- Report ---------- */
const PERIODI = [['settimana', 'Settimana'], ['mese', 'Mese'], ['semestre', 'Semestre'], ['anno', 'Anno']];
function vistaReport() {
  const t = UI.repPer, ref = UI.repRef, p = periodo(t, ref), R = contoPeriodo(p.da, p.a);
  const refPrima = spostaPeriodo(t, ref, -1), pp = periodo(t, refPrima), Rp = contoPeriodo(pp.da, pp.a);
  const parziale = p.a > TODAY && p.da <= TODAY, futuro = p.da > TODAY;
  const diff = (x, y, buono = 1) => { if (!y || y < 0) return ''; const v = (x - y) / y; return `<span class="${v * buono < 0 ? 'neg' : 'pos'}">${v < 0 ? '▼' : '▲'} ${pct(Math.abs(v))}</span>`; };
  const diffEur = (x, y) => `<span class="${x - y < 0 ? 'neg' : 'pos'}">${x - y < 0 ? '▼' : '▲'} ${eur0(Math.abs(x - y))}</span>`;
  const primaOk = pp.a >= inizioDati();
  const storia = Array.from({ length: 6 }, (_, i) => spostaPeriodo(t, ref, i - 5)).map(r => { const q = periodo(t, r); return { r, nome: nomePeriodo(t, r), R: contoPeriodo(q.da, q.a), futuro: q.da > TODAY, prima: q.a < inizioDati() }; }).filter(x => !x.futuro && !x.prima);
  const maxS = Math.max(1, ...storia.map(x => Math.abs(x.R.resta)), ...storia.map(x => x.R.ricavi));
  const L = lavoriTutti().filter(l => l.data <= p.a && l.fine >= p.da && l.data <= TODAY && l.imp > 0);
  const sp = noPrel(variabili(tutteSpese())).filter(s => s.data >= p.da && s.data <= R.fine);
  const perCat = CAT.map(([k, n]) => [n, sum(sp.filter(s => s.categoria === k), s => s.importo)]).filter(c => c[1] > 0).sort((a, b) => b[1] - a[1]);
  const maxC = perCat[0]?.[1] || 1;
  const righe = [
    ['Lavoro fatto', R.ricavi, `${R.giorni} ${R.giorni === 1 ? 'giorno lavorato' : 'giorni lavorati'}`],
    ['Viaggi casa-cantiere', -R.viaggi, ''], ['Materiale usato nei cantieri', -R.mat, 'dal tuo magazzino, al prezzo di acquisto'], ['Manodopera', -R.man, ''],
    ['Spese', -R.spese, 'pranzi, carburante, autostrada, materiale comprato per un cantiere…'],
    ['Costi fissi', -R.fis, `${R.gcal} giorni su ${eur0(fissiAnnui())} all'anno`],
    ['Tasse e INPS', -R.tx, 'stima'],
  ];
  const c = CFG(), m = marginale(incassato(TODAY.slice(0, 4) + '-01-01', TODAY)), fg = fissoGiorno();
  return `
  ${seg('repPer', t, PERIODI)}
  ${nav('rep', nomePeriodo(t, ref))}
  <div class="hero">
    <div class="lbl">Ti è rimasto${parziale ? ' finora' : ''}${futuro ? ' (periodo non ancora iniziato)' : ''}</div>
    <div class="big num ${R.resta < 0 ? 'neg' : 'pos'}">${eur0(R.resta)}</div>
    ${primaOk ? `<div class="small">${diffEur(R.resta, Rp.resta)} rispetto a ${esc(nomePeriodo(t, refPrima))} (${eur0(Rp.resta)})</div>` : ''}
    <div class="kpis">
      <div class="kpi"><b>${eur0(R.ricavi)}</b><span>Lavoro fatto ${primaOk ? diff(R.ricavi, Rp.ricavi) : ''}</span></div>
      <div class="kpi"><b>${eur0(R.inc)}</b><span>Incassato</span></div>
      <div class="kpi"><b>${eur0(R.costi - R.tx)}</b><span>Costi e spese ${primaOk ? diff(R.costi - R.tx, Rp.costi - Rp.tx, -1) : ''}</span></div>
      <div class="kpi"><b>${eur0(R.tx)}</b><span>Tasse e INPS</span></div>
    </div>
  </div>
  ${p.a < inizioDati() ? `<div class="notice">I tuoi dati partono dal ${fmtData(inizioDati())}: in questo periodo non c'è niente da contare.</div>` : ''}
  <section class="card"><div class="row between"><h3>Andamento</h3><span class="small muted">${t === 'settimana' || t === 'mese' ? 'giorno per giorno' : 'mese per mese'}</span></div>
    ${graficoPezzi(pezzi(t, p))}
    <div class="legend row"><div><s style="background:var(--c5)"></s><span>Lavoro fatto</span></div><div><s style="background:var(--c2)"></s><span>Costi, spese e tasse</span></div></div>
  </section>
  <section class="card"><h3>Conto ${t === 'settimana' ? 'della settimana' : t === 'mese' ? 'del mese' : t === 'semestre' ? 'del semestre' : "dell'anno"}</h3>
    <table class="tt"><tbody>${righe.map(([l, v, n]) => `<tr><td>${esc(l)}${n ? `<small>${esc(n)}</small>` : ''}</td><td class="num">${v ? eur0(v) : '—'}</td></tr>`).join('')}</tbody>
    <tfoot><tr><td>Ti è rimasto</td><td class="num ${R.resta < 0 ? 'neg' : 'pos'}">${eur0(R.resta)}</td></tr>
    ${R.giorni ? `<tr class="sub"><td>Per giorno lavorato</td><td class="num">${eur0(R.resta / R.giorni)}</td></tr>` : ''}
    ${R.ore ? `<tr class="sub"><td>All'ora (${Math.round(R.ore)} ore)</td><td class="num">${eur(R.resta / R.ore)}</td></tr>` : ''}
    ${R.ricavi ? `<tr class="sub"><td>Su ogni 100 € di lavoro</td><td class="num">${eur0(R.resta / R.ricavi * 100)}</td></tr>` : ''}</tfoot></table>
    <div class="small muted">Incassato nel periodo: <b>${eur0(R.inc)}</b>${R.daInc ? ` · lavoro fatto ancora da incassare: <b>${eur0(R.daInc)}</b>` : ''}.${R.magazzino ? ` Materiale comprato per il magazzino: <b>${eur0(R.magazzino)}</b> (si conta quando lo usi in cantiere).` : ''}${parziale ? ' Il periodo non è finito: i conti arrivano fino a oggi.' : ''}</div>
  </section>
  ${storia.length > 1 ? `<section class="card"><h3>Gli ultimi periodi</h3>
    <table class="tt"><thead><tr><th>Periodo</th><th>Lavoro</th><th>Ti resta</th></tr></thead><tbody>
    ${storia.map(x => `<tr class="tap${x.r === ref ? ' cur' : ''}" data-act="repVai" data-arg="${x.r}"><td>${esc(x.nome)}<span class="minibar"><i class="a" style="width:${(x.R.ricavi / maxS * 100).toFixed(1)}%"></i><i class="b ${x.R.resta < 0 ? 'neg' : ''}" style="width:${(Math.abs(x.R.resta) / maxS * 100).toFixed(1)}%"></i></span></td><td class="num">${eur0(x.R.ricavi)}</td><td class="num ${x.R.resta < 0 ? 'neg' : 'pos'}">${eur0(x.R.resta)}</td></tr>`).join('')}
    </tbody></table></section>` : ''}
  ${perCat.length ? `<section class="card"><h3>Spese registrate nel periodo</h3><div class="bars">${perCat.map(([n, v]) => `<div class="bar"><span>${esc(n)}</span><span class="tr"><i style="width:${(v / maxC * 100).toFixed(1)}%"></i></span><span class="num">${eur0(v)}</span></div>`).join('')}</div></section>` : ''}
  <section class="card"><div class="row between"><h3>Cantieri del periodo</h3><span class="small muted">${L.length}</span></div>
    <div class="list">${L.map(l => { const cc = contoCantiere(l); return `<button class="item" type="button" data-act="cantiere" data-arg="${esc(l.key)}"><span class="t">${esc(l.nome || 'Senza cliente')}</span><span class="v ${cc.mar < 0 ? 'neg' : 'pos'}">${eur0(cc.mar)}</span><span class="s">${breve(l.data)} · ${eur0(l.imp)} · <span class="chip ${incassatoL(l) ? 'ok' : 'warn'}">${incassatoL(l) ? 'incassato' : dataFatt(l) ? 'fatturato il ' + breve(dataFatt(l)) : 'da incassare'}</span></span></button>`; }).join('') || '<div class="small muted">Nessun cantiere in questo periodo.</div>'}</div></section>
  <section class="card"><h3>Per andare in pari</h3>
    <div class="kpis light"><div class="kpi"><b>${eur0(fg)}</b><span>Costi fissi per giorno lavorato</span></div><div class="kpi"><b>${eur0(fg / Math.max(0.05, 1 - m))}</b><span>Incasso minimo al giorno</span></div></div>
    <div class="small muted">Costi fissi di ${eur0(fissiAnnui())} all'anno divisi per ${n2(c.giorni)} giorni lavorativi, tenendo conto delle tasse. Viaggi, materiale e spese del giorno vanno sopra.</div></section>
  <button class="btn noprint" type="button" data-act="stampa">Stampa o salva in PDF</button>`;
}
/* ---------- Cantieri: quanto ti resta davvero ---------- */
const normNome = s => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
let prezziCache = { src: null, P: null };
// ultimo prezzo unitario pagato per ogni articolo, dagli acquisti registrati nel Diario
function prezziMateriale() {
  if (prezziCache.src === S.diario.movimenti) return prezziCache.P;
  const P = new Map();
  [...S.diario.movimenti].filter(m => m.tipo !== 'entrata').sort((a, b) => String(a.data || '').localeCompare(String(b.data || '')))
    .forEach(m => (m.righe || []).forEach(r => { const p = n2(r.prezzoUnit); if (r.nome && p > 0) P.set(normNome(r.nome), p); }));
  prezziCache = { src: S.diario.movimenti, P };
  return P;
}
const euroKm = () => { const c = CFG(); return n2(c.consumo) / 100 * n2(c.gasolio) + n2(c.usuraKm); };
// km già scritti per lo stesso indirizzo o lo stesso cliente in un altro cantiere
function kmNoti(l) {
  const ind = normNome(l.ind), nome = normNome(l.nome);
  const altri = lavoriTutti().filter(o => o.key !== l.key && n2(S.conti.cantieri[o.key]?.km) > 0);
  const o = (ind && altri.find(o => normNome(o.ind) === ind)) || (nome && altri.find(o => normNome(o.nome) === nome));
  return o ? n2(S.conti.cantieri[o.key].km) : 0;
}
// i km valgono se calcolati in automatico, scritti a mano (anche 0) o se il mezzo non è tuo
const kmOkX = x => !!(x.noleggio || x.kmAuto || x.kmScritto || n2(x.km) > 0);
const PARTENZA0 = 'Via Ragusa 23, 10137 Torino';
const partenza = () => S.diario.azienda?.indirizzo || PARTENZA0;
/* ---------- km automatici: indirizzo del cantiere → percorso in auto da casa (OpenStreetMap) ---------- */
const geoCache = new Map();
let ultimaGeo = 0, kmInCorso = false;
// ricerca dell'indirizzo su Photon (dati OpenStreetMap); vale solo se il comune trovato è scritto nell'indirizzo
async function geo(ind, comune = true) {
  const k = normNome(ind) + '|' + comune; if (geoCache.has(k)) return geoCache.get(k);
  const att = 1100 - (Date.now() - ultimaGeo); if (att > 0) await new Promise(r => setTimeout(r, att));
  ultimaGeo = Date.now();
  const r = await fetch('https://photon.komoot.io/api/?limit=5&bbox=6.6,36.6,18.6,47.1&q=' + encodeURIComponent(ind)).then(x => x.ok ? x.json() : null).catch(() => null);
  if (r == null) throw new Error('rete');
  const q = ' ' + normNome(ind).replace(/[^a-zà-ù0-9]+/g, ' ') + ' ';
  const dentro = t => t && q.includes(' ' + normNome(t).replace(/[^a-zà-ù0-9]+/g, ' ').trim() + ' ');
  const f = (r.features || []).find(f => f.properties?.countrycode === 'IT' && (!comune || dentro(f.properties.city) || dentro(f.properties.name) || dentro(f.properties.postcode)));
  const v = f ? { lat: f.geometry.coordinates[1], lon: f.geometry.coordinates[0] } : null; geoCache.set(k, v); return v;
}
// toglie dall'indirizzo quello che la mappa non capisce (piano, scala, interno, provincia tra parentesi)
const pulisciInd = ind => String(ind).replace(/\([^)]*\)/g, ' ').replace(/\b\d+\s*[°º]?\s*piano\b.*$/i, ' ').replace(/\b(piano|scala|int\.?|interno|c\/o|presso)\b.*$/i, ' ').replace(/\s+/g, ' ').replace(/[ ,]+$/, '').trim();
async function kmStrada(ind) {
  const a = await geo(partenza()) || { lat: 45.0428837, lon: 7.630316 }; if (!a) return null;
  const p = pulisciInd(ind);
  let b = await geo(p);
  // senza numero civico, se con il numero non la trova
  if (!b) { const s = p.replace(/(,?\s*)\d+[a-z]?(\/[a-z0-9]+)?\b(?!\d{3})/i, '$1').replace(/,\s*,/g, ',').replace(/\s+/g, ' ').trim(); if (s !== p) b = await geo(s); }
  // senza comune scritto: si cerca a Torino
  if (!b && !/[a-z]{3,}\s*$/i.test(p.replace(/^.*\d+[a-z]?\b/i, ''))) b = await geo(p + ', Torino');
  // ultima prova: il paese (dopo il numero civico); i km sono fino al centro, quindi circa
  let circa = false;
  if (!b) { const paese = p.split(/\d+[a-z]?(\/[a-z0-9]+)?\b/i).pop().replace(/^[\s,]+/, '').trim(); if (paese.length > 2 && paese !== p) { b = await geo(paese); circa = !!b; } }
  if (!b) return null;
  const r = await fetch(`https://router.project-osrm.org/route/v1/driving/${a.lon},${a.lat};${b.lon},${b.lat}?overview=false`).then(x => x.ok ? x.json() : null).catch(() => null);
  const m = r?.routes?.[0]?.distance; return m ? { km: Math.round(m / 100) / 10, circa } : null;
}
// calcola i km che mancano, un cantiere alla volta; quelli scritti a mano o col mezzo non tuo non si toccano
async function kmAutomatici(soloKey) {
  if (kmInCorso) return; kmInCorso = true;
  try {
    const L = lavoriTutti().filter(l => (!soloKey || l.key === soloKey) && l.ind.trim().length > 4 && l.data <= addDays(TODAY, 30));
    for (const l of L) {
      const x = S.conti.cantieri[l.key] || {};
      if (!soloKey && (kmOkX(x) || x.kmNonTrovato === 'v4:' + l.ind)) continue;
      // stesso indirizzo già con i km (scritti o calcolati): si riusano senza cercare
      const ind = normNome(pulisciInd(l.ind));
      const gemello = !soloKey && lavoriTutti().find(o => o.key !== l.key && normNome(pulisciInd(o.ind)) === ind && n2(S.conti.cantieri[o.key]?.km) > 0 && !S.conti.cantieri[o.key]?.noleggio);
      const r = gemello ? { km: n2(S.conti.cantieri[gemello.key].km), circa: !!S.conti.cantieri[gemello.key].kmCirca } : await kmStrada(l.ind);
      const d = { ...(S.conti.cantieri[l.key] || {}) };
      if (r == null) { d.kmNonTrovato = 'v4:' + l.ind; } else { d.km = r.km; d.kmCirca = r.circa; d.kmAuto = true; d.kmScritto = false; delete d.kmNonTrovato; }
      await salvaZitto('cantieri', l.key, d);
    }
  } catch (e) { console.warn('km automatici', e); }
  kmInCorso = false; render();
}
const contoCantiere = l => memo('cc:' + l.key, () => _contoCantiere(l));
function _contoCantiere(l) {
  const x = S.conti.cantieri[l.key] || {}, gg = giorniDi(l), P = prezziMateriale();
  // di solito si parte ogni giorno da casa; in trasferta fuori regione si va e si torna una volta e si gira dall'alloggio
  const nol = !!x.noleggio, trasf = !nol && !!x.trasferta, kmLoc = trasf ? n2(x.kmLoc) : 0;
  const km = nol ? 0 : n2(x.km), kmOk = kmOkX(x), viaggi = x.viaggi === '' || x.viaggi == null ? (trasf ? 1 : gg) : n2(x.viaggi);
  const kmTot = km * 2 * viaggi + kmLoc * 2 * gg, viaggio = kmTot * euroKm();
  const matD = l.mat.filter(m => m && m.nome).map(m => { const k = normNome(m.nome), pr = x.prezzi && x.prezzi[k] != null ? x.prezzi[k] : P.get(k); return { nome: m.nome, k, qta: n2(m.qta) || 1, prezzo: pr == null ? null : n2(pr) }; });
  const matX = (x.materiale || []).map(m => ({ nome: m.nome || '', qta: n2(m.qta) || 1, prezzo: n2(m.prezzo) }));
  const mat = sum([...matD, ...matX], m => m.qta * (m.prezzo || 0));
  const man = (x.manodopera || []).map(m => ({ chi: m.chi || '', ore: n2(m.ore), euroOra: n2(m.euroOra) }));
  const manTot = sum(man, m => m.ore * m.euroOra);
  // se i km sono scritti, il carburante è già nei viaggi: gli scontrini di gasolio collegati non si contano due volte
  const coll = nonTasse(variabili(tutteSpese().filter(s => s.lavoroId === l.key)));
  const contate = km ? coll.filter(s => s.categoria !== 'carburante') : coll;
  const sp = sum(contate, s => s.importo);
  const fis = gg * fissoGiorno();
  const tx = l.imp * marginale(incassato(dataInc(l).slice(0, 4) + '-01-01', dataInc(l)));
  const diretti = viaggio + mat + manTot + sp, costi = diretti + fis + tx;
  const ore = l.ore || gg * 8;
  return { x, gg, nol, kmOk, trasf, kmLoc, km, viaggi, kmTot, viaggio, matD, matX, mat, senzaPrezzo: matD.filter(m => m.prezzo == null).length, man, manTot, coll, sp, carbFuori: coll.length - contate.length, fis, tx, diretti, costi, mar: l.imp - costi, ore, oreStimate: !l.ore };
}
const incassatoL = l => l.amm === 'pag';
function vistaCantieri() {
  const y = UI.anno, f = UI.cantF;
  const T = lavoriTutti().filter(l => l.data.startsWith(y) && l.data <= TODAY && l.imp > 0);
  const L = f === 'pag' ? T.filter(incassatoL) : f === 'da' ? T.filter(l => !incassatoL(l)) : T;
  const C = new Map(T.map(l => [l.key, contoCantiere(l)]));
  const P = T.filter(incassatoL), D = T.filter(l => !incassatoL(l));
  const tot = (A, k) => sum(A, l => k === 'imp' ? l.imp : C.get(l.key)[k]);
  const senzaKm = T.filter(l => !C.get(l.key).kmOk).length;
  return `
  ${seg('cantF', f, [['tutti', 'Tutti'], ['pag', 'Incassati'], ['da', 'Da incassare']])}
  ${nav('anno', y)}
  <div class="hero">
    <div class="lbl">Ti è rimasto davvero dai cantieri incassati</div>
    <div class="big num ${tot(P, 'mar') < 0 ? 'neg' : 'pos'}">${eur0(tot(P, 'mar'))}</div>
    <div class="kpis">
      <div class="kpi"><b>${eur0(tot(P, 'imp'))}</b><span>Incassato (${P.length} cantieri)</span></div>
      <div class="kpi"><b>${eur0(tot(P, 'viaggio') + tot(P, 'mat') + tot(P, 'manTot') + tot(P, 'sp'))}</b><span>Viaggi, materiale, manodopera, spese</span></div>
      <div class="kpi"><b>${eur0(tot(P, 'fis'))}</b><span>Quota costi fissi</span></div>
      <div class="kpi"><b>${eur0(tot(P, 'tx'))}</b><span>Tasse e INPS</span></div>
    </div>
  </div>
  ${D.length ? `<div class="notice in">Da incassare: <b>${eur0(tot(D, 'imp'))}</b> su ${D.length} cantieri. Quando li incassi ti restano circa <b>${eur0(tot(D, 'mar'))}</b>.</div>` : ''}
  ${senzaKm ? `<div class="notice">${senzaKm === 1 ? 'A 1 cantiere mancano' : `A ${senzaKm} cantieri mancano`} i km da casa: li calcolo da solo dall'indirizzo del Diario; se manca l'indirizzo o non lo trovo, aprilo e scrivili tu.${kmInCorso ? ' <b>Sto calcolando i km…</b>' : ''}</div>` : ''}
  <section class="card"><div class="row between"><h3>Cantieri ${esc(y)}</h3><span class="small muted">tocca per i dettagli</span></div>
  <div class="list">${L.map(l => { const c = C.get(l.key); return `<button class="item" type="button" data-act="cantiere" data-arg="${esc(l.key)}"><span class="t">${esc(l.nome || 'Senza cliente')}</span><span class="v ${c.mar < 0 ? 'neg' : 'pos'}">${eur0(c.mar)}</span><span class="s">${breve(l.data)} · ${eur0(l.imp)} · ${c.gg} ${c.gg > 1 ? 'giorni' : 'giorno'} · <span class="chip ${incassatoL(l) ? 'ok' : 'warn'}">${incassatoL(l) ? 'incassato' : dataFatt(l) ? 'fatturato il ' + breve(dataFatt(l)) : 'da incassare'}</span>${c.mar > 0 ? ` · ${eur0(c.mar / c.ore)}/ora` : ''}${!c.kmOk ? ' · <b class="neg">km?</b>' : ''}</span></button>`; }).join('') || '<div class="small muted">Nessun cantiere in questo periodo.</div>'}</div>
  <div class="small muted">«Ti resta» è l'importo del lavoro meno viaggi casa-cantiere, materiale tuo, manodopera, spese collegate, la quota dei costi fissi per i giorni lavorati e le tasse. I lavori e gli incassi arrivano dal Diario di Posa.</div></section>`;
}
const rigaMat = (m = {}) => `<div class="riga r3"><input name="mNome" placeholder="Materiale" value="${esc(m.nome || '')}" aria-label="Materiale"><input name="mQta" inputmode="decimal" placeholder="Q.tà" value="${m.qta ? esc(String(m.qta).replace('.', ',')) : ''}" aria-label="Quantità"><input name="mPrezzo" inputmode="decimal" placeholder="€ cad." value="${m.prezzo ? esc(n2(m.prezzo).toFixed(2).replace('.', ',')) : ''}" aria-label="Prezzo unitario"><button type="button" class="x" data-act="delRiga" aria-label="Togli">×</button></div>`;
const rigaMan = (m = {}) => `<div class="riga r3"><input name="pChi" placeholder="Chi (es. aiutante)" value="${esc(m.chi || '')}" aria-label="Chi"><input name="pOre" inputmode="decimal" placeholder="Ore" value="${m.ore ? esc(String(m.ore).replace('.', ',')) : ''}" aria-label="Ore"><input name="pEuro" inputmode="decimal" placeholder="€/ora" value="${esc(String(m.euroOra ?? CFG().costoOra).replace('.', ','))}" aria-label="Euro all'ora"><button type="button" class="x" data-act="delRiga" aria-label="Togli">×</button></div>`;
function apriCantiere(key) {
  const l = lavoroDi(key); if (!l) return;
  const c = contoCantiere(l), ek = euroKm(), suggKm = !c.kmOk ? kmNoti(l) : 0;
  const partenza = S.diario.azienda?.indirizzo || 'Via Ragusa 23, 10137 Torino';
  const righe = [
    ['Importo del lavoro', l.imp, (incassatoL(l) ? 'incassato' : 'ancora da incassare') + (dataFatt(l) ? ` · fattura del ${fmtData(dataFatt(l))}` : '')],
    [c.trasf ? 'Viaggi (trasferta)' : 'Viaggi casa-cantiere', -c.viaggio, c.nol ? 'mezzo non tuo: nessun costo di viaggio' : c.km ? `${c.viaggi} × andata e ritorno × ${c.km.toLocaleString('it-IT')} km${c.kmLoc ? ` + ${c.gg} × ${c.kmLoc.toLocaleString('it-IT')} km sul posto andata e ritorno` : ''} = ${Math.round(c.kmTot)} km a ${eur(ek)}/km` : 'scrivi i km qui sotto'],
    ['Materiale tuo', -c.mat, c.senzaPrezzo ? (c.senzaPrezzo === 1 ? '1 articolo senza prezzo: scrivilo qui sotto' : `${c.senzaPrezzo} articoli senza prezzo: scrivili qui sotto`) : ''],
    ['Manodopera', -c.manTot, c.man.length ? `${sum(c.man, m => m.ore).toLocaleString('it-IT')} ore` : 'aiutanti o operai pagati per questo lavoro'],
    ['Spese collegate', -c.sp, c.carbFuori ? (c.carbFuori === 1 ? 'il carburante collegato è già contato nei viaggi' : `${c.carbFuori} scontrini di carburante già contati nei viaggi`) : ''],
    [`Quota costi fissi`, -c.fis, `${c.gg} ${c.gg > 1 ? 'giorni' : 'giorno'} × ${eur0(fissoGiorno())}`],
    ['Tasse e INPS', -c.tx, 'stima su questo incasso'],
  ];
  openSheet(l.nome || 'Cantiere', `
    <div class="small muted">${esc(giorno(l.data))}${l.fine > l.data ? ' → ' + esc(giorno(l.fine)) : ''} · ${c.gg} ${c.gg > 1 ? 'giorni lavorati' : 'giorno lavorato'}${l.ind ? '<br>' + esc(l.ind) : ''}${l.descr ? '<br>' + esc(l.descr.slice(0, 160)) : ''}</div>
    <table class="tt"><tbody>${righe.map(([t, v, n]) => `<tr><td>${esc(t)}${n ? `<small>${esc(n)}</small>` : ''}</td><td class="num">${v ? eur(v) : '—'}</td></tr>`).join('')}</tbody>
    <tfoot><tr><td>${incassatoL(l) ? 'Ti è rimasto' : 'Quando incassi ti resta'}</td><td class="num ${c.mar < 0 ? 'neg' : 'pos'}">${eur(c.mar)}</td></tr>
    <tr class="sub"><td>All'ora (${c.ore.toLocaleString('it-IT')} ore${c.oreStimate ? ', stimate a 8 al giorno' : ' dal Diario'})</td><td class="num">${eur(c.mar / c.ore)}</td></tr>
    <tr class="sub"><td>Su ogni 100 € del lavoro</td><td class="num">${l.imp ? eur0(c.mar / l.imp * 100) : '—'}</td></tr></tfoot></table>

    <h3>Fattura</h3>
    <div class="grid2">${F('Data fattura', inp('dataFatt', dataFatt(l), 'type="date"'))}<div class="small muted">Fa fede questa data: l'incasso entra nei conti e nelle tasse del giorno della fattura. Se la lasci vuota vale la data del lavoro.</div></div>

    <h3>Viaggi</h3>
    <div class="small muted">Si parte sempre da ${esc(partenza)}${l.ind ? ' per ' + esc(l.ind) : ''}.</div>
    ${l.ind ? `<a class="btn sm" target="_blank" rel="noopener" href="https://www.google.com/maps/dir/?api=1&travelmode=driving&origin=${encodeURIComponent(partenza)}&destination=${encodeURIComponent(l.ind)}">Vedi percorso e km su Maps</a>` : ''}
    <label class="check"><input type="checkbox" name="noleggio"${c.nol ? ' checked' : ''}> Mezzo non mio (noleggio, del cliente…): niente costi di viaggio</label>
    <div class="small muted">${c.nol ? 'Km a 0: il furgone e il carburante non sono tuoi.' : c.x.kmAuto ? (c.x.kmCirca ? '<b>Km circa</b>: la via non è sulla mappa, li ho calcolati fino al centro del paese. Se non tornano, scrivili tu e restano quelli.' : 'Km calcolati in automatico col percorso in auto più breve (OpenStreetMap). Se non tornano, scrivili tu e restano quelli.') : c.x.kmScritto || n2(c.x.km) > 0 ? 'Km scritti da te: restano questi.' : c.x.kmNonTrovato ? '<b class="neg">Non ho trovato l\'indirizzo sulla mappa</b>: scrivi i km a mano o correggi l\'indirizzo nel Diario.' : l.ind ? 'I km li calcolo da solo dall\'indirizzo del Diario.' : 'Nel Diario manca l\'indirizzo: scrivi i km a mano.'}</div>
    ${l.ind ? `<button class="btn sm" type="button" data-act="kmRicalcola" data-arg="${esc(key)}">Ricalcola km dall'indirizzo</button>` : ''}
    <label class="check trasf"><input type="checkbox" name="trasferta"${c.trasf ? ' checked' : ''}> Trasferta fuori regione: vai e torni una volta e dormi fuori</label>
    <div class="grid2">${F(`Km da ${esc(partenza.split(',')[0])} (solo andata)`, inp('km', c.kmOk && !c.nol && (c.x.kmScritto || c.km) ? String(c.km).replace('.', ',') : suggKm ? String(suggKm).replace('.', ',') : '', 'inputmode="decimal" placeholder="es. 18"'))}${F('Viaggi andata e ritorno', inp('viaggi', c.x.viaggi === '' || c.x.viaggi == null ? '' : c.x.viaggi, `inputmode="numeric" placeholder="${c.trasf ? '1' : c.gg + ' (uno al giorno)'}"`))}</div>
    <div class="kmloc">${F('Km sul posto, dall\'alloggio al cantiere (solo andata)', inp('kmLoc', c.x.kmLoc ? String(c.x.kmLoc).replace('.', ',') : '', 'inputmode="decimal" placeholder="es. 5"'))}<div class="small muted">Contati una volta al giorno lavorato. Albergo e pasti mettili come spese collegate al cantiere.</div></div>
    ${suggKm ? '<div class="small muted">Km presi da un altro cantiere allo stesso indirizzo o dello stesso cliente: premi Salva per tenerli.</div>' : ''}
    <div class="small muted">${eur(ek)} al km: ${String(CFG().consumo).replace('.', ',')} l/100 km a ${eur(CFG().gasolio)} al litro${n2(CFG().usuraKm) ? ` + ${eur(CFG().usuraKm)} di usura` : ''}. Si cambia nelle impostazioni.</div>

    <h3>Materiale tuo</h3>
    ${c.matD.length ? `<div class="small muted">Dal Diario: quello che hai segnato come usato. Il prezzo è l'ultimo che hai pagato; puoi correggerlo.</div>
    <div class="list">${c.matD.map(m => `<div class="riga r2"><span>${esc(m.nome)} <span class="muted">× ${m.qta.toLocaleString('it-IT')}</span></span><input name="dp:${esc(m.k)}" inputmode="decimal" placeholder="€ cad." value="${m.prezzo == null ? '' : esc(m.prezzo.toFixed(2).replace('.', ','))}" aria-label="Prezzo di ${esc(m.nome)}"></div>`).join('')}</div>` : '<div class="small muted">Nel Diario non c\'è materiale segnato per questo lavoro. Aggiungi qui quello preso dal tuo magazzino.</div>'}
    <div id="rMat">${c.matX.map(rigaMat).join('')}</div>
    <button class="btn sm" type="button" data-act="addRiga" data-arg="mat">+ Aggiungi materiale</button>

    <h3>Manodopera</h3>
    <div class="small muted">Chi hai pagato per questo lavoro. Il tuo lavoro non va qui: è quello che ti resta.</div>
    <div id="rMan">${c.man.map(rigaMan).join('')}</div>
    <button class="btn sm" type="button" data-act="addRiga" data-arg="man">+ Aggiungi persona</button>

    <h3>Spese collegate</h3>
    <div class="list">${c.coll.map(rigaSpesa).join('') || '<div class="small muted">Nessuna spesa collegata. Quando registri una spesa, scegli questo cantiere.</div>'}</div>
    <button class="btn sm" type="button" data-act="spesaCantiere" data-arg="${esc(key)}">+ Spesa per questo cantiere</button>`,
    '<button class="btn dark" type="submit">Salva</button>',
    async fd => {
      const num = k => String(fd.get(k) ?? '').trim();
      const prezzi = { ...(c.x.prezzi || {}) };
      for (const m of c.matD) { const v = num('dp:' + m.k); const auto = prezziMateriale().get(m.k); if (v === '') delete prezzi[m.k]; else if (auto == null || Math.abs(n2(v) - auto) > 0.004) prezzi[m.k] = n2(v); else delete prezzi[m.k]; }
      const zip = (a, b, cc) => fd.getAll(a).map((v, i) => [String(v).trim(), String(fd.getAll(b)[i] ?? '').trim(), String(fd.getAll(cc)[i] ?? '').trim()]);
      const materiale = zip('mNome', 'mQta', 'mPrezzo').filter(r => r[0] || n2(r[2])).map(([nome, q, p]) => ({ nome, qta: n2(q) || 1, prezzo: n2(p) }));
      const manodopera = zip('pChi', 'pOre', 'pEuro').filter(r => n2(r[1])).map(([chi, o, e]) => ({ chi, ore: n2(o), euroOra: n2(e) }));
      const kmV = num('km'), stesso = c.x.kmAuto && kmV !== '' && Math.abs(n2(kmV) - n2(c.x.km)) < 0.05;
      const kmD = kmV === '' ? { km: '', kmAuto: false, kmScritto: false } : stesso ? { km: n2(c.x.km), kmAuto: true, kmScritto: false } : { km: n2(kmV), kmAuto: false, kmScritto: true };
      const d = { ...c.x, ...kmD, noleggio: !!fd.get('noleggio'), dataFatt: num('dataFatt'), trasferta: !!fd.get('trasferta'), kmLoc: n2(num('kmLoc')), viaggi: num('viaggi') === '' ? '' : n2(num('viaggi')), prezzi, materiale, manodopera };
      if (await salva('cantieri', key, d)) { toast('Cantiere aggiornato'); apriCantiere(key); }
      return false;
    });
}

/* ---------- Spese ---------- */
function rigaSpesa(s) {
  const l = s.lavoroId ? lavoroDi(s.lavoroId) : null;
  return `<button class="item" type="button" data-act="${s.fonte === 'diario' ? 'smista' : 'spesa'}" data-id="${esc(s.id)}"><span class="t">${esc(s.fornitore || s.descrizione || catNome(s.categoria))}</span><span class="v">${eur(s.importo)}</span><span class="s">${breve(s.data)} · ${esc(catNome(s.categoria))}${l ? ' · ' + esc(l.nome) : ''}${s.fissoId ? ' · costo fisso' : ''}${s.foto ? ' · 🧾' : ''}${s.fonte === 'diario' ? ' · <span class="chip">Diario</span>' : ''}</span></button>`;
}
function vistaSpese() {
  const anno = UI.spesePer === 'anno';
  const pre = anno ? UI.anno : UI.mese;
  const L = noPrel(tutteSpese()).filter(s => s.data.startsWith(pre));
  const tot = sum(L, s => s.importo);
  const perCat = CAT.map(([k, n]) => [n, sum(L.filter(s => s.categoria === k), s => s.importo)]).filter(c => c[1] > 0).sort((a, b) => b[1] - a[1]);
  const max = perCat[0]?.[1] || 1;
  const ricavi = incassato(pre + (anno ? '-01-01' : '-01'), pre + (anno ? '-12-31' : '-31'));
  return `
  ${seg('spesePer', UI.spesePer, [['mese', 'Mese'], ['anno', 'Anno']])}
  ${nav(anno ? 'anno' : 'mese', anno ? UI.anno : nomeMese(UI.mese))}
  <div class="hero">
    <div class="lbl">Spese ${anno ? "dell'anno" : 'del mese'}</div>
    <div class="big num">${eur0(tot)}</div>
    <div class="kpis"><div class="kpi"><b>${L.length}</b><span>Movimenti</span></div><div class="kpi"><b>${ricavi ? pct(tot / ricavi) : '—'}</b><span>Rispetto all'incassato</span></div></div>
  </div>
  <div class="grid2">${btnScontrino('')}<button class="btn" type="button" data-act="spesa">+ Spesa a mano</button></div>
  ${perCat.length ? `<section class="card"><h3>Dove vanno i soldi</h3><div class="bars">${perCat.map(([n, v]) => `<div class="bar"><span>${esc(n)}</span><span class="tr"><i style="width:${(v / max * 100).toFixed(1)}%"></i></span><span class="num">${eur0(v)}</span></div>`).join('')}</div></section>` : ''}
  <section class="card"><h3>Movimenti</h3><div class="list">${L.map(rigaSpesa).join('') || '<div class="small muted">Nessuna spesa in questo periodo.</div>'}</div>
  <div class="small muted">Le spese segnate «Diario» vengono dal Diario di Posa: qui puoi cambiare la categoria o collegarle a un cantiere, senza modificarle là.</div></section>`;
}
function formSpesa(id, preset = {}) {
  const x = id ? S.conti.spese.find(s => s.id === id) : null;
  const s = x || { data: UI.tab === 'calendario' ? UI.day : TODAY, importo: '', categoria: 'materiale', fornitore: '', descrizione: '', lavoroId: '', fissoId: '', ...preset };
  const fis = [['', '— no, è una spesa variabile —'], ...S.conti.fissi.map(f => [f.id, f.nome])];
  openSheet(x ? 'Modifica spesa' : 'Nuova spesa', `
    ${s.letto ? '<div class="notice in">Letta dalla foto dello scontrino: controlla importo, data e categoria, poi premi Salva.</div>' : ''}
    ${s.foto ? `<a class="scontrino" href="#" data-act="fotoScontrino" data-arg="${esc(s.foto)}"><img alt="Foto dello scontrino" data-src-bucket="social" data-src-path="${esc(s.foto)}"></a>` : ''}
    <div class="grid2">${F('Data', inp('data', s.data, 'type="date" required'))}${F('Importo €', inp('importo', s.importo === '' || s.importo == null ? '' : n2(s.importo).toFixed(2).replace('.', ','), 'inputmode="decimal" required placeholder="0,00"'))}</div>
    ${F('Categoria', sel('categoria', CAT, s.categoria))}
    <div class="grid2">${F('Fornitore', inp('fornitore', s.fornitore, 'placeholder="es. Würth, Eni, bar"'))}${F('Descrizione', inp('descrizione', s.descrizione))}</div>
    ${F('Cantiere', sel('lavoroId', opzioniLavori(s.data), s.lavoroId))}
    ${S.conti.fissi.length ? F('È il pagamento di un costo fisso?', sel('fissoId', fis, s.fissoId)) : ''}`,
    `${x ? '<button class="btn bad" type="button" data-act="delSpesa" data-id="' + esc(x.id) + '">Elimina</button>' : ''}<button class="btn dark" type="submit">Salva</button>`,
    async fd => {
      const d = { ...(x ? stripId(x) : {}), letto: false, data: fd.get('data') || TODAY, importo: n2(fd.get('importo')), categoria: fd.get('categoria'), fornitore: String(fd.get('fornitore') || '').trim(), descrizione: String(fd.get('descrizione') || '').trim(), lavoroId: fd.get('lavoroId') || '', fissoId: fd.get('fissoId') || '' };
      if (!d.importo) { toast("Scrivi l'importo"); return false; }
      await salva('spese', x?.id, d); toast(d.data < INIZIO() ? `Spesa salvata, ma è prima del ${fmtData(INIZIO())}: non entra nei conti` : 'Spesa salvata');
    });
}
function formSmista(id) {
  const s = tutteSpese().find(v => v.fonte === 'diario' && v.id === id); if (!s) return;
  const fis = [['', '— no, è una spesa variabile —'], ...S.conti.fissi.map(f => [f.id, f.nome])];
  openSheet('Spesa dal Diario', `
    <div class="card"><div class="row between"><b>${esc(s.fornitore || s.descrizione || 'Spesa')}</b><span class="num">${eur(s.importo)}</span></div><div class="small muted">${esc(giorno(s.data))}${s.descrizione ? ' · ' + esc(s.descrizione) : ''}</div></div>
    <div class="small muted">Importo e data si cambiano nel Diario. Qui decidi solo come contarla.</div>
    ${F('Categoria', sel('categoria', CAT, s.categoria))}
    ${F('Cantiere', sel('lavoroId', opzioniLavori(s.data), s.lavoroId))}
    ${S.conti.fissi.length ? F('È il pagamento di un costo fisso?', sel('fissoId', fis, s.fissoId)) : ''}`,
    '<button class="btn dark" type="submit">Salva</button>',
    async fd => { await salva('smista', id, { categoria: fd.get('categoria'), lavoroId: fd.get('lavoroId') || '', fissoId: fd.get('fissoId') || '' }); toast('Spesa smistata'); });
}

/* ---------- Costi fissi ---------- */
// voci fisse del furgone e delle assicurazioni: si riconoscono dal campo «voce» (o dal nome, se inserite a mano)
const VOCI_FA = () => { const f = S.diario.furgone || {}; return [
  ['rca', 'Assicurazione furgone (RCA)', 'anno', 'furgone', f.assicurazione || '', /assicuraz.*(furgon|rca)|\brca\b/i],
  ['bollo', 'Bollo furgone', 'anno', 'furgone', f.bollo || '', /bollo/i],
  ['revisione', 'Revisione furgone', 'biennio', 'furgone', f.revisione || '', /revision/i],
  ['tagliando', 'Tagliando e manutenzione', 'anno', 'furgone', f.tagliando || '', /tagliand|manutenz/i],
  ['rata', 'Rata o noleggio furgone', 'mese', 'furgone', '', /rata|noleggio|leasing/i],
  ['rct', 'Assicurazione RCT/RCO', 'anno', 'assicurazioni', '', /\brct\b|\brco\b|responsabilit/i],
]; };
const fissoDiVoce = v => S.conti.fissi.find(x => x.voce === v[0]) || S.conti.fissi.find(x => !x.voce && v[5].test(x.nome || ''));
function suggerimentiFissi() {
  const f = S.diario.furgone || {}, nomi = new Set(S.conti.fissi.map(x => x.nome.toLowerCase()));
  return [...VOCI_FA().filter(v => !fissoDiVoce(v)).map(v => [v[1], v[2], v[3], v[4], v[0]]), ['Telefono', 'mese', 'telefono', ''], ['Commercialista', 'anno', 'commercialista', ''], ['Conto corrente', 'mese', 'commercialista', ''], ['Abbonamenti e software', 'mese', 'telefono', '']].filter(s => !nomi.has(s[0].toLowerCase()));
}
function vistaFissi() {
  const c = CFG(), an = fissiAnnui(), inpsF = tasse(0).fissi;
  const L = [...S.conti.fissi].sort((a, b) => n2(b.importo) * freqOf(b.freq)[2] - n2(a.importo) * freqOf(a.freq)[2]);
  const sug = suggerimentiFissi();
  return `
  <div class="hero">
    <div class="lbl">Costi fissi all'anno</div>
    <div class="big num">${eur0(an)}</div>
    <div class="kpis"><div class="kpi"><b>${eur0(an / 12)}</b><span>Al mese</span></div><div class="kpi"><b>${eur0(fissoGiorno())}</b><span>Per giorno lavorato (${n2(c.giorni)} giorni)</span></div></div>
  </div>
  <button class="btn tape" type="button" data-act="fisso">+ Aggiungi un costo fisso</button>
  <section class="card"><h3>Le tue voci</h3><div class="list">
    ${c.inpsNeiFissi ? `<button class="item" type="button" data-act="impostazioni"><span class="t">INPS contributi fissi</span><span class="v">${eur(inpsF)}</span><span class="s">all'anno · dalle impostazioni delle tasse</span></button>` : ''}
    ${L.map(f => { const fr = freqOf(f.freq); return `<button class="item" type="button" data-act="fisso" data-id="${esc(f.id)}"><span class="t">${esc(f.nome)}</span><span class="v">${eur(f.importo)}</span><span class="s">${fr[1]} · ${eur0(n2(f.importo) * fr[2])} all'anno${f.scadenza ? ' · scade ' + breve(f.scadenza) : ''}</span></button>`; }).join('')}
    ${!L.length ? '<div class="small muted">Aggiungi furgone, telefono, commercialista e tutto quello che paghi anche quando non lavori.</div>' : ''}
  </div></section>
  ${sug.length ? `<section class="card"><h3>Da aggiungere?</h3><div class="row">${sug.map((s, i) => `<button class="btn sm" type="button" data-act="fissoSug" data-arg="${i}">+ ${esc(s[0])}</button>`).join('')}</div>${S.diario.furgone?.targa ? `<div class="small muted">Le scadenze del furgone ${esc(S.diario.furgone.modello || '')} arrivano dal Diario.</div>` : ''}</section>` : ''}`;
}
function formFisso(id, preset) {
  const x = id ? S.conti.fissi.find(f => f.id === id) : null;
  const f = x || { nome: '', importo: '', freq: 'mese', categoria: 'altro', scadenza: '', ...(preset || {}) };
  openSheet(x ? 'Modifica costo fisso' : 'Nuovo costo fisso', `
    ${F('Nome', inp('nome', f.nome, 'required placeholder="es. Assicurazione furgone"'))}
    <div class="grid2">${F('Importo €', inp('importo', f.importo, 'inputmode="decimal" required placeholder="0,00"'))}${F('Ogni quanto', sel('freq', FREQ.map(q => [q[0], q[1]]), f.freq))}</div>
    <div class="grid2">${F('Categoria', sel('categoria', CAT, f.categoria))}${F('Prossima scadenza', inp('scadenza', f.scadenza, 'type="date"'))}</div>`,
    `${x ? '<button class="btn bad" type="button" data-act="delFisso" data-id="' + esc(x.id) + '">Elimina</button>' : ''}<button class="btn dark" type="submit">Salva</button>`,
    async fd => {
      const d = { ...(x ? stripId(x) : {}), voce: f.voce || '', nome: String(fd.get('nome') || '').trim(), importo: n2(fd.get('importo')), freq: fd.get('freq'), categoria: fd.get('categoria'), scadenza: fd.get('scadenza') || '' };
      if (!d.nome || !d.importo) { toast('Scrivi nome e importo'); return false; }
      await salva('fissi', x?.id, d); toast('Costo fisso salvato');
    });
}

/* ---------- Cassa e tasse ---------- */
function ripartizione(da, a) {
  const anno = da.slice(0, 4), fm = fissiAnnui() / 12;
  let inc = 0, tx = 0, fis = 0, mesi = 0;
  for (let k = da.slice(0, 7); k <= a.slice(0, 7); k = shiftMonth(k, 1)) {
    const prima = incassato(anno + '-01-01', addDays(k + '-01', -1)), im = incassato(k + '-01', k + '-31');
    inc += im; tx += tVar(prima + im) - tVar(prima); fis += fm; mesi++;
  }
  const varb = sum(nonTasse(variabili(tutteSpese().filter(s => s.data >= da && s.data <= a))), s => s.importo);
  return { inc, tx, fis, varb, resta: inc - tx - fis - varb, mesi };
}
/* ---------- pocket Revolut: quanto mettere da parte da ogni incasso ---------- */
// ogni incasso, in ordine di data nell'anno, paga la sua parte di imposta e INPS (le tasse crescono con l'incassato)
// e la quota dei costi fissi delle tasse (INPS fissi, camera di commercio, INAIL) maturata dall'incasso prima
function incassiAnno(y) {
  const da = y + '-01-01' > INIZIO() ? y + '-01-01' : INIZIO(), a = y + '-12-31';
  const L = lavoriTutti().filter(l => lavPag(l) && l.imp > 0 && dataInc(l) >= da && dataInc(l) <= a && dataInc(l) <= TODAY).map(l => ({ key: l.key, data: dataInc(l), nome: l.nome || 'Senza cliente', descr: l.descr, imp: l.imp }));
  const E = S.diario.movimenti.filter(m => m.tipo === 'entrata' && n2(m.importo) > 0 && m.data >= da && m.data <= a && m.data <= TODAY).map(m => ({ key: 'movimenti:' + m.id, data: m.data, nome: m.cliente || m.descrizione || 'Entrata', descr: m.descrizione || '', imp: n2(m.importo) }));
  const C = entrateConti(da, a < TODAY ? a : TODAY).filter(e => n2(e.importo) > 0).map(e => ({ key: 'entrate:' + e.id, data: e.data, nome: e.cliente || 'Incasso', descr: e.rif || '', imp: n2(e.importo), bolli: n2(e.importo) > 77.47 ? Math.max(1, n2(e.nFatt)) : 0 }));
  return [...L, ...E, ...C].sort((x, z) => x.data.localeCompare(z.data) || x.key.localeCompare(z.key));
}
const pocketNomi = () => { const c = CFG(); return { imposta: c.pImposta || 'Imposta sostitutiva', inps: c.pInps || 'INPS', altre: c.pAltre || 'Altre tasse' }; };
function pocketAnno(y) {
  return memo('pocket:' + y, () => {
    const c = CFG(), I = incassiAnno(y), N = pocketNomi();
    const fissiAnno = tasse(0).fissi, altreAnno = n2(c.camerale) + n2(c.inail);
    const d0 = y + '-01-01' > INIZIO() ? y + '-01-01' : INIZIO();
    const quota = (tot, d) => tot * Math.min(365, daysBetween(d0, d) + 1) / 365;
    let prima = 0, datiF = 0, datiA = 0;
    const R = I.map(x => {
      const t0 = tasse(prima), t1 = tasse(prima + x.imp);
      let imposta = t1.imposta - t0.imposta, inps = t1.inpsVar - t0.inpsVar;
      const bollo = x.bolli != null ? 2 * x.bolli : x.imp > 77.47 && x.key.startsWith('lavori:') ? 2 : 0;
      // quota fissi maturata fino a oggi, senza superare quello che resta dell'incasso (il resto passa al prossimo)
      let libero = Math.max(0, x.imp - imposta - inps - bollo);
      const f = Math.min(libero, Math.max(0, quota(fissiAnno, x.data) - datiF)); datiF += f; libero -= f;
      const a = Math.min(libero, Math.max(0, quota(altreAnno, x.data) - datiA)); datiA += a;
      prima += x.imp;
      const P = {}; const add = (k, v) => { if (v > 0.004) P[N[k]] = (P[N[k]] || 0) + v; };
      add('imposta', imposta); add('inps', inps + f); add('altre', a + bollo);
      const tot = sum(Object.values(P), v => v);
      return { ...x, P, tot, resta: x.imp - tot, fatto: !!S.conti.pocket[x.key]?.fatto };
    });
    const nomi = [...new Set([N.imposta, N.inps, N.altre])];
    const totali = Object.fromEntries(nomi.map(n => [n, sum(R, r => r.P[n] || 0)]));
    const daFare = R.filter(r => !r.fatto && r.tot > 0);
    return { R, nomi, totali, daFare, daSpostare: sum(daFare, r => r.tot) };
  });
}
function cardPocket(y) {
  const P = pocketAnno(y), N = pocketNomi();
  const riga = r => `<div class="item pk${r.fatto ? ' fatto' : ''}"><span class="t">${esc(r.nome)}</span><span class="v">${eur(r.imp)}</span>
    <span class="s">${breve(r.data)}${r.descr ? ' · ' + esc(r.descr.slice(0, 40)) : ''}</span>
    <div class="pkdiv">${P.nomi.map(n => r.P[n] ? `<div><span>${esc(n)}</span><b class="num">${eur(r.P[n])}</b></div>` : '').join('')}<div class="resta"><span>Resta sul conto principale</span><b class="num">${eur(r.resta)}</b></div></div>
    ${r.tot > 0 ? `<button class="btn sm${r.fatto ? '' : ' dark'}" type="button" data-act="pocketFatto" data-arg="${esc(r.key)}">${r.fatto ? '✓ Spostato nei pocket' : 'Segna come spostato'}</button>` : ''}</div>`;
  const ultimi = [...P.R].reverse();
  return `<section class="card"><div class="row between"><h3>Pocket Revolut ${esc(y)}</h3><button class="linkbtn" type="button" data-act="pocketNomi">Nomi dei pocket</button></div>
    ${P.R.length ? `
    ${P.daSpostare > 0.5 ? `<div class="notice">Da spostare nei pocket: <b>${eur(P.daSpostare)}</b> da ${P.daFare.length} ${P.daFare.length === 1 ? 'incasso' : 'incassi'}.</div>` : '<div class="notice in">Tutti gli incassi sono già divisi nei pocket.</div>'}
    <table class="tt"><thead><tr><th>Pocket</th><th>Da avere messo nel ${esc(y)}</th></tr></thead><tbody>
    ${P.nomi.map(n => `<tr><td>${esc(n)}</td><td class="num">${eur0(P.totali[n])}</td></tr>`).join('')}</tbody>
    <tfoot><tr><td>Totale nei pocket</td><td class="num">${eur0(sum(P.nomi, n => P.totali[n]))}</td></tr></tfoot></table>
    <div class="list">${ultimi.map(riga).join('')}</div>` : `<div class="small muted">Quando nel Diario segni un lavoro come «Incassato», qui ti dico quanto spostare in ogni pocket.</div>`}
    <div class="small muted"><b>${esc(N.imposta)}</b>: imposta sostitutiva su quell'incasso. <b>${esc(N.inps)}</b>: INPS oltre il minimale su quell'incasso, più la parte dei contributi fissi maturata dall'incasso precedente. <b>${esc(N.altre)}</b>: camera di commercio e INAIL, più 2 € di bollo per fattura. Le tasse salgono man mano che incassi, quindi da ogni incasso va messo da parte un po' di più. Quando paghi un F24, prendi i soldi dal pocket. Sono stime: le cifre giuste le conferma il commercialista.</div>
  </section>`;
}
function formPocketNomi() {
  const N = pocketNomi();
  openSheet('Nomi dei pocket', `
    <div class="small muted">Scrivi i nomi come li hai su Revolut. Se usi un solo pocket per più voci, dai lo stesso nome: le cifre si sommano.</div>
    ${F('Pocket per l\'imposta sostitutiva', inp('pImposta', N.imposta))}
    ${F('Pocket per l\'INPS', inp('pInps', N.inps))}
    ${F('Pocket per camera di commercio, INAIL e bolli', inp('pAltre', N.altre))}`,
    '<button class="btn dark" type="submit">Salva</button>',
    async fd => { const t = k => String(fd.get(k) || '').trim(); await salva('cfg', 'impostazioni', { ...S.conti.cfg, pImposta: t('pImposta'), pInps: t('pInps'), pAltre: t('pAltre') }); toast('Nomi salvati'); });
}
function vistaCassa() {
  const c = CFG(), anno = UI.cassaPer === 'anno';
  const da = anno ? UI.anno + '-01-01' : UI.mese + '-01', a = anno ? UI.anno + '-12-31' : UI.mese + '-31';
  const r = ripartizione(da, a);
  const parti = [['Tasse e INPS', r.tx, 'var(--c2)'], ['Costi fissi', r.fis, 'var(--c1)'], ['Spese variabili', r.varb, 'var(--c3)'], ['Resta a te', Math.max(0, r.resta), 'var(--c5)']];
  const den = Math.max(r.inc, r.tx + r.fis + r.varb) || 1;
  const cento = v => r.inc ? eur0(v / r.inc * 100) : '—';
  const y = UI.anno, ytd = incassato(y + '-01-01', y === TODAY.slice(0, 4) ? TODAY : y + '-12-31');
  const passati = y === TODAY.slice(0, 4) ? Math.max(1, daysBetween(y + '-01-01', TODAY) + 1) : 365;
  const proie = y === TODAY.slice(0, 4) && passati > 30 ? ytd / passati * 365 : ytd;
  const t = tasse(ytd), tp = tasse(proie);
  const inArrivo = sum(lavoriTutti().filter(l => ['cons', 'fatt'].includes(l.amm) && l.data <= TODAY), l => l.imp);
  return `
  ${seg('cassaPer', UI.cassaPer, [['mese', 'Mese'], ['anno', 'Anno']])}
  ${nav(anno ? 'anno' : 'mese', anno ? UI.anno : nomeMese(UI.mese))}
  <div class="hero">
    <div class="lbl">Incassato ${anno ? "nell'anno" : 'nel mese'}</div>
    <div class="big num">${eur0(r.inc)}</div>
    <div class="stackbar" aria-hidden="true">${parti.map(p => `<i style="width:${(p[1] / den * 100).toFixed(2)}%;background:${p[2]}"></i>`).join('')}</div>
  </div>
  ${cardPocket(UI.anno)}
  <section class="card"><h3>Come si divide quello che incassi</h3>
    <div class="legend">${parti.map(p => `<div><s style="background:${p[2]}"></s><span>${p[0]}</span><b class="num">${eur0(p[1])}</b></div>`).join('')}</div>
    ${r.resta < 0 ? `<div class="notice">Nel periodo mancano <b>${eur0(-r.resta)}</b> per coprire tasse, costi fissi e spese.</div>` : ''}
    ${r.inc ? `<div class="notice in">Su ogni <b>100 €</b> incassati: <b>${cento(r.tx)}</b> per tasse e INPS, <b>${cento(r.fis)}</b> per i costi fissi, <b>${cento(r.varb)}</b> per le spese, <b>${cento(Math.max(0, r.resta))}</b> restano a te.</div>` : ''}
    <div class="small muted">L'incassato sono le fatture incassate (quelle del 2026 importate dal file Excel, alla data dell'incasso) e i lavori segnati «Incassato» nel Diario, alla data del lavoro. Le tasse tengono conto di quanto hai già incassato nell'anno. I costi fissi sono ${eur0(fissiAnnui() / 12)} al mese.</div>
  </section>
  <section class="card"><div class="row between"><h3>Tasse ${esc(y)}</h3><span class="chip warn">stima</span></div>
    <div class="kpis light">
      <div class="kpi"><b>${eur0(ytd)}</b><span>Incassato finora</span></div>
      <div class="kpi"><b>${eur0(t.tot)}</b><span>Tasse e INPS su questo</span></div>
      <div class="kpi"><b>${pct(marginale(ytd))}</b><span>Da accantonare su ogni nuovo incasso</span></div>
      ${inArrivo ? `<div class="kpi"><b>${eur0(inArrivo)}</b><span>Fatturato ancora da incassare</span></div>` : ''}
    </div>
    <div class="list">
      <div class="item"><span class="t">Reddito forfettario (${c.coeff}%)</span><span class="v">${eur(t.red)}</span></div>
      <div class="item"><span class="t">INPS artigiani</span><span class="v">${eur(t.inps)}</span><span class="s">fissi ${eur0(t.fissi)} + ${c.inpsAliq}% sopra ${eur0(c.minimale)}${c.rid35 ? ', con riduzione del 35%' : ''}</span></div>
      <div class="item"><span class="t">Imponibile (reddito meno INPS)</span><span class="v">${eur(t.imponibile)}</span></div>
      <div class="item"><span class="t">Imposta sostitutiva ${c.aliquota}%</span><span class="v">${eur(t.imposta)}</span></div>
    </div>
    ${proie > ytd + 1 ? `<div class="notice in">Se continui a questo ritmo chiudi l'anno a circa <b>${eur0(proie)}</b> di incassato, con circa <b>${eur0(tp.tot)}</b> tra tasse e INPS.</div>` : ''}
    <button class="btn sm" type="button" data-act="impostazioni">Cambia aliquota e valori INPS</button>
  </section>
  <section class="card"><h3>Scadenze di pagamento</h3><div class="list">
    ${[['16 febbraio', 'INPS fissi, 4ª rata dell\'anno prima'], ['16 maggio', 'INPS fissi, 1ª rata'], ['30 giugno', 'Saldo imposta e INPS sopra il minimale + 1° acconto'], ['20 agosto', 'INPS fissi, 2ª rata'], ['16 novembre', 'INPS fissi, 3ª rata'], ['30 novembre', '2° acconto imposta e INPS sopra il minimale']].map(([d, s]) => `<div class="item"><span class="t">${d}</span><span class="s">${s}</span></div>`).join('')}
  </div><div class="small muted">Date indicative: le scadenze precise e gli importi degli acconti li conferma il commercialista.</div></section>`;
}
function formImpostazioni() {
  const c = CFG();
  openSheet('Impostazioni', `
    <div class="notice">Valori di partenza: forfettario con coefficiente 86% (posa di infissi) e INPS artigiani 2025. Controlli con il commercialista quelli del 2027.</div>
    ${F('Imposta sostitutiva', sel('aliquota', [['5', '5% (primi 5 anni di attività)'], ['15', '15%']], c.aliquota))}
    <div class="grid2">${F('Coefficiente di redditività %', inp('coeff', c.coeff, 'inputmode="decimal"'))}${F('Giorni lavorativi all\'anno', inp('giorni', c.giorni, 'inputmode="numeric"'))}</div>
    <div class="grid2">${F('INPS contributi fissi €/anno', inp('inpsFissi', c.inpsFissi, 'inputmode="decimal"'))}${F('Reddito minimale INPS €', inp('minimale', c.minimale, 'inputmode="decimal"'))}</div>
    ${F('INPS sopra il minimale %', inp('inpsAliq', c.inpsAliq, 'inputmode="decimal"'))}
    <div class="grid2">${F('Diritto camerale €/anno', inp('camerale', c.camerale, 'inputmode="decimal"'))}${F('INAIL €/anno', inp('inail', c.inail, 'inputmode="decimal"'))}</div>
    <h3>Viaggi e manodopera</h3>
    <div class="grid2">${F('Consumo furgone l/100 km', inp('consumo', String(c.consumo).replace('.', ','), 'inputmode="decimal"'))}${F('Gasolio €/litro', inp('gasolio', String(c.gasolio).replace('.', ','), 'inputmode="decimal"'))}</div>
    <div class="grid2">${F('Altri costi €/km (gomme, usura)', inp('usuraKm', String(c.usuraKm).replace('.', ','), 'inputmode="decimal"'))}${F('Costo orario aiutante €', inp('costoOra', String(c.costoOra).replace('.', ','), 'inputmode="decimal"'))}</div>
    <div class="small muted">Assicurazione, bollo e tagliando sono già nei costi fissi: negli altri costi al km metti solo l'usura, se vuoi contarla.</div>
    <label class="check"><input type="checkbox" name="rid35" id="f_rid35"${c.rid35 ? ' checked' : ''}> Ho chiesto la riduzione INPS del 35% per i forfettari</label>
    <label class="check"><input type="checkbox" name="inpsNeiFissi" id="f_inpsNeiFissi"${c.inpsNeiFissi ? ' checked' : ''}> Conta i contributi INPS fissi tra i costi fissi</label>`,
    '<button class="btn" type="button" data-act="cfgReset">Valori di partenza</button><button class="btn dark" type="submit">Salva</button>',
    async fd => {
      const d = { ...S.conti.cfg, aliquota: n2(fd.get('aliquota')), coeff: n2(fd.get('coeff')) || 86, giorni: n2(fd.get('giorni')) || 220, inpsFissi: n2(fd.get('inpsFissi')), minimale: n2(fd.get('minimale')), inpsAliq: n2(fd.get('inpsAliq')), rid35: !!fd.get('rid35'), camerale: n2(fd.get('camerale')), inail: n2(fd.get('inail')), inpsNeiFissi: !!fd.get('inpsNeiFissi'), consumo: n2(fd.get('consumo')) || CFG0.consumo, gasolio: n2(fd.get('gasolio')) || CFG0.gasolio, usuraKm: n2(fd.get('usuraKm')), costoOra: n2(fd.get('costoOra')) };
      await salva('cfg', 'impostazioni', d); toast('Impostazioni salvate');
    });
}

/* ---------- foto dello scontrino → spesa ---------- */
const btnScontrino = cls => `<label class="btn tape ${cls}" role="button">${UI.leggo ? esc(UI.leggo) : '📷 Foto scontrino'}<input type="file" accept="image/*" id="upScontrino" hidden ${UI.leggo ? 'disabled' : ''}></label>`;
async function fotoScontrino(file) {
  if (UI.leggo) return;
  const passo = t => { UI.leggo = t; render(); };
  passo('Preparo la foto…');
  let id = null;
  try {
    const { foto, perLettura } = await preparaFoto(file);
    const path = `${S.owner}/scontrini/${uuid()}.jpg`;
    const su = sb.storage.from('social').upload(path, foto, { contentType: 'image/jpeg', upsert: false });
    passo('Leggo lo scontrino…');
    let testo = '';
    try { testo = await leggiTesto(perLettura, p => { const t = `Leggo… ${Math.round(p * 100)}%`; if (UI.leggo !== t) passo(t); }); }
    catch (e) { console.warn(e); toast('Non riesco a leggere lo scontrino: scrivi tu i dati'); }
    const { error } = await su;
    if (error) { console.warn(error); toast('Foto non caricata: controlla la connessione'); }
    const d = datiScontrino(testo, TODAY);
    // se quel giorno c'è un solo cantiere, la spesa va su quello
    const delGiorno = lavoriTutti().filter(l => lavoraIl(l, d.data));
    const spesa = { data: d.data, importo: d.importo || '', categoria: d.categoria, fornitore: d.fornitore, descrizione: 'Scontrino',
      lavoroId: delGiorno.length === 1 ? delGiorno[0].key : '', fissoId: '', foto: error ? '' : path, letto: true, testo: testo.slice(0, 3000) };
    UI.leggo = '';
    if (d.importo) { id = await salva('spese', null, spesa); if (id) toast(`Spesa di ${eur(d.importo)} registrata in ${catNome(d.categoria)}`); }
    else toast("Non trovo il totale: scrivilo tu");
    formSpesa(id, id ? {} : spesa);
  } catch (e) { console.warn(e); toast('Foto non valida'); }
  finally { UI.leggo = ''; render(); }
}

/* ---------- accesso ---------- */
function vistaLogin() {
  return `<section class="card login"><h3>Accedi</h3><div class="small muted">Usa le stesse credenziali del Diario di Posa.</div>
  <form id="loginForm" class="grid2" style="grid-template-columns:1fr">
    ${F('Email', '<input name="email" type="email" autocomplete="username" required>')}
    ${F('Password', '<input name="password" type="password" autocomplete="current-password" required>')}
    <button class="btn dark" type="submit">Entra</button></form></section>`;
}

/* ---------- disegno ---------- */
function render() {
  MEMO = new Map();
  const main = $('#main');
  const logged = !!S.uid;
  $('#tabsNav').hidden = !logged; $('#cfgBtn').hidden = !logged;
  if (!logged) { main.innerHTML = vistaLogin(); return; }
  if (!UI.caricati) { main.innerHTML = '<div class="empty">Leggo i dati…</div>'; return; }
  $('#tabs').innerHTML = TABS.map(([k, l]) => `<button class="tab" type="button" data-act="tab" data-arg="${k}" aria-current="${k === UI.tab}"><svg viewBox="0 0 24 24" aria-hidden="true">${ICON[k]}</svg>${l}</button>`).join('');
  const V = { home: vistaHome, calendario: vistaCalendario, cantieri: vistaCantieri, spese: vistaSpese, fissi: vistaFissi, cassa: vistaCassa, report: vistaReport }[UI.tab] || vistaHome;
  main.innerHTML = V();
  riempiAnteprime();
}

/* ---------- eventi ---------- */
document.addEventListener('click', async e => {
  const b = e.target.closest('[data-act]'); if (!b) return;
  const { act, arg, id } = b.dataset;
  switch (act) {
    case 'kmRicalcola': { toast('Calcolo i km…'); closeSheet(); await kmAutomatici(arg); const x = S.conti.cantieri[arg] || {}; toast(x.kmAuto ? `${String(x.km).replace('.', ',')} km da ${partenza().split(',')[0]}` : 'Indirizzo non trovato sulla mappa'); apriCantiere(arg); break; }
    case 'tab': UI.tab = arg; location.hash = arg; scrollTo(0, 0); render(); break;
    case 'mese': UI.mese = shiftMonth(UI.mese, +arg); UI.anno = UI.mese.slice(0, 4); if (UI.tab === 'calendario') UI.day = TODAY.startsWith(UI.mese) ? TODAY : UI.mese + '-01'; render(); break;
    case 'calDay': UI.day = arg; if (!arg.startsWith(UI.mese)) { UI.mese = arg.slice(0, 7); UI.anno = arg.slice(0, 4); } render(); $('#giorno')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); break;
    case 'vaiReport': UI.tab = 'report'; UI.repPer = 'mese'; UI.repRef = UI.mese + '-01'; location.hash = 'report'; scrollTo(0, 0); render(); break;
    case 'repPer': UI.repPer = arg; render(); break;
    case 'rep': UI.repRef = spostaPeriodo(UI.repPer, UI.repRef, +arg); render(); break;
    case 'repVai': UI.repRef = arg; render(); scrollTo(0, 0); break;
    case 'stampa': window.print(); break;
    case 'anno': UI.anno = String(+UI.anno + +arg); render(); break;
    case 'spesePer': UI.spesePer = arg; render(); break;
    case 'cassaPer': UI.cassaPer = arg; render(); break;
    case 'cantF': UI.cantF = arg; render(); break;
    case 'addRiga': { const box = $(arg === 'mat' ? '#rMat' : '#rMan'); box.insertAdjacentHTML('beforeend', arg === 'mat' ? rigaMat() : rigaMan()); box.lastElementChild.querySelector('input').focus(); break; }
    case 'delRiga': b.closest('.riga')?.remove(); break;
    case 'close': closeSheet(); break;
    case 'spesa': formSpesa(id, arg ? { data: arg } : {}); break;
    case 'spesaCantiere': { const l = lavoroDi(arg); formSpesa(null, { lavoroId: arg, data: l?.data || TODAY }); break; }
    case 'smista': formSmista(id); break;
    case 'cantiere': apriCantiere(arg); break;
    case 'rid35': await salva('cfg', 'impostazioni', { ...S.conti.cfg, rid35: true }); toast('Riduzione INPS del 35% attivata'); break;
    case 'delSpesa': { const f = S.conti.spese.find(x => x.id === id)?.foto; if (await elimina('spese', id)) { if (f) sb.storage.from('social').remove([f]); closeSheet(); toast('Spesa eliminata'); } break; }
    case 'fotoScontrino': { e.preventDefault(); const im = b.querySelector('img'); if (im?.src) window.open(im.src, '_blank'); break; }
    case 'fisso': formFisso(id); break;
    case 'fissoSug': { const s = suggerimentiFissi()[+arg]; if (s) formFisso(null, { nome: s[0], freq: s[1], categoria: s[2], scadenza: s[3] || '', voce: s[4] || '' }); break; }
    case 'voceFA': { const v = VOCI_FA().find(v => v[0] === arg), x = v && fissoDiVoce(v); if (x) formFisso(x.id); else if (v) formFisso(null, { nome: v[1], freq: v[2], categoria: v[3], scadenza: v[4], voce: v[0] }); break; }
    case 'delFisso': if (await elimina('fissi', id)) { closeSheet(); toast('Costo fisso eliminato'); } break;
    case 'impostazioni': formImpostazioni(); break;
    case 'saldo': formSaldo(); break;
    case 'pocketNomi': formPocketNomi(); break;
    case 'pocketFatto': { const v = !S.conti.pocket[arg]?.fatto; if (await salva('pocket', arg, { fatto: v, il: TODAY })) toast(v ? 'Segnato come spostato' : 'Tolto il segno'); break; }
    case 'cfgReset': await salva('cfg', 'impostazioni', { ...CFG0, inizio: INIZIO(), saldoIniziale: CFG().saldoIniziale }); closeSheet(); toast('Valori di partenza ripristinati'); break;
  }
});
document.addEventListener('submit', async e => {
  if (e.target.id !== 'quickSpesa') return;
  e.preventDefault();
  const fd = new FormData(e.target), importo = n2(fd.get('importo'));
  if (!importo) { toast("Scrivi l'importo"); return; }
  const data = fd.get('data') || TODAY;
  const delGiorno = lavoriTutti().filter(l => lavoraIl(l, data));
  const d = { data, importo, categoria: fd.get('categoria'), fornitore: String(fd.get('fornitore') || '').trim(), descrizione: '', lavoroId: delGiorno.length === 1 ? delGiorno[0].key : '', fissoId: '' };
  if (await salva('spese', null, d)) toast(data < INIZIO() ? `Spesa salvata, ma è prima del ${fmtData(INIZIO())}: non entra nei conti` : `Spesa di ${eur(importo)} aggiunta in ${catNome(d.categoria)}`);
});
document.addEventListener('change', e => {
  if (e.target.id === 'upScontrino' && e.target.files.length) { const f = e.target.files[0]; e.target.value = ''; fotoScontrino(f); }
});
document.addEventListener('submit', async e => {
  if (e.target.id !== 'loginForm') return;
  e.preventDefault();
  const fd = new FormData(e.target);
  const { error } = await sb.auth.signInWithPassword({ email: String(fd.get('email')).trim(), password: String(fd.get('password')) });
  if (error) toast('Email o password non corrette');
});
addEventListener('hashchange', () => { const h = location.hash.slice(1).replace('giornata', 'calendario'); if (TABS.some(t => t[0] === h) && h !== UI.tab) { UI.tab = h; render(); } });

/* ---------- avvio ---------- */
{
  const h = location.hash.slice(1).replace('giornata', 'calendario'); if (TABS.some(t => t[0] === h)) UI.tab = h;
  let avviato = false;
  sb.auth.onAuthStateChange(async (_ev, session) => {
    const uid = session?.user?.id || null;
    if (uid === S.uid && avviato) return;
    avviato = true; S.uid = uid; S.email = session?.user?.email || '';
    if (!uid) { UI.caricati = false; render(); return; }
    render();
    setTimeout(async () => { await trovaOwner(); await carica(); }, 0);
  });
  addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && S.uid && UI.caricati) carica(); });
}
