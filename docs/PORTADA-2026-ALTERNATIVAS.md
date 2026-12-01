# Portada del Dashboard 2026 y By Channel — auditoría y 10 alternativas (1-dic-2026)

Pedido de Mario (1-dic): un refresh estético de la portada y, sobre todo, decidir
**qué información debería mostrar**, usando sólo las pantallas que hoy son confiables:
AIM 2026, E-commerce, B2C Sales Explorer, Advertising, DDP Markets y Costs. Lo mismo
para By Channel, que se usa mucho en la empresa.

Mockups: https://claude.ai/artifact/Jyi6GgyoFP7fKqbJN3apJ2 (lienzo con 12 tableros).
Nada de esto está implementado: es una propuesta para elegir.

## 1. Qué está mal hoy en la portada

Todas las tarjetas leen `dashboard-data` con el rango del selector (por defecto 30 días).
Ninguna tiene tooltip con su definición.

| Tarjeta | Veredicto | Por qué |
|---|---|---|
| Total Sales (AUD) | Engañosa | Suma Shopify **con** impuestos y envío + B2B **sin** GST. El B2B incluye pedidos **no despachados** (Parked/Placed/Backordered): en noviembre A$261.132 de A$367.627 (71%). "Last updated" es la hora de carga, no la de los datos. Imprime 3 decimales. |
| FY YTD by Channel | Engañosa | El título dice FY YTD pero muestra el rango elegido. |
| **Shopify vs Meta Attribution** | **Incorrecta** | La inversión en Meta está bien. Todo lo de conversiones está mal: el valor de conversión de la cuenta de USA (en USD) se suma como si fuera AUD (`dashboard-data` L290). Jul–nov: muestra 2.452.256, lo correcto es A$2.906.086 (15,6% bajo). "Purchase ROAS" muestra 1,93 cuando es 2,28. Además no es atribución: compara lo que Meta reclama (ventana 7d click / 1d view) con ventas netas sin envío. |
| Weekly ROAS | Verde: incorrecta. Azul: engañosa | La línea verde arrastra el mismo error de moneda. "Blended" usa sólo Meta (Advertising usa Meta + Google). La meta 2,1 es un input que no se guarda. |
| Cost distribution | Engañosa | Sólo aparece si en By Channel "Costs source" = Costs. Muestra Xero crudo: desde sep-2026 Advertising trae la factura de Meta del mes anterior. |
| Sales by Product Group | Engañosa | Muestra marcas, no grupos de producto. Incluye Shop sale, no cuadra con Total Sales. |
| Top 10 SKUs | Correcta (menores) | Sigue sin avisar los filtros del modal Top SKUs. |
| 10 Pesado – Critical stock | Correcta | Duplica AIM. Incluye SKUs discontinuados (PSD-HD-54, PSD-HD-EX54) como críticos. |

Tres "ROAS" distintos para el mismo período: portada (venta neta sin envío ÷ Meta),
E-commerce (base empresa ÷ Meta) y Advertising (base empresa ÷ Meta + Google).

## 2. Qué está mal hoy en By Channel

| Problema | Impacto |
|---|---|
| "B2C Estimated Revenue" y todos los % de B2C usan venta **con impuestos** | Cuenta el GST/IVA como ingreso (~3,4% de la base). B2B está sin GST: las dos tarjetas no son comparables. |
| B2B cuenta pedidos no despachados y les carga COGS | Noviembre: A$261k de pedidos abiertos tratados como venta. |
| Web (sitios Dolo y Artisan Barista) y Shop sale no aparecen | Pero el 100% de los costos Xero se reparte entre B2C y B2B. |
| "Estimated Revenue" en realidad es ganancia | Nombre confuso. |
| Meses de Xero abiertos o vacíos cuentan como costo $0 / se extrapolan sin aviso | Noviembre en Xero no está cerrado (sincronizado 30-nov: Income A$865k, menos que sólo Shopify). |
| Post-Marketing Contribution usa otra base que el resto de la tarjeta | Cobra 100% de Meta mientras la fila Advertising cobra 90% del perfil. |
| Textos de ayuda con constantes viejas (A$2.654/día, A$900/día) | El que lee el tooltip ve otra cifra que la que se usa. |
| Korea aparece en el código pero nunca sale de las reglas de canal | Canal fantasma. |

