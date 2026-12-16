/**
 * =============================================================================
 * Plantillas automáticas → data/plantillas.json
 * -----------------------------------------------------------------------------
 * Fuentes (gratis, sin clave):
 *   - ESPN (Primera esp.1, Segunda esp.2, Liga F esp.w.1): plantilla, posición,
 *     partidos jugados, entradas desde el banquillo (→ titularidades),
 *     goles, asistencias y tarjetas.
 *   - LaLiga Fantasy (solo Primera): estado oficial del jugador
 *     (ok / duda / lesionado / sancionado), puntos fantasy y valor.
 *
 * Sanciones en Segunda y Liga F: ninguna fuente gratuita las publica. Se
 * ESTIMAN comparando con la descarga anterior: si un jugador ve una roja, o
 * llega a 5, 10, 15… amarillas (ciclo de 5 en LaLiga), se marca como
 * "sancionado (estimado)" hasta que su equipo juegue el siguiente partido.
 * =============================================================================
 */

const ESPN_BASE = 'https://site.api.espn.com/apis/site/v2/sports/soccer';
const FANTASY_BASE = 'https://fantasy-api.llt-services.com/api';
const FANTASY_HEADERS = {
  'x-app': '2', 'x-lang': 'es', Referer: 'https://fantasy.laliga.com/',
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36',
};
const ESPN_CODES = { primera: 'esp.1', segunda: 'esp.2', liga_f: 'esp.w.1' };

async function getJson(url, headers = {}) {
  for (let i = 0; i < 3; i++) {
    const res = await fetch(url, { headers });
    if (res.ok) return res.json();
    if (res.status < 500 && res.status !== 429) throw new Error(`HTTP ${res.status} ${url}`);
    await new Promise(r => setTimeout(r, 1500 * (i + 1)));
  }
  throw new Error(`Sin respuesta: ${url}`);
}

// ---------------------------------------------------------------------------
// Utilidades puras (probadas en test-plantillas.js)
// ---------------------------------------------------------------------------

