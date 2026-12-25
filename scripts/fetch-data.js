#!/usr/bin/env node
/**
 * =============================================================================
 * Descarga resultados recientes y próximos partidos desde football-data.org
 * por RANGO DE FECHAS (no por "jornada actual") y los guarda en
 * data/resultados.json y data/proximos.json.
 *
 * POR QUÉ POR FECHAS Y NO POR "currentMatchday":
 * La primera versión de este script confiaba en el campo currentMatchday
 * que football-data.org calcula automáticamente. Es un algoritmo heurístico
 * (mira el último y el próximo partido y adivina en qué jornada estamos) y
 * puede adelantarse o atrasarse respecto a la numeración real cuando hay
 * partidos aplazados o reordenados — nos pasó: importó la Jornada 6 cuando
 * la Jornada 5 real aún no se había jugado. Pedir los partidos por fecha
 * (hoy ± 10 días, el máximo que permite el plan gratuito por consulta) evita
 * ese problema de raíz: cada partido lleva su propio número de jornada real
 * (m.matchday), tal cual lo da la API, sin que este script tenga que
 * adivinar nada.
 *
 * Este script NO corre en el navegador: se ejecuta desde GitHub Actions
 * (ver .github/workflows/actualizar-datos.yml), donde el token vive como
 * Secret del repo y nunca queda expuesto en el código público.
 *
 * Además (desde dic-2026):
 *  - Segunda y Liga F desde el JSON público de ESPN (sin clave).
 *  - El boleto oficial de la jornada abierta → data/boleto.json, enlazado
 *    con los partidos reales para saber liga, fecha e id de cada uno.
 *  - Copia de cada boleto en data/boletos-historico.json (para el backtest).
 *
 * Requiere Node 18+ (usa fetch nativo).
 * =============================================================================
 */

const fs = require('fs');
const path = require('path');

const TOKEN = process.env.FOOTBALL_DATA_TOKEN;
const {
  parseBoletoHtml, parsePremiosHtml, normalizeEspnEvent, matchFixture, nameScore,
} = require('./boleto-lib');
const { buildPlantillas } = require('./plantillas');

// Fuente del boleto oficial abierto (15 partidos + porcentajes de casas y LAE).
// SELAE no publica los emparejamientos de la jornada abierta en JSON y además
// bloquea las IPs de servidores, así que se lee de una página pública de
// pronósticos. Si un día cambia de dirección, cámbiala aquí o en el Secret
// BOLETO_URL (sin tocar código).
const BOLETO_URL = process.env.BOLETO_URL || 'https://www.laranadetrespatas.com/quiniela-inteligente';
// Escrutinio (recaudación y premios) de cada jornada, para el histórico
const PREMIOS_URL = process.env.PREMIOS_URL || 'https://www.quinieladirecta.es/quiniela/jornada-';
const ESPN_BASE = 'https://site.api.espn.com/apis/site/v2/sports/soccer';
const UA = 'Mozilla/5.0 (compatible; quiniela-bot/1.0; +https://github.com/rsimonneau/pronostico_quiniela_2026)';
const BASE = 'https://api.football-data.org/v4';
const DATA_DIR = path.join(__dirname, '..', 'data');
const MAX_DIAS_RANGO = 10; // límite del plan gratuito por consulta de fechas

