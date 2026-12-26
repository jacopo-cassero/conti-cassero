# Conti Cassero

Gestionale delle spese per Cassero Installazioni, collegato al Diario di Posa (stesso login, stesso database Supabase).

- **Giornata**: quanto ti resta di una giornata, dopo le spese del giorno, la quota dei costi fissi e le tasse; l'incasso minimo al giorno per andare in pari; il margine degli ultimi cantieri.
- **Spese**: le spese registrate qui e quelle del Diario, smistate per categoria e collegate ai cantieri.
- **Costi fissi**: furgone, telefono, commercialista, INPS fissi… divisi per mese e per giorno lavorato.
- **Cassa e tasse**: come si divide l'incassato (tasse e INPS, costi fissi, spese, quello che resta a te) e la stima delle tasse del forfettario.
- **Social**: foto e video dei cantieri, con stato (da usare, in lavorazione, pubblicato), cantiere e idea per il post. Si possono usare anche le foto già caricate nel Diario.

Il Diario viene solo letto: questa app scrive nella tabella `conti_records` e nel bucket `social` (vedi `supabase/conti.sql`).

## Pubblicazione

Come il Diario, su GitHub Pages: repository pubblico `conti-cassero`, **Settings › Pages › Deploy from a branch**, ramo `main`, cartella `/ (root)`.
Indirizzo: `https://jacopo-cassero.github.io/conti-cassero/`. Sullo stesso browser l'accesso è condiviso con il Diario.

Le tasse sono una **stima** (coefficiente 86%, INPS artigiani con valori 2025): aliquota e valori INPS si cambiano dall'ingranaggio in alto. Le cifre definitive le dà il commercialista.
