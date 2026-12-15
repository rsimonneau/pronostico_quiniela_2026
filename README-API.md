# Automatización de datos de la Quiniela

La GitHub Action **Actualizar datos de Quiniela** (`.github/workflows/actualizar-datos.yml`) corre sola dos veces al día y publica en `data/`:

| Fichero | Qué contiene | Fuente |
| --- | --- | --- |
| `resultados.json` | Resultados de Primera, Segunda y Liga F | Primera: football-data.org (Secret `FOOTBALL_DATA_TOKEN`). Segunda y Liga F: JSON público de ESPN, sin clave |
| `proximos.json` | Próximos partidos de las tres ligas | Las mismas |
| `boleto.json` | Los 15 partidos del boleto oficial abierto, con porcentajes de casas de apuestas y de LAE (público), ya enlazados con su partido real | Página pública de pronósticos (`BOLETO_URL` en `scripts/fetch-data.js`) |
| `boletos-historico.json` | Copia de cada boleto leído, para el backtest | — |

La primera vez que corre con ESPN descarga toda la temporada de Segunda y Liga F para que su Elo arranque con datos reales.

## En la web

- **Al abrir la app** se aplican solos los resultados nuevos al Elo y se carga el boleto oficial (si no hay jornada abierta). Si llega un boleto nuevo con otra jornada abierta, aparece un aviso para cargarlo con un toque.
- **Columna**: reparto óptimo de dobles y triples, modo presupuesto, probabilidades de 10 a 14 aciertos, Pleno al 15, signos de valor y exportación a texto o PDF.
- **Historial**: backtest real (jornadas cerradas) y aproximado (temporada actual recalculada sin mirar el futuro).

## Por qué el boleto no sale de SELAE

Loterías no publica en JSON los partidos de la jornada abierta (solo los de jornadas jugadas) y bloquea las IPs de servidores como las de GitHub. Por eso el boleto se lee de una página pública de pronósticos. Si esa página cambia de formato, la Action **no machaca** un boleto bueno con uno roto y deja un aviso en el log y en la app. Para cambiar de fuente: modifica `BOLETO_URL` o crea el Secret `BOLETO_URL` y pasa la variable en el workflow.

## Probar sin red

```
node scripts/test-boleto-lib.js
```
