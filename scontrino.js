// Lettura della foto di uno scontrino: testo con Tesseract (gira nel telefono, gratis, niente chiavi),
// poi importo, data, negozio e categoria cercati nel testo. Il risultato va sempre ricontrollato.

const TESSERACT = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';

let caricamento = null;
function caricaTesseract() {
  if (window.Tesseract) return Promise.resolve(window.Tesseract);
  return caricamento ||= new Promise((ok, ko) => {
    const s = document.createElement('script');
    s.src = TESSERACT; s.onload = () => ok(window.Tesseract); s.onerror = () => { caricamento = null; ko(new Error('Tesseract non raggiungibile')); };
    document.head.appendChild(s);
  });
}

/** Foto ridotta e in scala di grigi con più contrasto: si legge meglio e si carica in fretta. */
export async function preparaFoto(file, max = 1800) {
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas'); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  const g = c.getContext('2d'); g.drawImage(bmp, 0, 0, c.width, c.height);
  const foto = await new Promise(r => c.toBlob(b => r(b || file), 'image/jpeg', .82));
  const im = g.getImageData(0, 0, c.width, c.height), d = im.data;
  for (let i = 0; i < d.length; i += 4) {
    const y = .299 * d[i] + .587 * d[i + 1] + .114 * d[i + 2];
    const v = Math.max(0, Math.min(255, (y - 128) * 1.5 + 140));
    d[i] = d[i + 1] = d[i + 2] = v;
  }
  g.putImageData(im, 0, 0);
  return { foto, perLettura: c };
}

let lettore = null;
/** Testo dell'immagine. alPasso(0..1) per la barra di avanzamento. */
export async function leggiTesto(immagine, alPasso = () => {}) {
  const T = await caricaTesseract();
  if (!lettore) lettore = T.createWorker('ita', 1, { logger: m => { if (m.status === 'recognizing text') alPasso(m.progress); } });
  const w = await lettore;
  const { data } = await w.recognize(immagine);
  return data.text || '';
}

