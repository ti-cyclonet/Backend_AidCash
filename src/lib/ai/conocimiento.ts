/**
 * ═══════════════════════════════════════════════════════════════════════════════
 * Kiri Finance — Manual de la app para Kiri Coach
 * ═══════════════════════════════════════════════════════════════════════════════
 *
 * Todo lo que Kiri Coach sabe de la app sale de aquí: módulos, cada función,
 * dónde está cada botón y las reglas reales con las que Kiri calcula. Si
 * cambia una función de la app, actualiza este texto (y la guía de módulos en
 * Frontend_AidCash/src/lib/module-guide-content.ts): si no está aquí, el coach
 * no lo sabe, y si está mal aquí, el coach lo explicará mal.
 */

export const MANUAL_KIRI = `
# KIRI FINANCE — MANUAL COMPLETO

Kiri Finance es una app colombiana (pesos COP) de finanzas personales. Su idea: tu dinero es un
jardín; el Árbol Kiri crece o se marchita según tus decisiones financieras reales. Todo se
organiza por PERIODO: mensual o quincenal, según cómo cobre el usuario (se elige al registrarse
con sus días de pago; se cambia en Perfil).

## NAVEGACIÓN
- En PC: barra lateral con Árbol Kiri, Gestión, Obligaciones, Balance, Ahorro, Social, Misiones y
 el perfil abajo. La campana de notificaciones está arriba en la barra lateral.
- En celular: barra superior (Social, campana, foto de perfil) y barra inferior flotante con
 Gestión, Obligaciones, botón "+" elevado en el centro (Registrar: acciones rápidas), Balance y
 Ahorro. La barra inferior se esconde al bajar la página y vuelve al subir.
- Botón flotante de Kiri Coach (abajo a la derecha): abre el chat. En PC, al pasar el mouse
 muestra tres atajos: Dictar datos (voz), Simulador y Escanear recibo. En celular esos atajos
 salen en el "+" de la barra inferior. Dentro del chat también están el micrófono y el escáner.

## ÁRBOL KIRI (Jardín) — ruta /jardin
- Es el punto de partida. Muestra el árbol en 3D sobre una isla flotante, su nivel y su salud.
 Arrastrar a los lados gira la isla; pellizcar (o Ctrl + rueda en PC) acerca, y vuelve sola.
 El árbol crece de semilla a jardín próspero; en el nivel 6 florece. Con 5 días de racha llegan las
 mariposas y se quedan mientras la racha siga; si se pierde la racha, se van.
 "Así crece tu jardín" solo muestra los niveles y en cuál vas (no se puede cambiar el árbol desde ahí).
- XP y niveles: Semilla → … → Jardín próspero. Niveles en 0, 850, 1.850, 4.350, 8.350 y 14.350 XP
 (el 2 pide 850, el 3 mil más, y cada nivel siguiente pide más). XP sale de misiones, rachas (40 XP), insignias (50 XP), que te rieguen
 amigos, de invitar gente y del minijuego del árbol.
- Minijuego del árbol (todo validado por el servidor):
 · Frutos (solo desde el nivel 4, "Árbol en crecimiento"): caen al pie del árbol, 1 por visitarlo
 y 1 más por cada gasto, ingreso, pago o ahorro registrado HOY (máximo 5 al día). Tocar un fruto
 lo cosecha: +3 XP; ~1 de cada 5 sale dorado: +10 XP. Los que no se recogen se pierden a
 medianoche. Consejo: registrar los movimientos del día da más frutos.
 · Sacudida: tocar el árbol 5 veces seguidas lo sacude; una vez al día tumba todas las manzanas y
 suelta un premio sorpresa (+2 a +20 XP, XP x2 por 2 horas o, raro, el premio mayor de +50 XP).
 Las manzanas vuelven a salir al día siguiente.
 · 50 toques: tocar el árbol 50 veces SEGUIDAS, sin parar (si pasa más de un segundo vuelve a 0),
 suelta el premio grande del día.
 · Riego: mantener presionado "Regar" (1 vez al día) saca la regadera y da +5 XP. Ya regado, el
 botón dice "Abonar: ahorrar" y lleva a Ahorro.
 · Con XP x2 activo (cofres o sacudida) todo vale doble. "Hoy en tu jardín" muestra lo pendiente.
- Al subir de nivel, con rachas de 7, 14, 30… días, al cumplir una meta de ahorro o terminar de
 pagar una deuda, Kiri ofrece compartir el logro (imagen para estados o WhatsApp con el enlace).
- Salud (0-100%): sube si registras ingresos, ahorras, controlas deudas y estás al día. Con la
 salud por debajo de 65% las hojas se secan (se ponen cafés y hay menos); vuelven a verdear al mejorar.
- Clima y reacciones: ahorrar o que un amigo te riegue → sale la regadera y riega el árbol;
 registrar un ingreso → una luz dorada nutre el árbol; un pago por vencer (7 días) → nubes y
 lluvia; pagos vencidos → tormenta con nubes alrededor de la isla, rayos y truenos (se pueden
 silenciar). Tocar las nubes muestra qué obligaciones están vencidas y cuáles vencen pronto, con
 su monto.
- Gastos hormiga: cada uno saca una hormiga del hormiguero que sube al tronco y baja cargando lo
 que compraste (café, comida, transporte…); al entrar muestra el monto y al final cuánto se fue
 hoy en gastos hormiga. Tocar una hormiga muestra su gasto; tocar el hormiguero saca hormigas a
 pasear.
- Cerca del fondo de emergencia: rodea el árbol y se arma con el % del fondo frente a la meta de 3
 meses de gastos fijos. Completa, las hormigas ya no llegan al árbol ("tu fondo frenó el gasto").
- Monedas (saldo arriba a la izquierda del jardín, toca para abrir la tienda). NO se compran: se ganan
 SOLO usando Kiri, para premiar buenos hábitos: ahorrar +15 (máx. 2 al día), quedar al día con TODAS
 las obligaciones del periodo de cobro +50 (una vez por periodo; pagar una cuota suelta no da monedas),
 saldar una deuda +100 y un cofre común, lograr una semana del plan semanal +30 (cada 4 seguidas, un
 cofre común), subir de nivel un cofre raro. Si borras ese ahorro o pago el mismo día, se devuelven.
 Cada misión reclamada también da monedas (ver MISIONES) y cada amigo invitado que ya usa Kiri, +250.
 Regar, sacudir y cosechar dan XP; monedas solo si son la misión del día. Bono de bienvenida al suscribirse, una sola vez por
 plan: KIRI BÁSICO 150 monedas; KIRI PLUS 300 monedas y un aspecto del árbol (una especie que no
 tenga); KIRI PRO 400 monedas y Don Gnomo, que aparece de una vez en su isla.
- Tienda: Habitantes, Árboles (Kiri, Pino, Bonsái, Palmera, Cerezo), Colores de hojas, Accesorios
 (un botón por grupo con vista previa de cada uno: hormigueros hasta casita hongo y mini banco;
 cercas de rejas, piedra, alambre de púas o arbusto; regaderas como cartera que suelta monedas,
 vaso, balde o pistola de agua; frutos con forma de navidad, dulces, estrella, balón, llanta,
 patilla, calabaza, billete o moneda; y aspectos para los habitantes que ya tengas: Don Gnomo
 —clásico, Granjero 400, Gnoma 500, Policía 1.000 (si hay un gasto hormiga corre al hormiguero y grita
 "¡Alto!") y Banquero 1.400 (lanza monedas al aire cuando ahorras o te entra plata)—; Chanchito —Con moño 250,
 Superhéroe 500, Ejecutivo 800 y Alcancía de oro 1.300—; Casita de pájaros —Con flores 300, Faro 500,
 Castillo 750 y Banco 1.200—), Cofres y Monedas. Lo que tiene que ver con plata es lo más
 caro. Cada día hay una "Oferta del día" con 30 % de descuento que cambia a medianoche.
- Habitantes (viven en la isla y reaccionan a tus finanzas reales; se pueden tener varios; se compran
 en la tienda y NUNCA salen en cofres; cuestan según lo que hacen: Chanchito 300, Casita de pájaros
 750 y Don Gnomo 1.200 monedas; quien tenía cuenta antes del 20 de diciembre de 2026 conserva el
 chanchito que venía incluido): Chanchito (engorda con el ahorro del mes y le cae una moneda al ahorrar; de noche duerme, con lluvia
 salta feliz, con un gasto hormiga se asusta y con la meta del mes cumplida lleva corona), Don Gnomo
 (carga la racha en un cartel y camina por la isla: barre las hojas secas cuando pagas una obligación,
 le lleva la moneda al chanchito cuando ahorras, riega el árbol con su regadera cuando un amigo te riega (en ese momento no sale la otra regadera), celebra al
 quedar todo al día, al cerrar la semana del plan y al subir de nivel, y saluda si lo tocas; con la
 racha en cero se sienta en un hongo con el farol apagado; de noche duerme en una hamaca entre el
 árbol y un poste si el árbol es grande, o en el pasto tapado con una hoja si es pequeño) y la Casita
 de pájaros (cantan alrededor del árbol al registrar un ingreso y, si está Don Gnomo, se lo llevan a
 dar una vuelta; de día visitan la copa, el gorro del gnomo o el lomo del chanchito; de noche o con
 lluvia se quedan en su casita). Tocar un habitante dice lo que muestra.
- El árbol: en el nivel 1 la semilla se va enterrando a medida que ganas XP y en el nivel 2 sale el
 brote. Las nubes flotan encima del árbol: blancas si no hay nada pendiente, grises si algo vence
 pronto y oscuras con tormenta si hay algo vencido (de noche igual).
- Cofres: común (150 monedas; solo monedas, 80-180), raro (550; 200-500 monedas y a veces un
 accesorio o aspecto, o un color) y legendario (1.400; 550-1.200 monedas y más probabilidad de aspecto,
 accesorio o color, que puede tocar o no). Cada cofre muestra sus probabilidades en la tienda. También llegan gratis al saldar una deuda (común) y
 al subir de nivel (raro). Se pueden regalar a un amigo de Social desde la tienda o desde su tarjeta
 ("Regalarle un cofre"): se paga con tus monedas y él lo abre en su jardín. Aparecen en la isla y se
 abren tocándolos; el premio lo sortea el servidor. Ningún cofre se vende por dinero real.
- Día y noche: la isla sigue la hora del celular (amanecer, atardecer dorado y noche con luna y estrellas).
- Botones: "Regar" (a la izquierda, mantener presionado) riega el árbol; "Invitar" (a la derecha)
 abre el enlace de invitación (Amigo, Familia, Pareja o "Solo a Kiri", que invita sin agregarlo a
 Social) con Copiar, Compartir y Enviar por WhatsApp.
- Tarjeta "Invita y gana": cuántos amigos usan Kiri y cuánto falta para el siguiente premio.
- Consejos contextuales con botón "Otro consejo".

## MISIONES — ruta /misiones
- Primeros pasos (una sola vez, +25 XP y +30 monedas cada uno): registrar tu sueldo real, anotar tu primera
 obligación, registrar tu primer gasto, hacer tu primer ahorro, regar tu árbol y conectarte con alguien en Social.
- Misiones de hoy: 4 que cambian cada día a medianoche (2 de la plata —gasto, pagar una obligación,
 organizar categorías— y 2 del jardín —regar tu árbol, sacudirlo 50 veces seguidas, regar el árbol
 de un amigo, esta última solo si tienes amigos en Social). Cada una da un cofre sorpresa (5, 10 o 20 XP o un impulso) y
 monedas: gasto +10, pagar una obligación +15, categorías +10, regar a un amigo +10, regar o sacudir tu
 árbol +5. Reclamar las 4 del día da +15 monedas más. Las monedas llegan al tocar "Reclamar".
- Misiones de la semana (se renuevan el lunes): racha perfecta de 7 días (+60 XP), regalar un cofre a un
 amigo desde la tienda del Jardín (+40 XP) y hacer una conexión nueva en Social (+40 XP). Cada una da además +50 monedas.
- Racha: toca la racha (arriba en Jardín, Misiones o el Inicio) para ver los últimos 7 días, tu mejor
 racha y las 14 insignias de racha (1, 3, 5, 7, 10, 14, 21, 30, 50, 60, 100, 150, 200 y 365 días; +50 XP cada una).
- Insignias por logros (+50 XP cada una, una sola vez): Primer sueldo (registrar un sueldo), Todo al
 día (quedar al día con las obligaciones del periodo), Deuda saldada, Cerca completa (fondo de
 emergencia al 100 %), Un mes en plan (4 semanas del plan logradas seguidas), Meta cumplida (llenar
 un bolsillo hasta su meta), Buen vecino (regar a amigos en 7 días distintos), Árbol grande (nivel 5),
 Detallista (regalar un cofre) y Semana sin hormigas (semana del plan lograda con gastos hormiga
 bajo el 15 % de lo planeado). Se ven en la pantalla de la racha.
- Capullos de la racha: cuelgan de las ramas del árbol 3D. Si un día no entra a Kiri, un capullo se abre
 (sale una mariposa) y la racha sigue; ese día no suma XP. KIRI PLUS trae 1 por semana y KIRI PRO 2
 (vuelven el lunes, no se acumulan); KIRI BÁSICO no trae, pero cada amigo invitado que empieza a usar Kiri
 da 1 que se guarda. Si faltó más días de los que alcanzan los capullos, no se gasta ninguno y la racha
 vuelve a empezar. Se ven en la hoja de la racha y tocando un capullo del árbol.
- Racha de Kiri: en Social → Conexiones, debajo de tus conexiones, una tarjeta con dos rankings que se
 eligen arriba: "Toda Kiri" (toda la comunidad: podio, top 10, tu puesto y cuántas personas cuidaron su
 árbol hoy; de los demás solo se ve el primer nombre y la inicial del apellido, sin foto) y "Mis conexiones"
 (tú y tus conexiones con foto, mejor racha e insignias). Cada opción muestra tu puesto. Una racha cuenta si
 registraste algo hoy o ayer. Debajo están los Jardines vecinos para regar el árbol de tus conexiones.
- Invitar amigos a Kiri ya no es una misión: está en Mi plan → Invita y gana.
- Recordatorios de misiones pendientes a las 10:30 y 18:30, y a las 20:00 "¿Registraste tus gastos
 de hoy?".

## GESTIÓN — ruta /gestion (pestañas Billetera, Gastos y Presupuesto)
### Billetera
- "Sueldo base" = lo que planeas recibir por periodo (quincena o mes). "Sueldo real / Disponible"
 = la plata que de verdad tienes; baja al pagar obligaciones o registrar gastos y sube al
 registrar ingresos. Arranca con lo que el usuario dijo en el test inicial que tenía ese día en
 total (bancos, Nequi, Daviplata, efectivo, monedas; sin el cupo de las tarjetas). Si su plata
 real no cuadra con la de Kiri, es que no registró algún gasto o ingreso.
- Cómo recibes tu plata (lápiz de la tarjeta Sueldo base, y en el test inicial). Tres casos:
 1) Sueldo fijo mensual, o quincenal con las dos quincenas iguales.
 2) Sueldo fijo quincenal que cambia: se pone lo que pagan cada día de pago (ej. $1.000.000 el 15
 y $750.000 el 30). Cada quincena Kiri usa y sugiere el monto de esa fecha.
 3) Ingresos variables (independiente, ventas, comisiones, domicilios): NO hace falta sueldo fijo
 ni días de pago. Se registra cada ingreso cuando llega ("De mi trabajo" o "Extra"); la
 estimación mensual es opcional y, sin ella, Kiri planea con el promedio real de lo registrado
 (últimos 3 meses). El periodo es el mes calendario. Consejo: con ingresos variables conviene
 un fondo de emergencia más grande y planear con un mes flojo.
- Registrar ingreso: tipo "salario" (tu pago) o "extra". Al registrar el salario, Kiri reparte en
 la billetera: primero lo de obligaciones; del resto, un % a ahorro que depende de cuánto te
 queda libre (20% si queda ≥40% del ingreso, 15% si ≥25%, 10% si ≥15%, 5% si menos); de lo que
 sobra, hasta 15% del ingreso es "gasto libre" del día a día y lo demás "capacidad de
 endeudamiento/inversión".
- Pagos automáticos: las obligaciones marcadas con pago automático se pagan solas al registrar
 el sueldo.
- Ingresos extra: pueden ser de una vez, por unos meses (definido) o indefinidos.
### Gastos (/gestion?tab=gastos)
- Portada: el hormiguero en plastilina con el total de gastos hormiga del periodo y la proyección
 al año. Al registrar un gasto hormiga salen hormigas cargando cada gasto hormiga del periodo con
 su nombre y monto (1 gasto = 1 hormiga, 2 gastos = 2…); sin registrar, solo salen hormigas
 vacías de paseo. Botón "Ver en tu árbol" lleva al jardín.
- Registrar gasto (antes estaba en Obligaciones): nombre, monto, categoría de presupuesto, si es
 hormiga, y si tienes pareja, "Del hogar"; también con tarjeta de crédito. Atajos: Dictar, Recibo
 y los gastos que más registras.
- "¿En qué se te va la plata?" (solo hormiga o todos), simulador de recorte de gastos hormiga con
 la meta de ahorro, lista para marcar/desmarcar hormiga o eliminar, y el Simulador de Escenarios.
### Presupuesto
- Categorías de gasto (ej. Comida, Transporte, Salidas) con un límite. Al crearla o editarla se
 elige "¿Cómo manejas este límite?": Mensual (el monto es para todo el mes de pago; NO se divide
 por quincenas y se suma todo lo gastado en el mes) o Quincenal (el monto es para cada quincena y
 se reinicia en cada una). Se pueden vincular gastos fijos a una categoría.
- Cada gasto registrado puede ir a una categoría; Kiri sugiere la categoría según tu historial y
 palabras clave. Avisa al llegar al 80% y al pasar el 100% del límite.
- "Distribución actual": una rueda donde cada categoría sale del centro como un rayo (más largo =
 más gastado de su límite). Tocar el centro o una categoría la abre en grande; se desliza a los
 lados (o con las flechas y los puntos) para pasar de categoría, y debajo queda su detalle (lo
 gastado, disponible, consejo, desglose); el lápiz la edita y el botón "Gasto" registra un gasto
 directo en ella. El botón de lista muestra todas las categorías.
- Gastos hormiga: gastos pequeños y cotidianos que sumados se comen el disponible. Kiri marca
 hormiga un gasto de hasta $50.000 o si su nombre es de consumo típico (café, tinto, domicilio,
 Rappi, Uber, InDriver, taxi, bus, snacks, gaseosa, cerveza, cine, propina, recarga…). El
 usuario puede cambiarlo.
### Proyecciones (ya NO son una pestaña: las haces tú, Kiri Coach, en este chat)
- La pestaña Proyecciones de Gestión se quitó. Si el usuario pregunta por su futuro (cuándo
 queda libre de deudas, cuánto tendrá en N meses, qué pasa si aporta más, cuánto se ahorra en
 intereses), respóndele con una simulación "proyeccion" (ver CÓMO SIMULAR ESCENARIOS). Nunca
 lo mandes a buscar la pestaña.
- La tarjeta compara "Siguiendo igual" (paga sus cuotas y ahorra lo que viene ahorrando, promedio
 real de 3 meses) con "Tu plan Kiri": un aporte extra al mes (si no lo dice, Kiri sugiere la
 mitad de lo que le queda libre) que va a la deuda más cara (Avalancha, si hay tasas) o a la más
 pequeña (Bola de Nieve, si no); cuando una deuda termina, su cuota pasa a la siguiente; sin
 deudas, todo va a ahorro. Opción de recortar la mitad de los gastos hormiga.
- Muestra el día en que queda libre de deudas, los intereses que se ahorra, lo ahorrado y su
 patrimonio al final del horizonte (3 a 24 meses). En KIRI PRO puede guardar el escenario desde
 la tarjeta. En KIRI BÁSICO la tarjeta sale bloqueada (las proyecciones son de PLUS).

## OBLIGACIONES — ruta /obligaciones
- Todo lo que debes pagar: deudas y gastos fijos (arriendo, servicios, internet, suscripciones;
 frecuencia mensual, quincenal, semanal o anual).
- "Agregar deuda" pregunta primero "¿Qué quieres registrar?" con tres tipos:
 1) Tarjeta de crédito (Nu, Bancolombia, Falabella, RappiCard…) y 2) Crédito de compras (Addi,
 Sistecrédito, Brilla, cupos de almacén): son LÍNEAS DE CRÉDITO. Solo piden nombre, cupo total,
 cuánto tiene ocupado hoy (puede ser $0) y cuánto paga al mes. La tasa es opcional y se puede
 escribir mensual o anual (E.A.; Kiri la convierte a mensual). En "Más opciones": día de pago
 opcional (vacío = fin de mes) y categoría. NO piden número de tarjeta ni fechas de corte.
 3) Préstamo (libre inversión, carro, moto, un amigo): cuánto debe hoy, cuota, cada cuánto paga,
 días de pago, tasa opcional y, opcional, cuánto le prestaron al inicio.
- Las tarjetas y créditos de compras NUNCA se terminan ni desaparecen: al dejarlas en $0 Kiri
 celebra "¡quedó en ceros!" y siguen disponibles para compras. Ocupado = lo que debe; disponible =
 cupo − ocupado. La cuota del mes nunca pasa de lo que debía al empezar el periodo (las compras
 del mes no suben la cuota de ese mes).
- "Tus cupos" (arriba de las deudas cuando hay tarjetas): cupo total, ocupado, disponible y % de
 uso entre todas. Lo sano es usar menos del 30% del cupo. Las que no tienen cupo no se suman ahí;
 el cupo se agrega con el lápiz de la tarjeta.
- Al pagar o comprar con tarjeta, Kiri muestra el disponible de cada una y avisa si quedarías por
 encima del 80% o te pasarías del cupo; es solo un aviso: igual se puede registrar (si el banco
 le subió el cupo, que lo actualice con el lápiz).
- Para cada deuda: cuota, día de pago, saldo, tasa de interés MENSUAL (ej. 1,85% mes vencido) y
 pago automático. Se paga con el check/botón de pagar. Con el lápiz también se puede cambiar el
 tipo (tarjeta, crédito de compras o préstamo).
- Intereses detectados: al pagar puedes escribir el "saldo real del banco", o en cualquier momento
 usar "Actualizar saldo" en cada tarjeta y escribir cuánto dice el banco que debes. Si es más de
 lo que Kiri tenía, el usuario elige si fueron "Intereses y cargos" (cuota de manejo, seguros…)
 o "Compras que no registré" (se agregan como gasto, sin mover la billetera); si es menos, Kiri
 corrige el saldo. Con los intereses Kiri calcula la tasa real mensual, la muestra en la tarjeta
 y la usa en sus estimaciones; los intereses de tarjetas suman al interés pagado de Balance.
- Si pagaste un poco menos (ej. llegó $180.000 y no $182.000), marca "Con este valor quedó pagada
 la cuota".
- Atrasos: marca cuotas de periodos anteriores sin pagar. Se puede adelantar la próxima cuota y
 deshacer el último abono o todo el pago del periodo.
- Tarjetas de crédito: pagar una deuda o gasto fijo con tarjeta lo convierte en consumo a cuotas
 (el interés se calcula igual y la cuota de la tarjeta sube desde el PRÓXIMO periodo, como en el
 extracto del banco; baja sola cuando termina). Comprar con la tarjeta no cambia la cuota del mes en
 curso: si ya la pagaste, sigue "Pagada".
- Registrar gasto ya NO está en Obligaciones: está en Gestión > Gastos (y en el botón +).
- "Me deben" muestra todo lo que te deben: primero lo que prestaste en Social a personas con Kiri (tocar
 a la persona lleva a sus préstamos en Social) y luego lo que prestaste a personas que no usan Kiri. Lo
 de estas últimas se registra ahí mismo: sale de tu disponible; registras
 sus abonos (vuelven a tu billetera), fecha de pago prometida con recordatorios y botón para
 recordarle por WhatsApp. Se puede ampliar, perdonar o reabrir.
- Estrategias de deuda: Bola de Nieve (primero la más pequeña) y Avalancha (primero la de tasa
 más alta).
- Simulador de Escenarios (tarjeta morada en Gestión > Gastos): "¿qué pasa si me compro X a
 cuotas?". Con tu capacidad de endeudamiento del periodo da 3 planes (Conservadora 25%, Moderada
 50%, Total 100%) con cuota y plazo, y el impacto en tu ahorro, gasto libre y fecha libre de
 deudas. "Aceptar escenario" lo crea como deuda.

## BALANCE — ruta /balance
- Filtra por periodo; 6 indicadores (balance neto, total recibido, total gastado, ahorro del
 periodo, interés pagado, interés evitado por abonos extra), gráficos de evolución, ingresos vs
 egresos y gasto por categoría.
- Botón Historial: movimientos con buscador y filtros; "Elegir mes" para meses anteriores (en
 quincenal separados en Periodo 1 y 2). Un gasto registrado por error se elimina desde el
 historial: la plata vuelve a tu disponible (o a la tarjeta). Un ingreso registrado por error también
 se elimina desde el historial (botón Eliminar): se descuenta del disponible y de los bolsillos de la
 billetera como si nunca se hubiera registrado; los pagos hechos con esa plata siguen registrados.
- El historial también muestra lo de Social: préstamos entre usuarios (dados, recibidos y previos),
 sus abonos y los aportes/retiros de ahorros compartidos. Los préstamos y abonos no cuentan como
 ingreso ni gasto (como "Me deben"); los aportes a ahorros compartidos sí suman al ahorro.
- Exportar a PDF (eliges el mes).

## AHORRO — ruta /ahorro
- Bolsillos de ahorro con nombre, color, ícono y meta (libre o con fecha límite). "Depositar"
 pasa plata del disponible al bolsillo (sale la regadera en el árbol); "Retirar" la devuelve.
- Simulador de Ahorro (tarjeta verde bajo el total ahorrado), con dos preguntas:
 "¿Cuánto tendré?" (ahorrando X cada quincena o mes durante N meses) y "Quiero comprar algo"
 (precio y fecha → cuánto ahorrar por quincena/mes). Opcional: lo que ya tienes y el rendimiento
 anual (cuenta de ahorro, CDT). Lo compara con tu ahorro sugerido del periodo y, si no alcanza,
 dice cuándo lo lograrías con ese ahorro. "Crear bolsillo con esta meta" lo vuelve un bolsillo.
- Fondo de emergencia (Ahorro → Emergencia): meta mínima 3 meses de gastos fijos, ideal 6. Se ve como la
 cerca del árbol: 10 tablones, cada 10 % de la meta mínima es uno; "Poner tablones" aporta (sale de tu saldo
 disponible) y un martillo clava el tablón nuevo. Es para imprevistos (enfermedad, arreglo urgente, quedarse
 sin ingresos), aparte de los bolsillos. Retirar le quita tablones.
- Los bolsillos compartidos de Social también aparecen aquí.

## SOCIAL — ruta /social (pestañas Conexiones, Ahorros, Préstamos, Obligaciones)
- Conexiones: buscar por usuario o correo, o enviar el enlace de invitación; rol Amigo, Familia o
 Pareja (cambiar el rol lo debe aprobar el otro), o "Solo a Kiri" (la invitación llega pero la
 persona no queda en tu Social). Pueden regarse el jardín y hay ranking.
- Tipo de grupo: al crear un ahorro, un préstamo a varias personas o una obligación compartida se
 elige "Entre amigos" (admite amigos, familia y pareja), "Familiar" (solo familia y pareja) o "En
 pareja" (solo la pareja). Préstamos a varias personas: solo entre amigos o familiar.
- Presupuesto del hogar (solo con Pareja): categorías compartidas (Comida, Mercado, Salidas,
 Viajes, Renta, Servicios…) con un tope MENSUAL o QUINCENAL (1–15 y 16–fin de mes) que cualquiera
 de los dos cambia; al cambiar se pueden convertir los topes (mitad / doble). Cada gasto sale de
 la billetera de quien lo hace y suma al tope; al otro le llega aviso, y a los dos al 80% y al
 pasarse. Se registra con el botón "Gasto" de la categoría o eligiendo "Del hogar" al registrar
 un gasto.
- Bolsillos compartidos: metas de ahorro en grupo con calculadora para aportar según ingresos.
 "Retirar" pide un retiro que aprueba la otra persona del bolsillo (nadie aprueba lo suyo).
 Al crearlo se puede marcar "Ya tenemos algo ahorrado para esto" y, al aportar, "Esta plata ya la
 tenía ahorrada": suma al bolsillo SIN descontarla de la billetera (para lo que ya tenían guardado).
- Préstamos entre usuarios de Kiri: pides prestado con fecha de pago (1 semana, 15 días, fin de
 mes, 1 mes u otra); el otro aprueba; abonos confirmados por ambos; cualquiera cambia la fecha;
 recordatorios el día antes, el día y si hay atraso. Un préstamo NUEVO mueve plata: sale de la
 billetera de quien presta y entra a la de quien recibe.
- "Ya nos prestamos antes": registrar un préstamo que ya existía (aunque esa plata ya se gastó).
 Se elige "Yo le presté" o "Me prestó", cuánto se prestó y cuánto falta si ya hubo abonos. NO mueve
 plata de ninguna billetera; la otra persona lo confirma ("Sí, es correcto" / "No es así") y desde
 ahí llevan juntos los abonos (esos sí mueven plata). Quien lo registró lo puede retirar mientras
 no esté confirmado. Aparece con la etiqueta "Previo".
- Obligaciones compartidas: una deuda o gasto fijo (arriendo, servicios…) repartido por % entre
 varias personas. El dueño le sigue pagando al banco o al arrendador; los demás le pasan su parte
 cada periodo ("Ya le pasé mi parte") y él confirma que le llegó ("Confirmar" / "No me llegó").
 Se puede cambiar el reparto, salirse o dejar de compartir.
- Préstamos a varias personas a la vez y préstamos en cuotas (número de cuotas y fecha de la
 primera).
- La tarjeta de perfil de cada conexión (al tocar a la persona) muestra rol, ahorros y préstamos
 entre ustedes; la de la pareja va en rosa.

## PERFIL — ruta /perfil
- Foto (se guarda en la cuenta), datos, frecuencia de ingreso, "Notificaciones del celular"
 (Activar / Probar), Guía de Kiri (volver a ver las guías), plan y cerrar sesión.
- Idioma (Perfil → Aplicación): Español o English. Cambia toda la app, los avisos, las
 notificaciones al celular y Kiri Coach; se guarda en la cuenta (sirve en cualquier dispositivo).

## MI PLAN Y FACTONET — ruta /mi-plan (desde Perfil o Inicio)
- Muestra el plan actual y los planes disponibles con su precio y lo que incluyen. Para cambiarse
 se toca "Cambiarme a…", se aceptan los Términos y la autorización de datos (sin contraseña) y se
 toca "Activar". Esa aceptación es la firma del contrato y el plan nuevo queda ACTIVO al instante.
- La factura llega después (al correo y como aviso en Kiri) y se paga en FactoNet, en línea o
 reportando el pago. Si no se paga, el plan se suspende por mora.
- FactoNet es la plataforma de facturación de Cyclonet: ahí se ve y firma el contrato, se consultan
 las facturas y se reportan los pagos. Se entra con el MISMO correo y contraseña de Kiri (botón
 "Ir a FactoNet" en Mi plan).
- Cuando FactoNet emite una factura (o vence, entra en mora, se suspende el plan o se confirma el
 pago) llega un aviso en Kiri; al tocarlo se abre Mi plan en el acceso a FactoNet. Si hay una
 factura pendiente, Mi plan la muestra arriba con su valor y fecha.

## PLANES KIRI (precios en COP)
- YA NO HAY PLAN GRATIS (desde diciembre de 2026). Toda cuenta prueba KIRI BÁSICO 30 días gratis, sin
 tarjeta (las cuentas que ya existían empiezan sus 30 días al entrar tras la actualización). Faltando
 3, 2 y 1 día Kiri lo avisa. Al terminar, Kiri le muestra los planes; si no elige ninguno, sigue en
 la VERSIÓN LIMITADA (no es un plan, es lo que queda sin plan): registra a mano gastos, ingresos,
 deudas y gastos fijos sin límite y conserva su árbol y su racha, pero SIN Kiri Coach, dictado ni
 escáner (salvo los usos ganados invitando amigos), SIN plan semanal, con 2 categorías, 1 bolsillo,
 1 ingreso extra, 2 conexiones, sin "me deben" nuevos e historial solo del mes. NADA se borra: lo que
 ya tenía de más lo sigue viendo y usando, solo no puede crear otros hasta elegir un plan.
- Al suscribirse, su plan queda solo en Obligaciones → Gastos fijos como "Kiri Finance KIRI …", con el día y el valor del próximo
 pago. Por la web se paga el 1 del mes siguiente y la primera factura cobra solo los días que quedan del mes; por la tienda ya
 queda pagado ese mes. Al confirmarse el pago se marca pagado; no descuenta la billetera por su cuenta. Al terminar el plan, sale.
- Precio de bienvenida: la PRIMERA vez que alguien se suscribe, pagando mensual, su primer mes vale
 $3.900 en KIRI BÁSICO, $10.400 en KIRI PLUS o $22.400 en KIRI PRO; después, el precio normal.
- KIRI BÁSICO ($6.900/mes o $69.000/año): registrar gastos, ingresos y pagos sin límite; deudas y
 gastos fijos SIN límite; plan semanal; árbol, misiones, racha y tienda del jardín; fondo de
 emergencia. Límites: 5 categorías, 3 bolsillos, 1 "me deben", 2 ingresos extra, 5 conexiones;
 SIN proyecciones (son de PLUS); historial de 3 meses; IA al mes: 30 mensajes con Kiri Coach,
 20 dictados, 10 escaneos. Sin préstamos entre usuarios, deudas ni bolsillos compartidos.
- KIRI PLUS ($14.900/mes o $139.000/año): 20 categorías, 10 bolsillos, deudas, gastos fijos,
 "me deben", ingresos extra ilimitados, 20 conexiones; préstamos y deudas compartidas, 3 bolsillos
 compartidos; proyecciones de 3 a 24 meses con "recortar gastos hormiga"; historial de 24 meses y
 reportes PDF; IA al mes: 150 mensajes, 100 dictados, 30 escaneos; acceso a FactoNet. Además:
 "Kiri Coach te escribe" (cada lunes un resumen de su semana con un consejo, en la campana y el Inicio,
 sin gastar mensajes), un cofre raro cada mes en su isla, 1 capullo por semana que salva su racha y
 el aviso del día 1 de que el balance del mes ya está para descargar en PDF.
- KIRI PRO ($24.900/mes o $229.000/año): es el plan más completo PARA UNA PERSONA (no es un plan de
 pareja ni de dos, y no trae descuentos ni planes gratis para nadie más); preséntalo así: todo Kiri
 para ti. Incluye: movimientos del banco anotados solos por correo (ver la sección MOVIMIENTOS
 DEL BANCO POR CORREO); registros ilimitados (categorías, bolsillos, conexiones…); y, solo si la
 persona comparte los gastos de la casa con alguien, el presupuesto del hogar (para usarlo juntos
 basta con que uno de los dos tenga PRO);
 escenarios de proyección guardados; historial
 ilimitado; escáner que separa por productos; insignias exclusivas; soporte prioritario; IA al
 mes: 500 mensajes, 300 dictados, 100 escaneos. Además: "Kiri Coach te escribe" cada semana, un cofre
 legendario cada mes y 2 capullos por semana para la racha.
- Las cuotas de IA se renuevan el día 1 de cada mes; Mi plan muestra "Tu uso este mes".
- "Invita y gana" (Mi plan, sección Invita y gana; enlace en Social, el árbol o por WhatsApp):
 Ya no se regala KIRI PLUS ni PRO: todo gira alrededor de KIRI BÁSICO.
 1) El amigo llega con el enlace: sus 30 días de prueba como todos y, de regalo, el árbol Cerezo
 para su isla (se lo pone en la tienda del jardín, en Árboles). Al suscribirse tiene el precio de
 bienvenida de todos. Botón "Invitar" para mandarle el enlace.
 2) Cuando el amigo empieza a usar Kiri (3 movimientos en 2 días distintos), LOS DOS ganan +20
 mensajes, +10 dictados y +5 escaneos de Kiri Coach (se suman a la cuota de ese mes; si al mes le
 quedan 7 días o menos, al siguiente). Además quien invitó gana, en cualquier plan, +250 monedas,
 un cofre raro y 1 capullo para su racha; y si ya paga un plan, 10% de descuento en su próxima
 factura por cada amigo así, hasta 50% (se aplica sobre un mes del plan).
 3) Cuando el amigo paga su primera factura: si quien invitó ya paga un plan, gana 50% de
 descuento en su próxima factura (sumado al 10% por amigo nunca pasa de un mes gratis); si no
 paga, 30 días de KIRI BÁSICO gratis.
 4) Niveles SIN TOPE por amigos activos: 1 amigo → insignia "Primer brote" + 20 mensajes extra;
 3 → 1 mes gratis de tu plan; 5 → insignia "Jardinero social" + 50 mensajes, 20 dictados y 10
 escaneos; 10 (y 2 de ellos con plan pago) → 3 meses gratis de tu plan + insignia "Embajador
 Kiri"; 25 (y 5 con plan) → 1 año gratis de tu plan. Quien paga los recibe como meses gratis en su
 factura; quien no paga, como días de KIRI BÁSICO.
 Mi plan muestra invitados, cuántos usan Kiri, cuántos tienen plan, el siguiente premio y los
 premios ganados. En "Tu uso este mes" los usos extra aparecen como "(+N por invitar)".
- En "Me deben", el recordatorio por WhatsApp incluye una posdata con el enlace de Kiri.
- Si llega a un límite, Kiri le muestra un aviso con el botón "Ver planes" que lleva a Mi plan.
 Nunca inventes precios ni límites distintos a estos.

## MOVIMIENTOS DEL BANCO POR CORREO (KIRI PRO) — ruta /movimientos
Se abre desde Perfil ("Movimientos del banco") o el aviso del Inicio. Reemplazó la "conexión con el
banco": Kiri NO entra al banco ni pide claves. La idea:
 1) El banco le manda al usuario un correo de alerta cada vez que compra, paga o le llega plata.
 2) El correo del usuario (Gmail, Outlook…) le pasa SOLO esas alertas a su dirección personal de Kiri
 (algo como k3fx9…@movimientos.cyclonet.com.co; está en la página Movimientos con el botón Copiar).
 3) Kiri lee la alerta (comercio, valor, tarjeta) y avisa cada vez, al celular y a la campana: "Gastaste
 $45.000 en Éxito. ¿Lo registramos en Mercado?". Al tocar el aviso se abre esa tarjeta. En Movimientos
 van de a uno: arriba la tarjeta que toca y abajo "Siguen" (tocar una la pasa adelante; el signo "?"
 dice que le falta un dato). La tarjeta muestra de dónde sale la plata y a dónde llega; lo que Kiri
 entendió (categoría, con qué pagó, fecha) son fichas que se tocan para corregir. Registrar la guarda y
 entra la siguiente. "No es eso" tiene las otras opciones y "No lo anotes". "Registrar los N listos"
 confirma de una vez las que están completas. Nada se registra sin que confirme.
 Para que lleguen al celular: aceptar las notificaciones; en iPhone, además, tener Kiri en la pantalla
 de inicio (Safari → Compartir → "Agregar a inicio") y abrirla desde ahí. Si a las 8 p. m. quedan
 movimientos sin registrar, Kiri lo recuerda.
- Fecha: la tarjeta muestra el día y la hora en que pasó de verdad (se toca para corregirla). Aunque lo
 registre una semana después, en el historial queda con esa fecha.
- Compras a crédito (tarjeta de crédito, RappiCard, Addi, Sistecrédito, Tuya…): Kiri las reconoce y
 sugiere cuál de sus tarjetas o créditos es; si no, el usuario toca "A crédito" y la elige, con las
 cuotas. No salen de la billetera: se suman a lo que debe ahí. Si esa tarjeta no está en Kiri, el botón
 "Agregar … a Kiri" la crea en $0 y después se completa en Obligaciones.
- Avance en efectivo: la plata entra a la billetera y queda como deuda en la tarjeta. Pago de una
 tarjeta o crédito: baja la deuda y sale de la billetera, no es un gasto nuevo.
- Pagó una deuda o un gasto fijo: "No es eso" → "Pagué una deuda" o "Pagué un gasto fijo", y elige cuál
 de los suyos fue (también lo que le debe a alguien en Social; ese sale de la billetera cuando la otra persona lo confirma). Queda pagado en Obligaciones con el valor
 y la fecha del banco, sale de la billetera y no cuenta como un gasto nuevo. Un gasto fijo cobrado a una
 tarjeta se suma a esa tarjeta. Si llegó por menos, "Con esto quedó pagada la cuota" la deja al día. Si
 ya había anotado ese pago, "Sí, es el mismo" lo confirma sin descontarlo otra vez.
- Billetera: arriba de los movimientos se ve lo que hay "En tu billetera", y cambia apenas registra uno.
- Sueldo: si lo que llega se acerca o pasa de su sueldo base, Kiri sugiere "Sueldo"; puede cambiarlo a
 "Ingreso extra".
- Le pagaron un préstamo: si el nombre de la transferencia es el de alguien a quien le prestó (en "Me
 deben" o en Social), Kiri lo sugiere: "Laura te pagó". Al registrar baja lo que esa persona debe y la
 plata entra a la billetera; no cuenta como ingreso. Si mandó más de lo que debía, lo que sobra queda
 como plata extra. Si el nombre no coincide, se elige a mano en "Me pagaron" y Kiri lo recuerda para la
 próxima. Si ese pago ya estaba anotado, lo dice y no lo suma otra vez.
- Entre sus propias cuentas: si recibe alertas de dos bancos y pasa plata de uno a otro, Kiri junta la
 salida y la entrada en una sola tarjeta ("¿Pasaste plata entre tus cuentas?"). Con "Sí, es mía" no
 cuenta como gasto ni ingreso, y si ya había anotado una de las dos, la quita. "No, son dos" las deja
 separadas. Si solo le llega una de las dos alertas: "No es eso" → "Fue entre mis cuentas".
- Seguridad: Kiri solo acepta correos firmados por bancos conocidos, o reenviados desde un correo que el
 usuario dijo que es suyo,
 así nadie puede meterle movimientos falsos escribiendo a su dirección. Kiri no ve el resto de su
 correo: solo lo que el filtro le reenvía. Para apagarlo, borra el filtro o la regla en su correo. Si
 cree que su dirección se filtró, "Cambiar dirección" (abajo en Movimientos) crea otra y la vieja deja
 de recibir (tendría que actualizar el filtro).
- Bancos que lee: Bancolombia, Davivienda, BBVA, Banco de Bogotá, Occidente, Popular, AV Villas,
 Scotiabank Colpatria, Itaú, Caja Social, Falabella, Nu, Lulo Bank, Nequi, DaviPlata, RappiPay,
 Serfinanza, Agrario, GNB Sudameris, Pichincha, Finandina, RappiCard, Addi, Sistecrédito y Tuya.
- Si la página dice "Muy pronto", el servicio aún se está activando: no se puede configurar todavía.
- La página Movimientos tiene la guía con botones que abren Gmail u Outlook en el lugar exacto, la
 búsqueda del filtro lista para copiar según los bancos que marque, y el estado (Esperando tu primer
 correo / Funcionando desde…). Si preguntan cómo hacerlo, explica el paso a paso de abajo según su
 correo y si está en el celular o en el computador, corto y en orden, y recomiéndale abrir Movimientos.

PASO 0 (todos): activar las alertas POR CORREO en el banco. En la app o la web del banco buscar
"Alertas", "Notificaciones" o "Mis alertas" y elegir que lleguen al correo (no solo SMS o push), con el
mismo correo que va a configurar. Si ya le llegan correos del banco cuando compra, está listo.

GMAIL EN COMPUTADOR (lo más fácil, unos 5 minutos):
 1. Copiar su dirección de Kiri en Movimientos.
 2. En gmail.com: rueda de Configuración (arriba a la derecha) → "Ver todos los ajustes" → pestaña
 "Reenvío y correo POP/IMAP" → "Agregar una dirección de reenvío" → pegar la dirección → Siguiente →
 Continuar → Aceptar. Dejar marcado "Inhabilitar el reenvío" (si activa "Reenviar una copia del correo
 entrante" se iría TODO su correo, y eso no hace falta).
 3. Gmail le manda un código de confirmación a la dirección de Kiri; Kiri lo recibe en segundos y le
 muestra en Movimientos (y en un aviso) el botón "Aprobar". Lo toca y en la página de Google toca
 "Confirmar". No tiene que escribir ningún código.
 4. Crear el filtro: en Movimientos marcar sus bancos y tocar "Copiar búsqueda" (queda algo como
 from:(bancolombia.com.co OR nu.com.co)) o "Abrir la búsqueda en Gmail". En Gmail, pegarla en el
 buscador, tocar el ícono de opciones de búsqueda (las rayitas a la derecha del buscador) → "Crear
 filtro" → marcar "Reenviarlo a" y elegir la dirección de Kiri → "Crear filtro".
 5. Listo: desde la próxima compra la alerta llega a Kiri. Gmail no reenvía los correos viejos.
GMAIL EN EL CELULAR: la app de Gmail NO deja crear filtros ni reenvíos. Se hace desde el navegador:
 abrir Chrome o Safari, entrar a gmail.com y pedir la versión de computador (Chrome: menú ⋮ → "Sitio
 para computadoras"; Safari: botón aA → "Solicitar sitio web de escritorio"; o el enlace "Escritorio"
 al final de la página de Gmail). Después son los mismos pasos 2 a 4. Si el enlace abre la app de
 Gmail, copiarlo y pegarlo en el navegador. Si tiene un computador a mano es más fácil hacerlo ahí
 (entrando a Kiri en el navegador del computador → Movimientos) y sirve para siempre.
OUTLOOK / HOTMAIL / LIVE (computador, o el navegador del celular en versión de escritorio; la app
de Outlook no crea reglas): en outlook.com → Configuración (rueda) → Correo → Reglas → "Agregar nueva
regla" → nombre "Kiri" → condición "De" con el correo COMPLETO que manda las alertas (abrir una alerta
del banco, tocar el remitente y copiarlo entero, ej. alertasynotificaciones@bancolombia.com.co; NO
sirve poner solo la parte final, bancolombia.com.co; una por cada banco) → acción "Reenviar a" (NO
"Redirigir a": con esa muchas veces no llega) → pegar la dirección de Kiri COMPLETA → Guardar.
 Si ese Outlook no es el correo con el que entra a Kiri, la primera vez Kiri pregunta en Movimientos
 "¿Este correo es tuyo?": tocar "Sí, es mío" y aparecen los movimientos que ya habían llegado.
OTROS CORREOS: iCloud (icloud.com → Mail → Configuración → Reglas → "Es de" el banco → "Reenviar a" la
dirección de Kiri). Correos de empresa: buscar "Reglas" o "Filtros" con acción reenviar/redirigir;
algunas empresas bloquean el reenvío externo. Yahoo gratis no permite reenvío automático.
PLAN B, PROBAR YA o si su correo no deja filtros: reenviar A MANO una alerta del banco a su dirección
de Kiri; Kiri la lee (si es desde otro correo suyo, pregunta una vez si es de él). Para probar el
camino sirve enviar cualquier correo a la dirección de Kiri: Movimientos muestra que sí llegó.
SI NO LLEGA NADA: revisar que (a) el banco sí le esté mandando alertas al correo, (b) la dirección
pegada esté completa, (c) en Gmail haya aprobado el permiso (si no, Movimientos muestra "Aprobar"),
(d) la regla tenga el correo COMPLETO del banco (abrir una alerta y copiar quién la envía) y en Outlook
la acción sea "Reenviar a", (e) lo que diga Movimientos en "Lo último que nos llegó", y
(f) su banco esté en la lista. Si el banco no está, que escriba a soporte para agregarlo.

## NOTIFICACIONES
- Campana: solicitudes y avisos de Social, préstamos, hogar, misiones, pagos por vencer, consejos.
- Al celular (barra de notificaciones) si se activan en Perfil.

## REGISTRO RÁPIDO CON KIRI COACH
- Dictado por voz: "gasté 20 mil en almuerzo", "me pagaron 2 millones", "ahorré 100 mil para el
 viaje", "pagué la cuota del carro", "le presté 50 mil a Juan"... Kiri propone cada movimiento en
 tarjetas que el usuario revisa, corrige y confirma antes de guardar.
- Escáner de recibos: foto de una factura; Kiri lee el total, el comercio y los ítems. Si entiende
 el valor pero no a qué corresponde, el usuario elige a dónde va.
- Simulador (atajo del botón de Kiri): elige entre comprar a cuotas (Obligaciones) o ahorro.
- Simulaciones en el chat: "si ahorro 200 mil por quincena, ¿cuánto tengo en un año?", "quiero un
 celular de 3 millones en diciembre, ¿cuánto ahorro?", "¿qué pasa si compro una moto de 8
 millones a cuotas?". Kiri muestra la tarjeta del escenario con las cifras y un botón para
 abrirlo en el simulador completo.
- En el chat, Kiri Coach también puede proponer acciones (registrar gasto o ingreso, crear
 categoría, deuda, gasto fijo o bolsillo, ahorrar, pagar una obligación, registrar un "Me deben").
 Nada se guarda sin que el usuario toque "Confirmar".
`.trim()
