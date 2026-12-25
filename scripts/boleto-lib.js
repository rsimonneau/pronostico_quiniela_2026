/**
 * =============================================================================
 * Utilidades puras (sin red) para:
 *   1. Leer el boleto oficial de la Quiniela desde el HTML de una página
 *      pública de pronósticos (tablas de 14 partidos + Pleno al 15 con
 *      porcentajes de casas de apuestas y de LAE).
 *   2. Normalizar partidos de ESPN (Segunda y Liga F).
 *   3. Enlazar cada partido del boleto con un partido real de las APIs
 *      (football-data / ESPN) para saber su liga, su fecha y su id.
 *
 * Se separan de fetch-data.js para poder probarlas sin conexión
 * (ver scripts/test-boleto-lib.js).
 * =============================================================================
 */

// ---------------------------------------------------------------------------
// HTML → filas de tabla
// ---------------------------------------------------------------------------

function decodeEntities(s) {
  return String(s)
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n))
    .replace(/&([a-z])(acute|tilde|grave|uml|cedil);/gi, (m, l, k) => {
      const map = { acute: '́', tilde: '̃', grave: '̀', uml: '̈', cedil: '̧' };
      return (l + map[k.toLowerCase()]).normalize('NFC');
    });
}

function stripTags(s) {
  return decodeEntities(String(s).replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ').trim();
}

/** Devuelve todas las filas <tr> del HTML como arrays de texto de celdas. */
function tableRows(html) {
  const rows = [];
  const trRe = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
  let tr;
  while ((tr = trRe.exec(html))) {
    const cells = [];
    const tdRe = /<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi;
    let td;
    while ((td = tdRe.exec(tr[1]))) cells.push(stripTags(td[1]));
    if (cells.length) rows.push(cells);
  }
  return rows;
}

/** Todos los números (enteros o decimales con coma/punto) de un array de celdas. */
function numbersIn(cells) {
  const out = [];
  cells.forEach(c => {
    const m = String(c).match(/\d+(?:[.,]\d+)?/g);
    if (m) m.forEach(x => out.push(parseFloat(x.replace(',', '.'))));
  });
  return out;
}

const isTeamText = s => !!s && /[a-záéíóúñü]/i.test(s) && !/^(local|visitante|equipo|partido|condici[oó]n|casas|lae)\b/i.test(s);

/** Tres porcentajes que suman ~100 → objeto {1,X,2} normalizado a 0..1. */
function triple(nums) {
  if (!nums || nums.length < 3) return null;
  const [a, b, c] = nums;
  const s = a + b + c;
  if (s < 90 || s > 110) return null;
  return { '1': a / s, X: b / s, '2': c / s };
}
function quad(nums) {
  if (!nums || nums.length < 4) return null;
  const [a, b, c, d] = nums;
  const s = a + b + c + d;
  if (s < 90 || s > 110) return null;
  return { '0': a / s, '1': b / s, '2': c / s, M: d / s };
}

/**
 * Lee el boleto de la página de pronósticos.
 * Formato esperado (comprobado en dic-2026):
 *   - Tabla de partidos: Nº | Local | Visitante | Casas 1 | Casas X | Casas 2 | LAE 1/X/2
 *   - Tabla del Pleno al 15: Equipo | Local/Visitante | Casas 0 | 1 | 2 | M | LAE 0/1/2/M
 * LAE aparece como "pendiente" hasta que hay datos de venta.
 * El parser es defensivo: si algo no cuadra deja el campo a null.
 */
function parseBoletoHtml(html) {
  const text = stripTags(html);
  const rows = tableRows(html);
  const partidos = new Map();
  const pleno = { local: null, visitante: null, casasGoles: {}, laeGoles: {} };

  rows.forEach(cells => {
    // Fila de partido 1..14
    const n = /^\d{1,2}$/.test(cells[0]) ? parseInt(cells[0], 10) : NaN;
    if (n >= 1 && n <= 14 && isTeamText(cells[1]) && isTeamText(cells[2]) && !partidos.has(n)) {
      const nums = numbersIn(cells.slice(3));
      partidos.set(n, {
        n,
        local: cells[1],
        visitante: cells[2],
        casas: triple(nums.slice(0, 3)),
        lae: triple(nums.slice(3, 6)),
      });
      return;
    }
    // Fila del Pleno al 15: "Equipo | Local | ..." o "Equipo | Visitante | ..."
    const condIdx = cells.findIndex(c => /^(local|visitante)$/i.test(c));
    if (condIdx >= 1 && isTeamText(cells[0])) {
      const side = /^local$/i.test(cells[condIdx]) ? 'local' : 'visitante';
      if (pleno[side]) return;
      const nums = numbersIn(cells.slice(condIdx + 1));
      pleno[side] = cells[0];
      pleno.casasGoles[side] = quad(nums.slice(0, 4));
      pleno.laeGoles[side] = quad(nums.slice(4, 8));
    }
  });

  const jm = text.match(/jornada\s+(\d{1,2})\b/i);
  const fm = text.match(/(?:sorteo|domingo|s[aá]bado|lunes|martes|mi[eé]rcoles|jueves|viernes)[^0-9]{0,40}(\d{1,2})\/(\d{1,2})\/(\d{4})/i)
    || text.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);

  const lista = [...partidos.values()].sort((a, b) => a.n - b.n);
  if (pleno.local && pleno.visitante) {
    lista.push({
      n: 15, local: pleno.local, visitante: pleno.visitante, pleno: true,
      casas: null, lae: null,
      casasGoles: pleno.casasGoles.local && pleno.casasGoles.visitante ? pleno.casasGoles : null,
      laeGoles: pleno.laeGoles.local && pleno.laeGoles.visitante ? pleno.laeGoles : null,
    });
  }
  return {
    jornada: jm ? parseInt(jm[1], 10) : null,
    fechaSorteo: fm ? `${fm[3]}-${String(fm[2]).padStart(2, '0')}-${String(fm[1]).padStart(2, '0')}` : null,
    partidos: lista,
  };
}