/* ---------- dal testo ai dati ---------- */
const NUM = /(\d{1,3}(?:[.\s']\d{3})+|\d+)\s?[,.]\s?(\d{2})(?!\d)/g;
const numero = (int, dec) => parseFloat(int.replace(/[.\s']/g, '') + '.' + dec);
const importiDi = riga => [...riga.matchAll(NUM)].map(m => numero(m[1], m[2])).filter(v => v > 0 && v < 100000);

/** Il totale: prima le righe «totale», poi «pagato / carta», infine il numero più alto credibile. */
export function trovaTotale(righe) {
  const prove = [
    [/totale\s*(complessivo|documento|euro|eur|€)/i, null],
    [/^\W*(totale\b|tot\b\.?)(?!.*(iva|imponib|sconto|pezzi|articoli|n\.))/i, /sub\s*tot/i],
    [/(importo\s*pagato|pagamento\s*(elettronico|carta|bancomat|pos)|da\s*pagare|carta\s*di\s*credito|bancomat|contactless)/i, null],
  ];
  for (const [re, no] of prove) for (let i = 0; i < righe.length; i++) {
    if (!re.test(righe[i]) || (no && no.test(righe[i]))) continue;
    // a volte l'importo finisce sulla riga sotto
    const v = importiDi(righe[i]).pop() ?? importiDi(righe[i + 1] || '').pop();
    if (v) return v;
  }
  const tutti = righe.filter(r => !/(resto|contant|iva|imponib|p\.?\s?iva|tel|c\.?f\.?|cod)/i.test(r)).flatMap(importiDi).filter(v => v < 5000);
  return tutti.length ? Math.max(...tutti) : 0;
}

export function trovaData(testo, oggi) {
  const re = /(?<!\d)(\d{1,2})\s?[\/\-.]\s?(\d{1,2})\s?[\/\-.]\s?(\d{4}|\d{2})(?!\d)/g;
  for (const m of testo.matchAll(re)) {
    let [, g, me, a] = m; g = +g; me = +me; a = a.length === 2 ? 2000 + +a : +a;
    if (me < 1 || me > 12 || g < 1 || g > 31 || a < 2015) continue;
    const d = `${a}-${String(me).padStart(2, '0')}-${String(g).padStart(2, '0')}`;
    if (oggi && d > oggi) continue;
    return d;
  }
  return '';
}

const NEGOZI = [
  ['Würth', /w[uüû]rth/i], ['Berner', /berner/i], ['Leroy Merlin', /leroy|merlin/i], ['Bricoman', /bricoman/i], ['Bricocenter', /brico\s*center/i],
  ['Brico io', /brico\s*io\b/i], ['OBI', /\bobi\b/i], ['Bricofer', /bricofer/i], ['Self', /\bself\s*(italia|s\.?p\.?a)/i], ['Hilti', /hilti/i],
  ['Eni', /\beni\b|enilive|agip/i], ['Q8', /\bq\s?8\b|kuwait/i], ['Esso', /\besso\b/i], ['IP', /\bip\b.*(api|plus)|italiana petroli/i], ['Tamoil', /tamoil/i], ['Shell', /\bshell\b/i], ['Repsol', /repsol/i],
  ['Autostrade', /autostrad|telepass|casello/i], ['Autogrill', /autogrill/i], ['Sarni', /sarni/i], ['Chef Express', /chef\s*express/i],
  ['TIM', /\btim\b|telecom/i], ['Vodafone', /vodafone/i], ['WindTre', /wind\s*tre|windtre/i], ['Iliad', /iliad/i], ['Amazon', /amazon/i],
  ['Decathlon', /decathlon/i], ['Ikea', /ikea/i], ['Euronics', /euronics/i], ['MediaWorld', /media\s*world/i],
];
const GENERICHE = /(documento|commerciale|scontrino|fiscale|vendita|prestazione|benvenut|grazie|arrivederci|p\.?\s?iva|partita|c\.?\s?f\b|cod\.?\s?fisc|via |viale|piazza|corso|tel\b|telefono|fax|www|http|cassa|operatore|rt\b|data|ora\b|n\.\s?\d|euro|descrizione|prezzo|quantit|\d{5})/i;

export function trovaNegozio(righe) {
  const tutto = righe.join('\n');
  for (const [nome, re] of NEGOZI) if (re.test(tutto)) return nome;
  for (const r of righe.slice(0, 8)) {
    const t = r.replace(/[^A-Za-zÀ-ÿ0-9&'.\s-]/g, ' ').replace(/\s+/g, ' ').trim();
    if ((t.match(/[A-Za-zÀ-ÿ]/g) || []).length < 4 || GENERICHE.test(t) || /\d[.,]\d{2}/.test(t)) continue;
    return t.toLowerCase().replace(/(^|[\s'-])\S/g, s => s.toUpperCase()).replace(/\b(Srl|Spa|Snc|Sas)\b/gi, s => s.toLowerCase()).slice(0, 40);
  }
  return '';
}

// parole che fanno capire la categoria: nel nome del negozio contano di più che nel resto dello scontrino
const SEGNI = {
  carburante: /gasolio|diesel|benzin|carburant|erogat|self\s*service|\blitri\b|\blt\b|\beni\b|enilive|agip|q\s?8|esso|tamoil|shell|repsol|italiana petroli|adblue/i,
  pedaggi: /autostrad|pedagg|casello|telepass|parchegg|\bsosta\b|park/i,
  pasti: /\bbar\b|ristor|pizz|trattor|osteria|panin|caff[eè]|cappuccin|brioche|cornett|coperto|acqua\s*nat|bevand|autogrill|sarni|chef express|tavola calda|men[uù]\b|pranzo/i,
  furgone: /tagliand|gomm(e|ista)|pneumat|officina|autoricamb|carrozzer|revision|lavaggio|autolavag|olio motore|tergicrist/i,
  attrezzatura: /trapan|avvitator|smerigli|flex\b|makita|hilti|dewalt|bosch\s*prof|milwaukee|festool|metabo|utensil|livella|\blama\b|punte|seghetto|scala\b|cassetta attrezzi/i,
  dpi: /antinfortun|scarpe|guant|\bdpi\b|tuta\b|pantalon|giubbin|abbigliament|occhiali prot|mascherin|cuffie/i,
  telefono: /\btim\b|vodafone|wind\s*tre|iliad|ricarica|telefon|cancelleria|toner|cartucc|risma/i,
  materiale: /silicon|schiuma|poliuretan|vit[ei]\b|tassell|ferrament|edil|brico|leroy|w[uüû]rth|berner|colla|nastro|sigillant|guarnizion|profil|coprifil|zanzarier|cerniera|maniglia|stucco|cemento|malta|sacch|bulloner|rivett|fischer|tasselli|cunei|spessori/i,
};
export function trovaCategoria(negozio, testo) {
  let meglio = 'altro', punti = 0;
  for (const [cat, re] of Object.entries(SEGNI)) {
    const n = (negozio && re.test(negozio) ? 3 : 0) + (testo.match(new RegExp(re.source, 'gi')) || []).length;
    if (n > punti) { meglio = cat; punti = n; }
  }
  return meglio;
}

/** Tutto insieme: dal testo letto ai campi della spesa. */
export function datiScontrino(testo, oggi) {
  const righe = testo.split(/\r?\n/).map(r => r.trim()).filter(Boolean);
  const negozio = trovaNegozio(righe);
  return { importo: trovaTotale(righe), data: trovaData(testo, oggi) || oggi, fornitore: negozio, categoria: trovaCategoria(negozio, testo) };
}