## 3. Otro error encontrado de paso (no corregido)

**E-commerce, "vs prior":** el período actual usa la base de la empresa (netas + envío −
impuestos) pero el período anterior sigue con la base vieja (`net_aud`, sin envío y con
impuestos). Los deltas de Revenue, MER y AOV comparan bases distintas (~+4% de inflación).
Confirmado leyendo la función en vivo (`ecommerce_dashboard`, líneas 13 vs 35).

## 4. Números usados en los mockups (noviembre 2026, AUD)

Todos leídos de las funciones que alimentan las pantallas confiables (1-dic-2026), no recalculados.

| Cifra | Valor | Fuente |
|---|---|---|
| Venta B2C neta (envío dentro, impuestos fuera) | A$1.099.210 · oct A$782.509 (+40,5%) | `advertising_dashboard.blended.revenueAud` = `ecommerce_dashboard.kpis.revenue` |
| Órdenes B2C · AOV | 9.705 (oct 6.945) · A$113,26 | E-commerce `kpis` |
| Inversión publicitaria | A$379.177 (Meta 349.154 + Google 30.024) · oct A$305.159 | Advertising |
| MER (Meta + Google) | 2,90 (oct 2,56) · equilibrio 1,46 · objetivo 2,83 | Advertising + planilla de Juan (nov) |
| CAC cliente nuevo | A$43,07 / US$30,26 (oct A$46,72) · 90,7% órdenes de clientes nuevos | Advertising |
| ROAS reclamado por Meta | 2,38 (A$829.598 reclamados) | E-commerce `purchaseRoas` (convertido) |
| Mercados (venta B2C) | USA 535.423 · AU 356.850 · UK 85.957 · CA 56.195 · NZ 16.800 · resto 47.985 | E-commerce `geo` |
| MER por mercado nuevo | UK 2,08 · CA 1,83 | DDP `adMarkets` |
| DDP neto absorbido | UK +A$0,66/orden (102,9% recuperado) · CA −A$3,77/orden (82,1%) · total −A$938 | DDP `countries` |
| B2B despachado / abierto | A$106.495 despachado · A$261.132 abierto (Placed 161.654 + Parked 53.967 + Backordered 45.512) | `dashboard-data` por estado |
| Web despachado | A$8.776 | `dashboard-data` |
| COGS landed (fórmula By Channel: costo China × 1,1224 × unidades) | B2C A$198.270 · B2B A$62.053 · Web A$3.198 | `dashboard-data` `costs` |
| Stock (precio de compra China) | A$1.911.698 al 30-nov (31-oct A$1.950.992) · Main 605.764 · China 350.217 · Container 218.095 · DHL 38.425 · On Production 606.933 · 3PL Transit 92.264 · 3PL USA 0 | `aim2026_stock_valuation_history` `_recalc` |
| SKUs en riesgo | 40 de clase A (33 críticos + 7 low) · 216 en sobrestock | `aim2026_kpi_cache` |
| Mix por familia | Shower Screens 64,5% · Bundles 12,4% · Portafilters 8,8% · Accessories 5,2% · Distribution 4,4% · Baskets 3,6% | E-commerce `family` |
| Xero | Octubre cerrado: Income 1.064.205 · COGS 330.723 · Opex 837.083. Noviembre **abierto** | `xero_pl_monthly` |

