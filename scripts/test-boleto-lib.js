// Prueba sin red del parser del boleto y del emparejado con partidos reales.
// Uso: node scripts/test-boleto-lib.js
const assert = require('assert');
const L = require('./boleto-lib');

const filas = [
  [1,'SEVILLA','RACING SANTANDER',62,21,17],[2,'VALENCIA','ESPANYOL',44,28,28],[3,'OSASUNA','VILLARREAL',32,27,41],
  [4,'BARCELONA','REAL SOCIEDAD',84,10,6],[5,'RAYO VALLECANO','MÁLAGA',59,23,18],[6,'CELTA','AT. MADRID',24,27,49],
  [7,'ALAVÉS','ELCHE',53,26,21],[8,'DEPORTIVO','REAL MADRID',11,16,73],[9,'BURGOS','GIRONA',33,29,38],
  [10,'CASTELLÓN','GRANADA',66,21,13],[11,'CEUTA','EIBAR',29,27,44],[12,'SABADELL','LAS PALMAS',48,28,24],
  [13,'SPORTING','LEGANÉS',47,29,24],[14,'TENERIFE','R. OVIEDO',44,30,26],
];
const html = `<h1>Pronóstico de La Quiniela: jornada 31, sorteo del domingo 20/12/2026</h1>
<table><thead><tr><th>Partido</th><th>Local</th><th>Visitante</th><th>Casas 1 (%)</th><th>Casas X (%)</th><th>Casas 2 (%)</th><th>LAE 1 / X / 2 (%)</th></tr></thead><tbody>
${filas.map((f,i)=>`<tr><td>${f[0]}</td><td>${f[1].replace('É','&Eacute;')}</td><td>${f[2]}</td><td>${f[3]}</td><td>${f[4]}</td><td>${f[5]}</td><td>${i===0?'50 / 30 / 20':'pendiente'}</td></tr>`).join('\n')}
</tbody></table>
<table><tr><th>Equipo</th><th>Condición</th><th>Casas 0</th><th>Casas 1</th><th>Casas 2</th><th>Casas M</th><th>LAE</th></tr>
<tr><td>ATHLETIC CLUB</td><td>Local</td><td>23</td><td>33</td><td>25</td><td>19</td><td>pendiente</td></tr>
<tr><td>BETIS</td><td>Visitante</td><td>33</td><td>37</td><td>20</td><td>10</td><td>pendiente</td></tr></table>`;

const b = L.parseBoletoHtml(html);
assert.strictEqual(b.jornada, 31);
assert.strictEqual(b.fechaSorteo, '2026-12-20');
assert.strictEqual(b.partidos.length, 15);
assert.strictEqual(b.partidos[6].local, 'ALAVÉS');
assert.ok(Math.abs(b.partidos[0].casas['1'] - 0.62) < 1e-9);
assert.ok(Math.abs(b.partidos[0].lae['X'] - 0.30) < 1e-9);
assert.strictEqual(b.partidos[1].lae, null);
assert.strictEqual(b.partidos[14].pleno, true);
assert.ok(Math.abs(b.partidos[14].casasGoles.visitante['1'] - 0.37) < 1e-9);

// Partidos reales tal como los nombran las APIs
const proximos = require('../data/resultados.json').filter(r => r.league === 'primera'); // temporada completa: no caduca como proximos.json
const extra = [
  ['Deportivo La Coruña','Real Madrid','segunda'], // trampa: no existe en Primera
  ['Burgos CF','Girona FC','segunda'],['CD Castellón','Granada CF','segunda'],['AD Ceuta FC','SD Eibar','segunda'],
  ['CE Sabadell','UD Las Palmas','segunda'],['Sporting Gijón','CD Leganés','segunda'],['CD Tenerife','Real Oviedo','segunda'],
  ['Real Madrid','Deportivo Alavés','liga_f'],['Athletic Club','Real Betis','primera'],
].map((x,i)=>({id:'t'+i, home:x[0], away:x[1], league:x[2], date:'2026-12-20T12:00:00Z'}));
const fixtures = proximos.concat(extra);
const out = b.partidos.map(p => [p.n, p.local, p.visitante, (L.matchFixture(p, fixtures, b.fechaSorteo)||{}).home, (L.matchFixture(p, fixtures, b.fechaSorteo)||{}).league]);
out.forEach(r => console.log(r.join(' | ')));
assert.ok(out.every(r => r[3]), 'todos los partidos deben encontrarse');
assert.strictEqual(L.matchFixture({local:'ALAVÉS', visitante:'ELCHE'}, fixtures, b.fechaSorteo).home, 'Deportivo Alavés');
assert.strictEqual(L.matchFixture({local:'DEPORTIVO', visitante:'REAL MADRID'}, fixtures, b.fechaSorteo).league, 'segunda');
assert.strictEqual(L.matchFixture({local:'REAL MADRID (F)', visitante:'ALAVÉS (F)'}, fixtures, b.fechaSorteo).league, 'liga_f');