async function apiGet(endpoint, params = {}) {
  const url = new URL(BASE + endpoint);
  Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));
  const res = await fetch(url, { headers: { 'X-Auth-Token': TOKEN } });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} en ${endpoint}: ${await res.text()}`);
  }
  return res.json();
}

function fechaISO(date) {
  return date.toISOString().slice(0, 10); // YYYY-MM-DD
}

function normalizeMatch(m, leagueKey) {
  const gh = m.score && m.score.fullTime ? m.score.fullTime.home : null;
  const ga = m.score && m.score.fullTime ? m.score.fullTime.away : null;
  let resultado = null;
  if (gh !== null && ga !== null) {
    resultado = gh > ga ? 'H' : (gh < ga ? 'A' : 'D');
  }
  return {
    id: `fd_${m.id}`,
    league: leagueKey,
    date: m.utcDate,
    round: `Jornada ${m.matchday}`,
    home: m.homeTeam.name,
    away: m.awayTeam.name,
    golesLocal: gh,
    golesVisitante: ga,
    resultado,
  };
}

function loadJson(file, fallback) {
  const p = path.join(DATA_DIR, file);
  if (!fs.existsSync(p)) return fallback;
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fallback; }
}

function saveJson(file, data) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(path.join(DATA_DIR, file), JSON.stringify(data, null, 2) + '\n');
}

function ymd(date) { return fechaISO(date).replace(/-/g, ''); }

// ESPN responde 400 a los rangos de fechas: se pide día a día (5 en paralelo).
async function espnDay(code, day) {
  const url = `${ESPN_BASE}/${code}/scoreboard?dates=${ymd(day)}`;
  for (let intento = 0; intento < 3; intento++) {
    const res = await fetch(url, { headers: { 'User-Agent': UA } });
    if (res.ok) return (await res.json()).events || [];
    if (res.status < 500 && res.status !== 429) throw new Error(`HTTP ${res.status} en ESPN ${code} (${ymd(day)})`);
    await new Promise(r => setTimeout(r, 1500 * (intento + 1)));
  }
  throw new Error(`ESPN ${code} no responde (${ymd(day)})`);
}

async function espnRange(code, from, to) {
  const days = [];
  for (let d = new Date(from); d <= to; d = new Date(d.getTime() + 86400000)) days.push(d);
  const events = [];
  const errores = [];
  for (let i = 0; i < days.length; i += 5) {
    const lote = await Promise.allSettled(days.slice(i, i + 5).map(d => espnDay(code, d)));
    lote.forEach(r => r.status === 'fulfilled' ? events.push(...r.value) : errores.push(r.reason.message));
  }
  if (errores.length) console.log(`   ${errores.length} día(s) con error en ESPN ${code}: ${errores[0]}`);
  if (errores.length === days.length) throw new Error(errores[0]);
  return events;
}

/** Lee el HTML respetando su codificación (la página del boleto va en ISO-8859-1). */
async function readHtml(res) {
  const buf = Buffer.from(await res.arrayBuffer());
  const head = buf.slice(0, 4096).toString('latin1');
  const m = (res.headers.get('content-type') || '').match(/charset=([\w-]+)/i)
    || head.match(/<meta[^>]+charset=["']?([\w-]+)/i);
  let charset = m ? m[1].toLowerCase() : 'utf-8';
  if (charset === 'iso-8859-1' || charset === 'latin1') charset = 'windows-1252';
  let text = new TextDecoder(charset).decode(buf);
  if (charset === 'utf-8' && text.includes('\uFFFD')) text = new TextDecoder('windows-1252').decode(buf);
  return text;
}

/** Temporada actual: empieza el 1 de julio. */
function inicioTemporada(hoy) {
  const y = hoy.getUTCMonth() >= 6 ? hoy.getUTCFullYear() : hoy.getUTCFullYear() - 1;
  return new Date(Date.UTC(y, 6, 1));
}

async function fetchFootballData(leagueKey, cfg, desde, hoy, hasta, resultadosById, proximos) {
  if (!TOKEN) throw new Error('falta FOOTBALL_DATA_TOKEN');
  console.log(`↓ ${leagueKey} (football-data ${cfg.code}): ${fechaISO(desde)} → ${fechaISO(hasta)}`);
  // Temporada completa de partidos terminados (1 petición): así la
  // clasificación y el Elo tienen todos los resultados, no solo los recientes.
  const pasados = await apiGet(`/competitions/${cfg.code}/matches`, { status: 'FINISHED' });
  (pasados.matches || []).forEach(m => {
    const norm = normalizeMatch(m, leagueKey);
    if (norm.resultado) resultadosById.set(norm.id, norm);
  });
  const futuros = await apiGet(`/competitions/${cfg.code}/matches`, { dateFrom: fechaISO(hoy), dateTo: fechaISO(hasta) });
  (futuros.matches || []).forEach(m => {
    const norm = normalizeMatch(m, leagueKey);
    if (norm.resultado) resultadosById.set(norm.id, norm);
    else proximos.push({ id: norm.id, league: leagueKey, date: norm.date, round: norm.round, home: norm.home, away: norm.away });
  });
}

/**
 * cfg.grupo ('otra'): ligas extranjeras del boleto. Se guardan con esa clave,
 * solo para enlazar partidos y traer resultados (no alimentan el Elo), así
 * que basta con los últimos días.
 */
async function fetchEspn(configKey, cfg, hoy, hasta, resultadosById, proximos) {
  const leagueKey = cfg.grupo || configKey;
  // Primera ejecución de una liga ESPN: se descarga toda la temporada para
  // que el Elo arranque con datos reales. Después, solo los últimos 10 días.
  const yaHay = !!cfg.grupo || [...resultadosById.values()].some(r => r.league === leagueKey);
  const desde = yaHay ? new Date(hoy.getTime() - MAX_DIAS_RANGO * 86400000) : inicioTemporada(hoy);
  console.log(`↓ ${configKey} (ESPN ${cfg.code}): ${fechaISO(desde)} → ${fechaISO(hasta)}${yaHay ? '' : ' (temporada completa)'}`);
  const events = await espnRange(cfg.code, desde, hasta);
  let r = 0, p = 0;
  events.forEach(ev => {
    const norm = normalizeEspnEvent(ev, leagueKey);
    if (!norm) return;
    if (norm.resultado) { resultadosById.set(norm.id, norm); r++; }
    else if (new Date(norm.date) >= new Date(hoy.getTime() - 86400000)) {
      proximos.push({ id: norm.id, league: leagueKey, date: norm.date, round: norm.round, home: norm.home, away: norm.away });
      p++;
    }
  });
  console.log(`   ${r} resultados, ${p} próximos`);
}

async function fetchBoleto(fixtures) {
  console.log(`↓ Boleto oficial: ${BOLETO_URL}`);
  const res = await fetch(BOLETO_URL, { headers: { 'User-Agent': UA, 'Accept-Language': 'es-ES,es;q=0.9' } });
  if (!res.ok) throw new Error(`HTTP ${res.status} al leer el boleto`);
  const parsed = parseBoletoHtml(await readHtml(res));
  const avisos = [];
  if (parsed.partidos.length < 15) {
    avisos.push(`Solo se han leído ${parsed.partidos.length} de 15 partidos del boleto (¿ha cambiado el formato de la página?).`);
  }
  const partidos = parsed.partidos.map(p => {
    const f = matchFixture(p, fixtures, parsed.fechaSorteo);
    if (!f) avisos.push(`Partido ${p.n} (${p.local} - ${p.visitante}) no encontrado en las ligas configuradas: se tratará como "otra competición".`);
    return {
      ...p,
      league: f ? f.league : null,
      fixtureId: f ? f.id : null,
      // Ligas extranjeras: se conserva el nombre del boleto
      home: f && f.league !== 'otra' ? f.home : p.local,
      away: f && f.league !== 'otra' ? f.away : p.visitante,
      date: f ? f.date : null,
    };
  });
  return {
    fuente: BOLETO_URL,
    actualizado: new Date().toISOString(),
    jornada: parsed.jornada,
    fechaSorteo: parsed.fechaSorteo,
    partidos,
    avisos,
  };
}

async function main() {
  const leaguesConfig = loadJson('leagues-config.json', {});
  const existingResultados = loadJson('resultados.json', []);
  const resultadosById = new Map(existingResultados.map(r => [r.id, r]));
  const proximos = [];
  const errores = [];

  const hoy = new Date();
  const desde = new Date(hoy); desde.setDate(desde.getDate() - MAX_DIAS_RANGO);
  const hasta = new Date(hoy); hasta.setDate(hasta.getDate() + MAX_DIAS_RANGO);

  for (const [leagueKey, cfg] of Object.entries(leaguesConfig)) {
    try {
      if (cfg && cfg.provider === 'football-data' && cfg.code) {
        await fetchFootballData(leagueKey, cfg, desde, hoy, hasta, resultadosById, proximos);
      } else if (cfg && cfg.provider === 'espn' && cfg.code) {
        await fetchEspn(leagueKey, cfg, hoy, hasta, resultadosById, proximos);
      } else {
        console.log(`⏭  ${leagueKey}: sin automatización configurada.`);
      }
    } catch (err) {
      errores.push(`${leagueKey}: ${err.message}`);
      console.error(`✕ Error en ${leagueKey}: ${err.message}`);
    }
  }

  const resultadosOrdenados = Array.from(resultadosById.values())
    .sort((a, b) => new Date(b.date) - new Date(a.date))
    .slice(0, 3000);
  const proximosOrdenados = proximos.sort((a, b) => new Date(a.date) - new Date(b.date));
  saveJson('resultados.json', resultadosOrdenados);
  saveJson('proximos.json', proximosOrdenados);

  // ---- Plantillas (estado, titularidad, tarjetas) ----
  try {
    console.log('↓ Plantillas');
    const gamesCache = {};
    const teamGamesOf = (league, team) => {
      const k = league + '|' + team;
      if (gamesCache[k] != null) return gamesCache[k];
      const names = [...new Set(resultadosOrdenados.filter(r => r.league === league).flatMap(r => [r.home, r.away]))];
      let best = null, bs = 0;
      names.forEach(n => { const s = nameScore(team, n); if (s > bs) { bs = s; best = n; } });
      return (gamesCache[k] = best && bs >= 0.6
        ? resultadosOrdenados.filter(r => r.league === league && (r.home === best || r.away === best)).length : 0);
    };
    const plantillas = await buildPlantillas({ previous: loadJson('plantillas.json', null), teamGamesOf, nameScore });
    if (plantillas.equipos.length) saveJson('plantillas.json', plantillas);
    const jug = plantillas.equipos.reduce((s, t) => s + t.players.length, 0);
    const bajas = plantillas.equipos.reduce((s, t) => s + t.players.filter(p => p.status !== 'ok').length, 0);
    console.log(`✓ Plantillas: ${plantillas.equipos.length} equipos, ${jug} jugadores, ${bajas} bajas/dudas.`);
  } catch (err) {
    errores.push(`plantillas: ${err.message}`);
    console.error(`✕ Error en plantillas: ${err.message}`);
  }

  // ---- Boleto oficial ----
  try {
    const recientes = resultadosOrdenados.filter(r => Math.abs(new Date(r.date) - hoy) < 12 * 86400000);
    const boleto = await fetchBoleto(proximosOrdenados.concat(recientes));
    const anterior = loadJson('boleto.json', null);
    // No machacar un boleto bueno con una lectura rota
    const valido = boleto.partidos.length >= 15;
    if (valido || !anterior || anterior.jornada !== boleto.jornada) {
      saveJson('boleto.json', boleto);
      console.log(`✓ Boleto jornada ${boleto.jornada} (${boleto.fechaSorteo}): ${boleto.partidos.length} partidos, ${boleto.avisos.length} aviso(s).`);
    } else {
      console.log('⚠ Lectura incompleta del boleto: se mantiene el anterior.');
    }
    if (valido && boleto.jornada) {
      const hist = loadJson('boletos-historico.json', []);
      const key = `${boleto.fechaSorteo || ''}#${boleto.jornada}`;
      const resto = hist.filter(h => `${h.fechaSorteo || ''}#${h.jornada}` !== key);
      resto.unshift(boleto);
      saveJson('boletos-historico.json', resto.slice(0, 120));
    }
    boleto.avisos.forEach(a => console.log('  · ' + a));
  } catch (err) {
    errores.push(`boleto: ${err.message}`);
    console.error(`✕ Error leyendo el boleto: ${err.message}`);
  }

  // ---- Premios oficiales de las últimas jornadas ----
  try {
    const premios = loadJson('premios.json', []);
    const dias = (a, b) => Math.abs(new Date(a) - new Date(b)) / 86400000;
    const pendientes = [];
    loadJson('boletos-historico.json', []).forEach(b => {
      if (dias(b.actualizado, hoy) > 45 || pendientes.some(p => p.jornada === b.jornada)) return;
      if (premios.some(p => p.jornada === b.jornada && dias(p.fecha, b.fechaSorteo) < 60)) return;
      pendientes.push({ jornada: b.jornada, fecha: b.fechaSorteo });
    });
    for (const j of pendientes.slice(0, 5)) {
      const res = await fetch(PREMIOS_URL + j.jornada, { headers: { 'User-Agent': UA } });
      const p = res.ok ? parsePremiosHtml(await readHtml(res), j.jornada) : null;
      if (p) premios.unshift({ ...j, ...p });
      console.log(p ? `✓ Premios jornada ${j.jornada}` : `· Premios jornada ${j.jornada}: aún no disponibles (HTTP ${res.status})`);
    }
    saveJson('premios.json', premios);
  } catch (err) {
    errores.push(`premios: ${err.message}`);
    console.error(`✕ Error leyendo premios: ${err.message}`);
  }

  console.log(`\nHecho: ${resultadosOrdenados.length} resultados, ${proximosOrdenados.length} próximos.`);
  if (errores.length) {
    console.log('Errores:\n - ' + errores.join('\n - '));
    // Solo falla la Action si no ha salido NADA bien
    if (errores.length >= Object.keys(leaguesConfig).length + 1) process.exit(1);
  }
}

main().catch(err => { console.error(err); process.exit(1); });