Cuidado de interpretación: dos de los SKUs A "críticos" están discontinuados (PSD-HD-54,
PSD-HD-EX54 → reemplazados por PSD-HD-BR54) y el BR54 está crítico en Main (4,3 días) pero
con 31.000 u en camino. Una alerta útil distingue "sin stock y sin reposición" de "sin stock
pero llega".

## 5. Las 10 alternativas

Principios comunes a todas (salen de las reglas de UI de Mario):
- Cada número sale de una pantalla confiable y lo dice al pasar el mouse (tabla, ventana, moneda).
- Una sola ventana y una sola moneda por pantalla, declaradas arriba.
- Base de venta única: netas + envío − impuestos (B2C) y ex-GST despachado (B2B/Web).
- Instrumento de trabajo, no portada: sin masthead, el primer dato arriba.
- Cada bloque es un link a la pantalla que lo calcula.

| # | Nombre | Idea | Por qué esa información |
|---|---|---|---|
| 1 | Pulso del mes | 4 números grandes y honestos + venta diaria + canales | Reemplaza "Total Sales" mezclado por una venta con una sola base, y suma eficiencia (MER), costo de crecer (CAC) y plata en stock. Lo mínimo para saber cómo va el mes en 5 segundos. |
| 2 | Primero lo que requiere acción | Lista de alertas ordenada por impacto, KPIs abajo | La portada como lista de tareas: quiebres sin reposición, mercados que pierden plata (Canadá −A$3,77/orden), Xero sin cerrar, días con gasto incompleto. Lo que está bien no ocupa lugar. |
| 3 | Canales con la misma vara | B2C / B2B / Web lado a lado, misma base, con lo abierto aparte | Resuelve el error más grande de hoy (sumar bases distintas y contar pedidos no despachados). Deja ver el peso real de B2B (A$106k despachado vs A$368k que muestra hoy). |
| 4 | Mapa de mercados | Venta, MER y costo DDP por país | USA ya es el 49% de la venta B2C y UK/CA tienen campañas propias. La pregunta de crecimiento hoy es "en qué país sí y en cuál no". |
| 5 | Motor de crecimiento | MER diario con banda equilibrio–objetivo, gasto por canal, CAC, reclamado vs tienda | Reemplaza "Shopify vs Meta Attribution" (incorrecta) con los números verificados de Advertising y muestra la doble atribución (1,97×) en vez de esconderla. |
| 6 | Stock en camino | Flujo de valor: producción → China → contenedor/DHL → Main, y 3PL aparte | El stock es la partida más grande (A$1,91M). Saber dónde está la plata y qué SKUs A se quedan sin stock sin reposición. |
| 7 | Cierre mensual | Último mes cerrado (octubre) estilo informe: Xero + operación | Para la reunión mensual: sólo meses cerrados, sin extrapolar. Evita mostrar un P&L de noviembre que todavía está abierto. |
| 8 | Centro de comando | Oscuro, denso, 12 mosaicos con mini-gráficos, uno por pantalla | Para quien entra todos los días: un índice vivo de todas las pantallas confiables. |
| 9 | Resumen escrito | 4–5 frases generadas por reglas a partir de los datos + gráficos de apoyo | Para leer sin interpretar tablas. Las frases se arman con umbrales fijos, nunca con texto inventado. |
| 10 | Metas y ritmo | Real vs objetivo con barras de avance | Un número sin meta no dice si es bueno. Hoy sólo existen metas de MER y CAC (planilla de Juan); las de venta quedan como [META] a definir. |

## 6. By Channel: el MRD ya resuelve el cálculo

Hallazgo durante el trabajo: la función `mrd_dashboard` (la que alimenta el Minimal Real
Dashboard, en esta misma base) ya calcula un resultado mensual **por canal** con la base
correcta y reglas de reparto escritas: B2C (Shopify + otras webs + showroom), B2B y Korea
sólo despachado, Breville, publicidad real (no la factura atrasada), costo landed, flete,
fees, sueldos por horas, gastos compartidos por mapa de asignación, y pedidos abiertos aparte.