// ---------------------------------------------------------------------------
// ESPN → formato interno
// ---------------------------------------------------------------------------

function normalizeEspnEvent(ev, leagueKey) {
  const comp = ev.competitions && ev.competitions[0];
  if (!comp) return null;
  const home = (comp.competitors || []).find(c => c.homeAway === 'home');
  const away = (comp.competitors || []).find(c => c.homeAway === 'away');
  if (!home || !away) return null;
  const st = (comp.status || ev.status || {}).type || {};
  // Ojo: los aplazados también llegan con state 'post' (0-0) pero sin completed
  const done = st.completed === true;
  const gh = done ? parseInt(home.score, 10) : null;
  const ga = done ? parseInt(away.score, 10) : null;
  const ok = done && Number.isFinite(gh) && Number.isFinite(ga);
  const d = new Date(ev.date);
  return {
    id: `espn_${ev.id}`,
    league: leagueKey,
    date: ev.date,
    round: `Semana ${weekendLabel(d)}`,
    home: (home.team && (home.team.displayName || home.team.name)) || '?',
    away: (away.team && (away.team.displayName || away.team.name)) || '?',
    golesLocal: ok ? gh : null,
    golesVisitante: ok ? ga : null,
    resultado: ok ? (gh > ga ? 'H' : gh < ga ? 'A' : 'D') : null,
  };
}

/** Etiqueta del fin de semana (lunes de esa semana ISO) para agrupar. */
function weekendLabel(d) {
  const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dow = (x.getUTCDay() + 6) % 7; // 0 = lunes
  x.setUTCDate(x.getUTCDate() - dow);
  return x.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
// Emparejar nombres del boleto ("AT. MADRID", "R. OVIEDO") con las APIs
// ---------------------------------------------------------------------------

const ABREV = {
  at: 'atletico', atl: 'atletico', atco: 'atletico', r: 'real', rl: 'real', ath: 'athletic',
  dep: 'deportivo', dvo: 'deportivo', sp: 'sporting', u: 'union', cd: '', ud: '', sd: '',
};
const STOP = new Set(['cf', 'fc', 'sd', 'cd', 'ud', 'rc', 'rcd', 'sad', 'club', 'de', 'del', 'la', 'el',
  'balompie', 'futbol', 'football', 'femenino', 'fem', 'women', 'w', 'f', 'm', 'b', 'sae', 'cp']);
// Nombres que en el boleto salen cortos y en las APIs largos
const ALIAS = {
  'deportivo': 'deportivo coruna',
  'depor': 'deportivo coruna',
  'sporting': 'sporting gijon',
  'racing santander': 'racing santander',
  'racing': 'racing santander',
  'r santander': 'racing santander',
  'atletico': 'atletico madrid',
  'athletic': 'athletic',
  'rayo': 'rayo vallecano',
  'betis': 'betis',
  'r sociedad': 'real sociedad',
  'espanol': 'espanyol',
  'malaga': 'malaga',
};

function baseNorm(s) {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/\((m|f|fem|masc)\)/g, ' ')
    .replace(/[^a-z0-9.]+/g, ' ')
    .trim();
}

