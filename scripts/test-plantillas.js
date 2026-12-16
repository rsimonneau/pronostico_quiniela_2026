// Prueba sin red de las utilidades de plantillas. Uso: node scripts/test-plantillas.js
const assert = require('assert');
const P = require('./plantillas');

const a = { displayName: 'Kylian Mbappé', position: { abbreviation: 'F' }, injuries: [],
  statistics: { splits: { categories: [
    { name: 'general', stats: [{ name: 'appearances', value: 14 }, { name: 'subIns', value: 1 }, { name: 'yellowCards', value: 4 }, { name: 'redCards', value: 0 }] },
    { name: 'offensive', stats: [{ name: 'totalGoals', value: 12 }, { name: 'goalAssists', value: 3 }] }] } } };
const p = P.espnPlayer(a);
assert.deepStrictEqual([p.pos, p.apps, p.starts, p.goals, p.assists, p.yc], ['DEL', 14, 13, 12, 3, 4]);

assert.strictEqual(P.statusFromFantasy('injured').status, 'baja');
assert.strictEqual(P.statusFromFantasy('sanctioned').motivo, 'Sancionado');
assert.strictEqual(P.statusFromFantasy('doubtful').status, 'duda');
assert.strictEqual(P.statusFromFantasy('ok').status, 'ok');
assert.strictEqual(P.statusFromFantasy('out_of_league').status, 'ok');

assert.ok(P.samePlayer('Mbappé', 'Kylian Mbappé'));
assert.ok(P.samePlayer('Lamine Yamal', 'Lamine Yamal Nasraoui'.split(' ').slice(0, 2).join(' ')));
assert.ok(!P.samePlayer('Iñaki Williams', 'Nico Williams'));
assert.ok(P.samePlayer('N. Williams', 'Nico Williams'));

// Sanción estimada: 4 → 5 amarillas
const s = P.estimateSanction({ yc: 5, rc: 0 }, { yc: 4, rc: 0 }, 15);
assert.ok(s && /ciclo/.test(s.motivo) && s.hastaPartidosEquipo === 16);
// se mantiene hasta que el equipo juega otro partido
assert.ok(P.estimateSanction({ yc: 5, rc: 0 }, { yc: 5, rc: 0, sancion: s }, 15));
assert.strictEqual(P.estimateSanction({ yc: 5, rc: 0 }, { yc: 5, rc: 0, sancion: s }, 16), null);
// roja
assert.ok(/Roja/.test(P.estimateSanction({ yc: 1, rc: 1 }, { yc: 1, rc: 0 }, 10).motivo));
// sin descarga anterior no se inventa nada
assert.strictEqual(P.estimateSanction({ yc: 5, rc: 0 }, null, 10), null);

const team = P.finishTeam([
  { name: 'A', pos: 'DEL', starts: 15, apps: 15, goals: 10, assists: 2 },
  { name: 'B', pos: 'DEL', starts: 3, apps: 10, goals: 1, assists: 0 },
  { name: 'C', pos: 'POR', starts: 15, apps: 15 },
], 15, 'segunda');
const A = team.find(x => x.name === 'A'), B = team.find(x => x.name === 'B');
assert.strictEqual(A.titular, 1); assert.strictEqual(A.importancia, 1);
assert.ok(B.importancia < 0.2);
console.log('OK: plantillas');