| Mes (MRD) | Ingresos | Contribución | Ganancia | Xero "Net Profit" |
|---|---|---|---|---|
| Jun | 817.409 | 212.640 | 118.888 | −772.487 |
| Jul | 656.457 | 84.065 | 31.899 | −348.119 |
| Ago | 1.016.033 | 316.146 | 212.774 | −552.999 |
| Sep | 1.000.165 | 280.548 | 197.556 | −180.925 |
| Oct | 987.047 | 211.140 | **94.473** | −103.601 |
| Nov (provisorio) | 1.217.925 | 346.122 | 291.496 | −432.084 |

Xero da pérdida porque registra el stock **comprado** como gasto (oct: A$199.610) en vez del stock **vendido**.

Reglas de reparto del MRD hoy: publicidad 100% B2C (definición); sueldos 55/36/9
B2C/B2B/Breville (aprobada por Mario el 19-oct); fees 95/5 y viajes 100% B2B
(**supuestos sin aprobar**).

Propuesta: **By Channel deja de calcular por su cuenta y lee `mrd_dashboard`.** Reutiliza
algo que ya funciona en vez de arreglar tres errores de base en el código viejo.

| # | Nombre | Qué cambia |
|---|---|---|
| BC-A | Cascada por canal | B2C / B2B / Korea / Breville / Total en columnas: ingresos → costo landed → flete → publicidad → fees → sueldos → contribución → compartidos → ganancia. Mes cerrado/abierto en el selector; filas de Xero marcadas cuando el mes está abierto; pedidos abiertos fuera del resultado. |
| BC-B | Margen por canal | Supuestos de reparto escritos arriba con su estado (aprobado / a aprobar) en vez de toggles; por canal: ingresos, margen, contribución por orden y 6 meses de margen. |

## 7. Recomendación (opinión)

Portada = **2 + 3** (alertas arriba, canales con la misma vara abajo), con el estilo
visual de la 1. La **7** como vista aparte para la reunión mensual. By Channel = **BC-A
leyendo el MRD**.

Antes de cualquier rediseño conviene corregir lo que hoy da números mal y se va a
reusar: moneda del valor de conversión de Meta y el "vs prior" de E-commerce. La base con
impuestos de B2C y el B2B no despachado de By Channel desaparecen si By Channel lee el MRD.

Las alertas de stock (alternativas 2 y 6) necesitan excluir SKUs discontinuados
(PSD-HD-54, PSD-HD-EX54, PSD-HD-MV58), bundles armados a pedido y "Courier Fee": hoy
aparecen como críticos de clase A.

## 7b. Elección de Mario (1-dic): alternativa 11 "Pulso integrado"

Base: la 1. Arriba la línea de canales de la 3 (B2C / B2B / Web / Total despachado, con lo
B2B pedido y no despachado debajo). Después las tarjetas de MER, inversión, CAC y stock, la
venta diaria y el mix por familia. Más abajo, siempre visibles, las secciones Mercados (4),
Motor de crecimiento (5) y Stock en camino (6). Una barra arriba salta a cada sección y cada
tarjeta lleva a la suya. No hay nada escondido detrás de un toggle.

## 8. Decisiones pendientes de Mario

1. Qué alternativa (o combinación) se implementa.
2. Si B2B se muestra como "despachado" (recomendado) o "pedido".
3. Si la portada usa el mes en curso o el último mes cerrado por defecto.
4. Metas de venta por canal/mercado para la alternativa 10 (hoy no existen).
5. Si By Channel pasa a leer el MRD, y aprobar o cambiar los dos supuestos pendientes (fees 95/5, viajes 100% B2B).
6. MER por país: DDP Markets lo calcula sobre subtotal de mercadería (UK 2,08 · CA 1,83); en la base de la empresa da UK 2,54 · CA 2,12. Elegir una.