function tokens(s) {
  let t = baseNorm(s).split(/\s+/).map(w => {
    const k = w.replace(/\.$/, '');
    if (w.endsWith('.') && ABREV[k] !== undefined) return ABREV[k];
    return k.replace(/\./g, '');
  }).join(' ').trim();
  if (ALIAS[t]) t = ALIAS[t];
  return t.split(/\s+/).filter(w => w && !STOP.has(w));
}

/** ¿El nombre del boleto apunta a un equipo femenino? */
function isWomenName(s) {
  return /\((f|fem)\)|\bfem(enino)?\b|\bwomen\b/i.test(String(s || ''));
}

/** Parecido 0..1 entre dos nombres de equipo (tokens del corto contenidos en el largo). */
function nameScore(a, b) {
  const ta = tokens(a), tb = tokens(b);
  if (!ta.length || !tb.length) return 0;
  const [sh, lo] = ta.length <= tb.length ? [ta, tb] : [tb, ta];
  const hits = sh.filter(t => lo.some(u => u === t || (t.length >= 5 && u.startsWith(t)) || (u.length >= 5 && t.startsWith(u)))).length;
  if (hits === 0) return 0;
  // Penaliza que el largo tenga muchas palabras extra ("Deportivo" vs "Deportivo Alavés")
  return (hits / sh.length) * (0.75 + 0.25 * hits / lo.length);
}

/**
 * Busca, entre los partidos reales disponibles, el que corresponde a una
 * línea del boleto. Exige que coincidan LOS DOS equipos (eso evita
 * confusiones como "Deportivo" ↔ "Deportivo Alavés" o Real Madrid
 * masculino ↔ femenino).
 */
function matchFixture(item, fixtures, fechaSorteo) {
  const wantsWomen = isWomenName(item.local) || isWomenName(item.visitante);
  let best = null, bestScore = 0;
  const ref = fechaSorteo ? new Date(fechaSorteo + 'T12:00:00Z') : null;
  fixtures.forEach(f => {
    const sh = nameScore(item.local, f.home), sa = nameScore(item.visitante, f.away);
    if (sh < 0.6 || sa < 0.6) return;
    let score = sh + sa;
    if (wantsWomen && f.league === 'liga_f') score += 0.3;
    if (!wantsWomen && f.league !== 'liga_f') score += 0.05;
    if (ref) {
      const days = Math.abs(new Date(f.date) - ref) / 86400000;
      if (days > 6) return; // otra jornada
      score -= days * 0.02;
    }
    if (score > bestScore) { bestScore = score; best = f; }
  });
  return best;
}

/** "29.983,56 €" → 29983.56 */
function importeEs(s) {
  const m = String(s || '').match(/\d[\d.]*(?:,\d+)?/);
  return m ? parseFloat(m[0].replace(/\./g, '').replace(',', '.')) : null;
}

/**
 * Escrutinio de una jornada: filas "14 aciertos | acertantes | premio".
 * Devuelve null si no están las cinco categorías y la recaudación (es decir,
 * mientras la jornada no se haya cerrado o si cambia el formato).
 */
function parsePremiosHtml(html, jornada) {
  const text = stripTags(html);
  if (!new RegExp(`jornada\\s+${jornada}\\b`, 'i').test(text)) return null;
  const categorias = {};
  tableRows(html).forEach(c => {
    const m = String(c[0]).match(/(?:^|\()\s*(1[0-4])\s+aciertos/i);
    if (!m || c.length < 3 || categorias[m[1]] || !/^\s*\d/.test(c[1])) return;
    const premio = /\d/.test(c[2]) ? importeEs(c[2]) : 0;
    categorias[m[1]] = { acertantes: importeEs(c[1]), premio };
  });
  const r = text.match(/recaudaci[oó]n[^0-9]{0,20}(\d{1,3}(?:\.\d{3})+(?:,\d+)?)/i);
  const recaudacion = r ? importeEs(r[1]) : null;
  if (!recaudacion || ['14', '13', '12', '11', '10'].some(k => !categorias[k])) return null;
  // Comprobación: el fondo de 13 debe rondar el 7,5 % de la recaudación
  const c13 = categorias['13'];
  if (c13.acertantes && Math.abs(c13.acertantes * c13.premio / recaudacion - 0.075) > 0.02) return null;
  return { recaudacion, categorias };
}

module.exports = {
  parsePremiosHtml, importeEs,
  parseBoletoHtml, tableRows, stripTags, normalizeEspnEvent, weekendLabel,
  tokens, nameScore, matchFixture, isWomenName,
};