// ESPN
const ev = {id:'99', date:'2026-12-13T15:00Z', competitions:[{status:{type:{completed:true,state:'post'}},
  competitors:[{homeAway:'home',score:'2',team:{displayName:'Almería'}},{homeAway:'away',score:'2',team:{displayName:'Albacete'}}]}]};
const n = L.normalizeEspnEvent(ev,'segunda');
assert.deepStrictEqual([n.id,n.resultado,n.golesLocal,n.round],['espn_99','D',2,'Semana 2026-12-07']);
console.log('\nOK: parser del boleto, emparejado y ESPN');

// Ligas extranjeras (Inglaterra y Escocia) y partidos aplazados
{
  const fx = [['Dundee United','Celtic'],['Falkirk','Dundee United'],['Dundee','St Mirren'],['Newcastle United','Manchester City'],
    ['Manchester United','Nottingham Forest'],['St Johnstone','Aberdeen'],['Tottenham Hotspur','AFC Bournemouth'],['Fulham','Brighton & Hove Albion']]
    .map((x,i)=>({id:'o'+i, home:x[0], away:x[1], league:'otra', date:'2026-12-30T15:00Z'}));
  [['FALKIRK','DUNDEE UNITED','o1'],['DUNDEE','ST. MIRREN','o2'],['NEWCASTLE','MANCHESTER CITY','o3'],['MANCHESTER UNITED','NOTTINGHAM FOREST','o4'],
   ['ST. JOHNSTONE','ABERDEEN','o5'],['TOTTENHAM','BOURNEMOUTH','o6'],['FULHAM','BRIGHTON','o7']]
    .forEach(([local,visitante,id])=>assert.strictEqual((L.matchFixture({local,visitante},fx,'2026-12-31')||{}).id, id, local));
  const ev = (completed)=>({id:1,date:'2026-12-30T15:00Z',competitions:[{status:{type:{state:'post',completed}},competitors:[{homeAway:'home',score:'0',team:{displayName:'A'}},{homeAway:'away',score:'0',team:{displayName:'B'}}]}]});
  assert.strictEqual(L.normalizeEspnEvent(ev(true),'otra').resultado,'D');
  assert.strictEqual(L.normalizeEspnEvent(ev(false),'otra').resultado,null);
  console.log('OK ligas extranjeras y aplazados');
}

// Escrutinio
{
  const fila = (a,b,c)=>`<tr><td>${a}</td><td>${b}</td><td>${c}</td></tr>`;
  const html = `<h1>Quiniela jornada 29</h1><p>Recaudación<b>3.595.319,25 €</b></p><table>${fila('14 aciertos','53','10.853,79 €')}${fila('13 aciertos','1.294','208,38 €')}${fila('12 aciertos','14.926','18,07 €')}${fila('11 aciertos','86.815','3,11 €')}${fila('10 aciertos','303.875','0,00 €')}</table>`;
  const p = L.parsePremiosHtml(html, 29);
  assert.strictEqual(p.recaudacion, 3595319.25);
  assert.deepStrictEqual(p.categorias['13'], { acertantes: 1294, premio: 208.38 });
  assert.strictEqual(L.parsePremiosHtml(html, 30), null);
  assert.strictEqual(L.parsePremiosHtml(html.replace('14 aciertos','x'), 29), null);
  console.log('OK escrutinio');
}