function norm(s) {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/** ESPN position → POR / DEF / MED / DEL */
function posFromEspn(p) {
  const a = String((p && (p.abbreviation || p.name)) || '').toUpperCase();
  if (a.startsWith('G')) return 'POR';
  if (a.startsWith('D') || /BACK|DEFEN/.test(a)) return 'DEF';
  if (a.startsWith('M') || /MID/.test(a)) return 'MED';
  if (a.startsWith('F') || a.startsWith('A') || /FORW|STRIK|WING/.test(a)) return 'DEL';
  return 'MED';
}
const POS_FANTASY = { 1: 'POR', 2: 'DEF', 3: 'MED', 4: 'DEL' };

/** Aplana statistics.splits.categories[].stats[] → { nombre: valor } */
function espnStats(athlete) {
  const out = {};
  const cats = (athlete.statistics && athlete.statistics.splits && athlete.statistics.splits.categories) || [];
  cats.forEach(c => (c.stats || []).forEach(s => { out[s.name] = Number(s.value) || 0; }));
  return out;
}

function espnPlayer(a) {
  const st = espnStats(a);
  const apps = st.appearances || 0;
  const subIns = st.subIns || 0;
  const inj = (a.injuries || [])[0];
  return {
    name: a.displayName || a.fullName || '?',
    pos: posFromEspn(a.position),
    apps, starts: Math.max(0, apps - subIns),
    goals: st.totalGoals ?? st.goals ?? 0,
    assists: st.goalAssists ?? st.assists ?? 0,
    yc: st.yellowCards || 0, rc: st.redCards || 0,
    espnInjury: inj ? (inj.status || inj.type || 'lesión') : null,
  };
}

/** Estado fantasy → estado de la app */
function statusFromFantasy(s) {
  s = String(s || '').toLowerCase();
  if (s === 'injured') return { status: 'baja', motivo: 'Lesionado' };
  if (s === 'sanctioned' || s === 'suspended') return { status: 'baja', motivo: 'Sancionado' };
  if (s === 'doubtful') return { status: 'duda', motivo: 'Duda' };
  // out_of_league = filial / cedido / sin ficha: no cuenta como baja (no juega igualmente)
  return { status: 'ok', motivo: null };
}

/** ¿Coinciden dos nombres de jugador? (apellido + inicial, o apodo) */
function samePlayer(a, b) {
  const x = norm(a), y = norm(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const tx = x.split(' '), ty = y.split(' ');
  if (tx.length === 1 || ty.length === 1) {
    const one = tx.length === 1 ? tx[0] : ty[0];
    const many = tx.length === 1 ? ty : tx;
    return one.length >= 4 && many.includes(one);
  }
  const lastX = tx[tx.length - 1], lastY = ty[ty.length - 1];
  return lastX === lastY && tx[0][0] === ty[0][0];
}

/**
 * Sanción estimada por tarjetas comparando con la descarga anterior.
 * prev: jugador de la descarga anterior (o null); teamGames/prevTeamGames:
 * partidos jugados por el equipo ahora y entonces.
 */
function estimateSanction(cur, prev, teamGames) {
  // Ya había una sanción estimada pendiente: se mantiene hasta que el equipo juegue otro partido
  if (prev && prev.sancion && prev.sancion.hastaPartidosEquipo > teamGames) return prev.sancion;
  if (!prev) return null;
  const nuevaRoja = cur.rc > (prev.rc || 0);
  const ciclo = Math.floor(cur.yc / 5) > Math.floor((prev.yc || 0) / 5) && cur.yc > 0;
  if (nuevaRoja || ciclo) {
    return {
      motivo: nuevaRoja ? 'Roja en el último partido (sanción estimada)' : `${cur.yc} amarillas: ciclo de 5 (sanción estimada)`,
      hastaPartidosEquipo: teamGames + 1,
    };
  }
  return null;
}

/**
 * Probabilidad de ser titular (estimada) e importancia del jugador para su
 * equipo (0..1, relativa a los mejores del equipo).
 */
function finishTeam(players, teamGames, league) {
  const games = Math.max(1, teamGames);
  // Rendimiento: media de puntos fantasy si el equipo los tiene (Primera);
  // si no, goles + asistencias por partido. Misma escala para todo el equipo.
  const conFantasy = players.some(p => p.fantasyAvg != null);
  players.forEach(p => {
    const share = Math.min(1, (p.starts || 0) / games);
    p.titular = Math.round(share * 100) / 100;
    p.rendimiento = conFantasy
      ? Math.max(0, p.fantasyAvg || 0)
      : (p.apps ? ((p.goals || 0) + 0.7 * (p.assists || 0)) / p.apps : 0);
    p.rendimiento = Math.round(p.rendimiento * 100) / 100;
  });
  // Importancia = titularidad × (0.6 + 0.4 × rendimiento relativo dentro de su línea)
  ['POR', 'DEF', 'MED', 'DEL'].forEach(pos => {
    const ps = players.filter(p => p.pos === pos);
    const max = Math.max(0.0001, ...ps.map(p => p.rendimiento || 0));
    ps.forEach(p => {
      const rel = (p.rendimiento || 0) / max;
      p.importancia = Math.round(p.titular * (0.6 + 0.4 * rel) * 100) / 100;
    });
  });
  players.sort((a, b) => ({ POR: 0, DEF: 1, MED: 2, DEL: 3 }[a.pos] - { POR: 0, DEF: 1, MED: 2, DEL: 3 }[b.pos]) || (b.importancia - a.importancia));
  return players;
}

// ---------------------------------------------------------------------------
// Descarga
// ---------------------------------------------------------------------------

async function fetchFantasy() {
  const [players, teamsRaw] = await Promise.all([
    getJson(`${FANTASY_BASE}/v1/competition/1/players?x-lang=es`, FANTASY_HEADERS),
    getJson(`${FANTASY_BASE}/v3/teams-master?x-lang=es`, FANTASY_HEADERS),
  ]);
  const unwrap = x => Array.isArray(x) ? x : (x && (x.data || x.elements || x.items || x.teams)) || [];
  const teams = {};
  unwrap(teamsRaw).forEach(t => { teams[String(t.id)] = [t.name, t.shortName, t.slug && String(t.slug).replace(/-/g, ' ')].filter(Boolean); });
  return unwrap(players)
    .filter(p => Number(p.positionId) !== 5) // 5 = entrenador
    .map(p => ({
      name: p.nickname || p.name,
      pos: POS_FANTASY[Number(p.positionId)] || 'MED',
      team: (teams[String(p.teamId)] || [p.team && p.team.name].filter(Boolean))[0] || null,
      teamNames: teams[String(p.teamId)] || [p.team && p.team.name].filter(Boolean),
      teamId: String(p.teamId),
      fantasyStatus: p.playerStatus || 'ok',
      fantasyPts: Number(p.points) || 0,
      fantasyAvg: p.averagePoints != null ? Number(p.averagePoints) : null,
      valor: Number(p.marketValue) || null,
    }));
}

async function fetchEspnLeague(leagueKey) {
  const code = ESPN_CODES[leagueKey];
  const j = await getJson(`${ESPN_BASE}/${code}/teams`);
  const teams = (((j.sports || [])[0] || {}).leagues || [{}])[0].teams || [];
  const out = [];
  for (let i = 0; i < teams.length; i += 5) {
    const lote = await Promise.allSettled(teams.slice(i, i + 5).map(async ({ team }) => {
      const r = await getJson(`${ESPN_BASE}/${code}/teams/${team.id}/roster`);
      return { team: team.displayName || team.name, players: (r.athletes || []).map(espnPlayer) };
    }));
    lote.forEach(x => { if (x.status === 'fulfilled') out.push(x.value); });
  }
  return out;
}

/**
 * Construye plantillas.json.
 * teamGamesOf(league, teamName) → partidos jugados por ese equipo (de resultados.json).
 * nameScore(a,b) → parecido de nombres de equipo (de boleto-lib).
 */
async function buildPlantillas({ previous, teamGamesOf, nameScore, log = console.log }) {
  const prevIdx = {};
  ((previous && previous.equipos) || []).forEach(t => t.players.forEach(p => { prevIdx[`${t.league}|${norm(t.team)}|${norm(p.name)}`] = p; }));

  let fantasy = [];
  const avisos = [];
  try {
    fantasy = await fetchFantasy();
    log(`   LaLiga Fantasy: ${fantasy.length} jugadores`);
  } catch (e) {
    avisos.push(`LaLiga Fantasy no disponible (${e.message}): Primera sin estado oficial de lesiones/sanciones.`);
    log('   ⚠ ' + avisos[avisos.length - 1]);
  }

  const equipos = [];
  for (const league of Object.keys(ESPN_CODES)) {
    let teams = [];
    try { teams = await fetchEspnLeague(league); log(`   ESPN ${league}: ${teams.length} plantillas`); }
    catch (e) { avisos.push(`ESPN ${league}: ${e.message}`); continue; }

    teams.forEach(t => {
      const games = teamGamesOf(league, t.team);
      let players = t.players;

      if (league === 'primera' && fantasy.length) {
        // Jugadores fantasy de este equipo
        let fx = fantasy.filter(f => f.teamNames.some(n => nameScore(n, t.team) >= 0.6));
        if (!fx.length) {
          // Nombre de club distinto en cada fuente: elegir el equipo fantasy
          // con más jugadores en común con la plantilla de ESPN.
          const byTeam = {};
          fantasy.forEach(f => (byTeam[f.teamId] = byTeam[f.teamId] || []).push(f));
          let best = null, bestN = 0;
          Object.values(byTeam).forEach(arr => {
            const n = arr.filter(f => players.some(p => samePlayer(f.name, p.name))).length;
            if (n > bestN) { bestN = n; best = arr; }
          });
          if (best && bestN >= 5) fx = best;
          else avisos.push(`Sin datos de LaLiga Fantasy para ${t.team}.`);
        }
        players.forEach(p => {
          const f = fx.find(x => samePlayer(x.name, p.name));
          if (f) Object.assign(p, { fantasyStatus: f.fantasyStatus, fantasyPts: f.fantasyPts, fantasyAvg: f.fantasyAvg, valor: f.valor, alias: f.name });
        });
        // Jugadores que ESPN no tiene (altas recientes)
        fx.filter(f => !players.some(p => samePlayer(f.name, p.name)))
          .filter(f => f.fantasyStatus !== 'out_of_league')
          .forEach(f => players.push({ name: f.name, pos: f.pos, apps: 0, starts: 0, goals: 0, assists: 0, yc: 0, rc: 0, ...f }));
      }

      players.forEach(p => {
        let st = { status: 'ok', motivo: null };
        if (p.fantasyStatus) st = statusFromFantasy(p.fantasyStatus);
        else if (p.espnInjury) st = { status: 'baja', motivo: `Lesión (${p.espnInjury})` };
        const prev = prevIdx[`${league}|${norm(t.team)}|${norm(p.name)}`] || null;
        const sancion = estimateSanction(p, prev, games);
        if (sancion) p.sancion = sancion;
        if (sancion && st.status === 'ok') st = { status: 'baja', motivo: sancion.motivo };
        p.status = st.status; p.motivo = st.motivo;
        delete p.espnInjury; delete p.team; delete p.teamNames; delete p.teamId;
      });
      equipos.push({ league, team: t.team, partidos: games, players: finishTeam(players, games, league) });
    });
  }
  return { actualizado: new Date().toISOString(), avisos, equipos };
}

module.exports = {
  buildPlantillas, espnPlayer, statusFromFantasy, samePlayer, estimateSanction, finishTeam, posFromEspn, norm,
};
