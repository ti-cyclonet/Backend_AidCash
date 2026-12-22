/**
 * ¿Qué se compró? A partir del comercio que trae la alerta del banco
 * ("FRISBY CC UNICO BARRANQ", "EDS TERPEL LA 45") saca un nombre que se
 * entienda, el rubro (restaurante, gasolina…), la categoría de Presupuesto y
 * si es gasto hormiga. El usuario siempre puede cambiarlo antes de registrar.
 *
 * Orden: 1) lo que el usuario ya hizo con ese mismo comercio, 2) comercios
 * conocidos y palabras de esta lista, 3) Gemini (solo viaja el nombre del
 * comercio, no el correo), 4) sus gastos y categorías (sugerirCategoria).
 */
import { prisma } from '../../config/database.js'
import { generarJSON, iaConfigurada } from '../ai/gemini.js'
import { normalizarTexto, sugerirCategoria } from '../categorias.js'
import { esGastoHormiga } from '../hormiga.js'

interface InfoRubro {
  /** Nombres de categoría (sin tildes) donde encaja, de más a menos exacto */
  categorias: string[]
  /** La que se propone crear si no tiene ninguna de esas */
  nueva: { nombre: string; icono: string; color: string } | null
  /** Necesario o grande por naturaleza: nunca es hormiga aunque sea barato */
  nuncaHormiga?: boolean
}

const ALIMENTACION = { nombre: 'Alimentación', icono: 'utensils', color: '#10b981' }
const TRANSPORTE = { nombre: 'Transporte', icono: 'car', color: '#3b82f6' }
const COMPRAS = { nombre: 'Compras', icono: 'shopping', color: '#e11d48' }
const OCIO = { nombre: 'Ocio', icono: 'gamepad', color: '#a855f7' }
const SALUD = { nombre: 'Salud', icono: 'heart', color: '#ec4899' }
const VIVIENDA = { nombre: 'Vivienda', icono: 'home', color: '#06b6d4' }

export const RUBROS = {
  restaurante: { categorias: ['restaurantes', 'restaurante', 'comida', 'comidas', 'alimentacion', 'comida rapida', 'salidas', 'antojos'], nueva: ALIMENTACION },
  cafe: { categorias: ['cafe', 'antojos', 'snacks', 'comida', 'comidas', 'alimentacion', 'restaurantes'], nueva: ALIMENTACION },
  domicilio: { categorias: ['domicilios', 'domicilio', 'comida', 'comidas', 'alimentacion', 'restaurantes'], nueva: ALIMENTACION },
  mercado: { categorias: ['mercado', 'supermercado', 'alimentacion', 'comida', 'comidas', 'hogar', 'casa'], nueva: ALIMENTACION, nuncaHormiga: true },
  licores: { categorias: ['salidas', 'fiesta', 'rumba', 'ocio', 'entretenimiento'], nueva: OCIO },
  gasolina: { categorias: ['gasolina', 'combustible', 'moto', 'carro', 'vehiculo', 'transporte'], nueva: TRANSPORTE, nuncaHormiga: true },
  transporte: { categorias: ['transporte', 'transportes', 'pasajes', 'taxi', 'movilidad'], nueva: TRANSPORTE },
  parqueadero: { categorias: ['parqueadero', 'moto', 'carro', 'vehiculo', 'transporte'], nueva: TRANSPORTE },
  peaje: { categorias: ['peajes', 'peaje', 'carro', 'vehiculo', 'viajes', 'transporte'], nueva: TRANSPORTE, nuncaHormiga: true },
  taller: { categorias: ['moto', 'carro', 'vehiculo', 'mantenimiento', 'transporte'], nueva: TRANSPORTE, nuncaHormiga: true },
  farmacia: { categorias: ['farmacia', 'drogueria', 'medicamentos', 'salud'], nueva: SALUD, nuncaHormiga: true },
  salud: { categorias: ['salud', 'medico', 'bienestar'], nueva: SALUD, nuncaHormiga: true },
  ropa: { categorias: ['ropa', 'compras', 'personal'], nueva: COMPRAS },
  compras: { categorias: ['compras', 'personal', 'varios', 'otros'], nueva: COMPRAS },
  tecnologia: { categorias: ['tecnologia', 'electronica', 'compras'], nueva: COMPRAS, nuncaHormiga: true },
  hogar: { categorias: ['hogar', 'casa', 'vivienda', 'compras'], nueva: VIVIENDA, nuncaHormiga: true },
  arriendo: { categorias: ['arriendo', 'vivienda', 'casa', 'hogar'], nueva: VIVIENDA, nuncaHormiga: true },
  servicios: { categorias: ['servicios', 'servicios publicos', 'internet', 'celular', 'casa', 'hogar', 'vivienda'], nueva: { nombre: 'Servicios', icono: 'wifi', color: '#f59e0b' }, nuncaHormiga: true },
  entretenimiento: { categorias: ['ocio', 'entretenimiento', 'diversion', 'salidas'], nueva: OCIO },
  suscripcion: { categorias: ['suscripciones', 'streaming', 'ocio', 'entretenimiento', 'servicios'], nueva: OCIO, nuncaHormiga: true },
  educacion: { categorias: ['educacion', 'estudio', 'universidad', 'colegio', 'familia'], nueva: { nombre: 'Educación', icono: 'education', color: '#6366f1' }, nuncaHormiga: true },
  mascotas: { categorias: ['mascotas', 'mascota'], nueva: { nombre: 'Mascotas', icono: 'paw', color: '#f97316' }, nuncaHormiga: true },
  deporte: { categorias: ['deporte', 'gimnasio', 'gym', 'bienestar', 'salud'], nueva: { nombre: 'Deporte', icono: 'dumbbell', color: '#8b5cf6' }, nuncaHormiga: true },
  viajes: { categorias: ['viajes', 'viaje', 'vacaciones', 'paseos', 'transporte'], nueva: { nombre: 'Viajes', icono: 'plane', color: '#0ea5e9' }, nuncaHormiga: true },
  belleza: { categorias: ['cuidado personal', 'belleza', 'personal', 'bienestar', 'compras'], nueva: COMPRAS },
  deuda: { categorias: ['deudas', 'creditos', 'tarjetas'], nueva: null, nuncaHormiga: true },
  retiro: { categorias: ['efectivo', 'retiros'], nueva: null, nuncaHormiga: true },
  persona: { categorias: [], nueva: null },
  otro: { categorias: [], nueva: null },
} satisfies Record<string, InfoRubro>

export type Rubro = keyof typeof RUBROS
const info = (r: Rubro): InfoRubro => RUBROS[r]

/**
 * Comercios y palabras → rubro. Gana la pista más larga que aparezca ("metro de
 * medellin" le gana a "metro"); en empate, la de más arriba. Todo va sin tildes
 * y por palabra completa; `*` al final deja que la palabra siga ("panader*").
 */
const PISTAS: [Rubro, string[]][] = [
  // Cosas que se confundirían más abajo
  ['mascotas', ['laika', 'veterinari*', 'agrocampo', 'pet shop', 'petshop', 'mascota*', 'puppis', 'gabrica', 'tierragro']],
  ['domicilio', ['rappi', 'rappi colombia', 'didi food', 'uber eats', 'ifood', 'domicilio*', 'domicilios com', 'mensajeros urbanos']],
  ['parqueadero', ['parqueadero*', 'parking', 'city parking', 'central parking', 'parquead*', 'aparcar', 'parkeadero']],
  ['peaje', ['peaje*', 'flypass', 'facilpass', 'gopass', 'copiloto', 'autopista*']],
  ['taller', ['taller*', 'llanta*', 'montallanta*', 'serviteca*', 'lubricante*', 'autopartes', 'repuesto*', 'motorepuestos', 'cda', 'tecnomecanica', 'lavadero*', 'autolavado', 'car wash', 'energiteca', 'auteco', 'yamaha', 'akt motos', 'suzuki']],
  ['gasolina', ['terpel', 'texaco', 'primax', 'biomax', 'esso', 'mobil', 'petrobras', 'petromil', 'zeuss', 'puma energy', 'gulf', 'chevron', 'shell', 'eds', 'e d s', 'estacion de servicio', 'estacion servicio', 'est de servicio', 'est servicio', 'estacion serv', 'est serv', 'estacion de serv', 'estacion de gasolina', 'gasoliner*', 'gasolina', 'bomba', 'combustible*', 'servicentro', 'serviteca y combustibles', 'gnv', 'gazel', 'petroleos', 'distracom', 'save combustibles', 'ayatawacoop']],
  ['suscripcion', ['netflix', 'spotify', 'disney*', 'hbo*', 'max com', 'prime video', 'amazon prime', 'youtube', 'youtubepremium', 'apple com bill', 'apple com', 'itunes', 'icloud', 'google one', 'google storage', 'google play', 'google youtube', 'deezer', 'crunchyroll', 'paramount', 'vix', 'openai', 'chatgpt', 'claude ai', 'anthropic', 'canva', 'microsoft*', 'adobe', 'dropbox', 'notion', 'win sports', 'directv go', 'dgo', 'xbox', 'playstation network', 'playstation', 'nintendo', 'steam*', 'patreon', 'duolingo', 'kiri']],
  ['cafe', ['juan valdez', 'starbucks', 'tostao', 'tostao cafe y pan', 'oma', 'cafe', 'cafeteria', 'coffee', 'panader*', 'pan pa ya', 'pasteler*', 'reposter*', 'dunkin*', 'donut*', 'mr brown', 'popsy', 'crem helado', 'mimos', 'helader*', 'helado*', 'yogen fruz', 'cosechas', 'cinnabon', 'hornitos', 'brot', 'mccafe', 'american donuts', 'cascabel', 'churr*']],
  ['restaurante', ['frisby', 'frisbi', 'kfc', 'kokoriko', 'mcdonald*', 'mc donald*', 'burger king', 'el corral', 'corral', 'subway', 'dominos', 'domino s', 'papa john*', 'pizza hut', 'jeno s', 'jenos', 'presto', 'sandwich qbano', 'qbano', 'crepes*', 'crepes y waffles', 'wok', 'home burgers', 'la brasa roja', 'brasa roja', 'cali vea', 'cali mio', 'sierra nevada', 'buffalo wings', 'archies', 'andres carne de res', 'el rancherito', 'hamburgueseria', 'hamburgues*', 'burger*', 'pizz*', 'pollo*', 'asadero*', 'restaurant*', 'parrilla*', 'grill', 'sushi', 'arepa*', 'empanada*', 'comida*', 'comidas rapidas', 'cevicher*', 'marisc*', 'taco*', 'taqueria', 'mexican*', 'perro*', 'asados', 'carnes', 'cocina', 'gourmet', 'food*', 'fritos', 'narcobollo', 'almuerzo*', 'desayuno*', 'bbq', 'wings', 'teriyaki', 'ramen', 'chuzo*', 'broaster', 'popeyes', 'little caesars', 'taco bell', 'mr lee', 'el carnal', 'mis carnes', 'delicias', 'sabor*', 'fogon']],
  ['licores', ['bar', 'pub', 'discoteca', 'licor*', 'licorera', 'cerveceria', 'bbc', 'bogota beer', 'estanco', 'cigarreria', 'dislicores', 'gastrobar', 'club nocturno', 'billares', 'cantina', 'cocteles']],
  ['mercado', ['exito', 'almacenes exito', 'carulla', 'surtimax', 'super inter', 'superinter', 'surtimayorista', 'olimpica', 'supertiendas olimpica', 'sao', 'd1', 'tiendas d1', 'koba', 'ara', 'tiendas ara', 'jeronimo martins', 'jumbo', 'metro', 'cencosud', 'makro', 'pricesmart', 'alkosto', 'isimo', 'justo y bueno', 'mercamio', 'la vaquita', 'megatiendas', 'mercado*', 'supermercado*', 'super mercado', 'merca*', 'minimarket', 'minimercado', 'market', 'autoservicio', 'supertienda*', 'superete', 'oxxo', 'fruver', 'frut*', 'verdur*', 'legumbre*', 'carniceria', 'granero', 'abarrotes', 'viveres', 'tienda de barrio', 'plaza de mercado', 'zapatoca', 'colsubsidio supermercado', 'euro supermercados', 'mercaldas', 'cooratiendas']],
  ['farmacia', ['cruz verde', 'farmatodo', 'la rebaja', 'drogas la rebaja', 'drogas la economia', 'locatel', 'audifarma', 'colsubsidio drogueria', 'drogueria*', 'droguerias', 'drogas', 'farmacia*', 'farma*', 'pasteur', 'cafam drogueria', 'olimpica drogueria', 'copidrogas']],
  ['salud', ['clinica*', 'hospital*', 'eps', 'ips', 'medic*', 'odonto*', 'dental*', 'dentix', 'laboratorio*', 'optica*', 'sura', 'sanitas', 'compensar salud', 'nueva eps', 'salud total', 'coomeva medicina', 'colsanitas', 'psicolog*', 'terapia*', 'consultorio', 'ortodoncia']],
  ['transporte', ['uber', 'didi', 'cabify', 'indrive*', 'indriver', 'in drive*', 'picap', 'yango', 'taxi*', 'transmilenio', 'recarga tullave', 'tullave', 'transmetro', 'metrocali', 'metro de medellin', 'metroplus', 'metrolinea', 'megabus', 'transcaribe', 'civica', 'bus', 'buses', 'transporte*', 'expreso brasilia', 'copetran', 'bolivariano', 'rapido ochoa', 'terminal de transporte*', 'redbus', 'pinbus', 'tembici', 'muvo']],
  ['viajes', ['avianca', 'latam', 'latam airlines', 'wingo', 'jetsmart', 'satena', 'clic air', 'easyfly', 'viva air', 'airbnb', 'booking', 'booking com', 'despegar', 'hotel*', 'hostal*', 'hostel*', 'trivago', 'expedia', 'aeropuerto', 'aerolinea*', 'copa airlines', 'decameron', 'viajes', 'agencia de viajes', 'on vacation']],
  ['servicios', ['claro', 'movistar', 'tigo', 'wom', 'etb', 'virgin mobile', 'flash mobile', 'emcali', 'epm', 'enel', 'codensa', 'vanti', 'air e', 'afinia', 'triple a', 'gases del caribe', 'gases de occidente', 'surtigas', 'acueducto', 'aguas de*', 'electricaribe', 'celsia', 'essa', 'efigas', 'internet', 'energia', 'alcanos', 'directv', 'hughesnet', 'starlink', 'servicios publicos', 'aseo', 'pago de servicios', 'llanogas', 'metrogas', 'factura*']],
  ['ropa', ['koaj', 'arturo calle', 'studio f', 'zara', 'h m', 'hm', 'bershka', 'pull bear', 'stradivarius', 'adidas', 'nike', 'puma', 'reebok', 'skechers', 'velez', 'cueros velez', 'gef', 'punto blanco', 'baby fresh', 'leonisa', 'tennis', 'americanino', 'chevignon', 'offcorss', 'epk', 'totto', 'bata', 'spring step', 'bosi', 'mario hernandez', 'patprimo', 'pat primo', 'seven seven', 'ropa', 'calzado', 'zapat*', 'boutique', 'moda*', 'jeans', 'lili pink', 'shein', 'temu', 'forever 21', 'mng', 'levis', 'agua bendita', 'undergold']],
  ['tecnologia', ['ktronix', 'ishop', 'mac center', 'samsung', 'xiaomi', 'huawei', 'apple store', 'computador*', 'celulares', 'panamericana', 'alkomprar', 'tecno*', 'electronic*', 'lenovo', 'hp store', 'epson', 'motorola']],
  ['hogar', ['homecenter', 'sodimac', 'easy', 'ikea', 'tugo', 'jamar', 'muebles', 'ferreter*', 'pintuco', 'casa ideas', 'casaideas', 'ferretotal', 'construrama', 'cristaleria', 'electrodomestico*', 'haceb', 'challenger', 'mabe', 'lavanderia', 'dollarcity', 'dollar city', 'tapicer*', 'materiales']],
  ['arriendo', ['arriendo', 'arrendamiento*', 'inmobiliaria', 'canon', 'administracion', 'conjunto residencial', 'ciencuadras', 'conjunto', 'edificio', 'propiedad horizontal']],
  ['deporte', ['smart fit', 'smartfit', 'bodytech', 'body tech', 'stark smart gym', 'spinning center', 'gym', 'gimnasio', 'crossfit', 'fitness', 'decathlon', 'cancha*', 'yoga', 'pilates', 'natacion', 'deportiv*', 'deportes', 'action black']],
  ['entretenimiento', ['cine colombia', 'cinecolombia', 'cinemark', 'procinal', 'royal films', 'cinepolis', 'izimovie', 'cine*', 'parque de diversiones', 'parque norte', 'parque del cafe', 'tu boleta', 'tuboleta', 'eticket', 'taquilla live', 'teatro', 'happy city', 'mundo aventura', 'divercity', 'bolera', 'bolos', 'museo', 'concierto*', 'playland', 'epic games', 'riot games', 'videojuego*', 'juegos', 'betplay', 'wplay', 'rushbet', 'codere', 'baloto', 'loteria', 'casino', 'chance', 'zoologico', 'karaoke']],
  ['educacion', ['universidad*', 'univ', 'colegio*', 'icetex', 'platzi', 'udemy', 'coursera', 'instituto', 'academia', 'jardin infantil', 'libreria*', 'libros', 'papeleria*', 'fotocopia*', 'uninorte', 'curso*', 'escuela', 'matricula*', 'politecnico', 'smart training', 'open english', 'gimnasio moderno']],
  ['belleza', ['peluquer*', 'barber*', 'salon de belleza', 'spa', 'unas', 'nails', 'estetica', 'cosmetic*', 'maquillaje', 'fedco', 'blush bar', 'bellapiel', 'cromantic', 'avon', 'yanbal', 'natura', 'perfum*', 'la riviera', 'belleza']],
  ['compras', ['falabella', 'flamingo', 'mercadolibre', 'mercado libre', 'amazon', 'linio', 'aliexpress', 'ebay', 'miniso', 'almacen*', 'tienda*', 'bazar', 'variedades', 'miscelanea', 'jugueteria', 'pepe ganga', 'pepeganga', 'only you', 'floristeria', 'regalo*', 'san andresito', 'centro comercial', 'cc']],
  ['retiro', ['retiro*', 'cajero*', 'atm', 'avance*']],
  ['deuda', ['tuya', 'tarjeta de credito', 'cuota credito', 'credito*', 'prestamo*', 'addi', 'sistecredito', 'pago tarjeta', 'libranza']],
]

const escapar = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** Solo letras y números separados por un espacio: "DOMINO'S  PIZZA*45" → "domino s pizza 45" */
const plano = (t: string) => normalizarTexto(t).replace(/[^a-z0-9]+/g, ' ').trim()

const REGLAS = PISTAS
  .flatMap(([rubro, palabras]) => palabras.map(p => {
    const base = p.replace(/\*$/, '')
    return { rubro, largo: base.length, re: new RegExp('\\b' + escapar(base) + (p.endsWith('*') ? '' : '\\b')) }
  }))
  .sort((a, b) => b.largo - a.largo)

/** Rubro por la lista de comercios conocidos; null si no está */
export function rubroConocido(comercio: string): Rubro | null {
  const t = plano(comercio)
  return t ? REGLAS.find(r => r.re.test(t))?.rubro ?? null : null
}

// ─── Nombre que se entienda ─────────────────────────────────────────────────

/** Pasarelas de pago que van delante del comercio de verdad: "BOLD*TIENDA LA 14" */
const PASARELA = /^(?:bold|mercado\s?pago|mercpago|merpago|mpago|mp|payu|pay\s?u|wompi|dlo|dlocal|epayco|e\s?payco|place\s?to\s?pay|sumup|paypal|pp|sq|tpaga|redeban|credibanco|payvalida|pse|ebanx|stripe|kushki|openpay|addi|zettle|clip|sp|dl|py)\s*[*.:_-]+\s*/i
const COLA = /\s+(?:colombia|col|co|bogota\s?d?\s?c?|bogot|medellin|cali|barranquilla|barranq|bquilla|cartagena|bucaramanga|cucuta|manizales|ibague|santa marta|villavicencio|s\s?a\s?s|sas|s\s?a|ltda)\.?$/i
/** Palabras que se dejan en minúscula o en mayúscula fija */
const MINUSCULA = new Set(['de', 'del', 'la', 'las', 'los', 'el', 'y', 'en', 'a', 'con', 'por', 'para'])
const MAYUSCULA = new Set(['eds', 'cc', 'kfc', 'd1', 'ara', 'eps', 'ips', 'epm', 'etb', 'oma', 'sao', 'cda', 'atm', 'bbc', 'wom', 'h&m', 'ii', 'iii', 'iv', 'xii', 'hbo', 'tv', 'bbq', 'pse', 'une'])

/** "BOLD*FRISBY CC UNICO BARRANQUILLA COL" → "Frisby CC Unico" */
export function nombreBonito(comercio: string): string {
  let t = comercio.replace(/\s+/g, ' ').trim()
  const sinPasarela = t.replace(PASARELA, '')
  if (/[a-z]{2}/i.test(sinPasarela)) t = sinPasarela
  t = t.replace(/^(?:www\.)?(\S+)\.com(?:\.co)?\b/i, '$1')
  // Números de terminal o de tienda pegados al final ("OXXO 00231", "D1 #4411")
  t = t.replace(/[*_]+/g, ' ').replace(/\s*#?\s*\d{4,}\s*$/, '').replace(/\s+/g, ' ').trim()
  for (let i = 0; i < 3; i++) {
    const corto = t.replace(COLA, '').trim()
    if (corto.length < 3 || corto === t) break
    t = corto
  }
  // Los bancos escriben todo en mayúsculas; si viene con minúsculas se respeta
  if (t === t.toUpperCase() || t === t.toLowerCase()) {
    t = t.toLowerCase().split(' ').map((p, i) =>
      MAYUSCULA.has(p) ? p.toUpperCase() : i > 0 && MINUSCULA.has(p) ? p : p.charAt(0).toUpperCase() + p.slice(1)).join(' ')
  }
  return t.slice(0, 80) || comercio.slice(0, 80)
}

/** En estos rubros el comercio solo no dice qué se compró: "Gasolina EDS La 45" */
function nombreConRubro(nombre: string, rubro: Rubro): string {
  const dicho = (palabra: string) => plano(nombre).includes(palabra)
  if (rubro === 'gasolina' && !dicho('gasolin')) return `Gasolina ${nombre}`
  if (rubro === 'parqueadero' && !/park|parque/.test(plano(nombre))) return `Parqueadero ${nombre}`
  if (rubro === 'peaje' && !/peaje|pass/.test(plano(nombre))) return `Peaje ${nombre}`
  return nombre
}

const SIN_NOMBRE = /^(gasto|ingreso|compra|pago|transferencia|movimiento|otro|desconocido|n\/?a)?$/i
export const comercioDesconocido = (c: string | null | undefined) => SIN_NOMBRE.test((c ?? '').trim())

// ─── Gemini para los que no están en la lista ───────────────────────────────

const ESQUEMA_IA = {
  type: 'OBJECT',
  properties: {
    nombre: { type: 'STRING' },
    rubro: { type: 'STRING', enum: Object.keys(RUBROS) },
    categoria: { type: 'STRING', nullable: true },
    seguro: { type: 'BOOLEAN' },
  },
  required: ['rubro', 'seguro'],
}

async function clasificarConIA(comercio: string, categorias: string[]): Promise<{ nombre: string | null; rubro: Rubro; categoria: string | null } | null> {
  if (!iaConfigurada()) return null
  try {
    const r = await generarJSON<{ nombre?: string; rubro: string; categoria?: string | null; seguro: boolean }>({
      sistema: 'Eres experto en comercios de Colombia. Te doy el nombre de un comercio como sale en el extracto del banco (recortado, en mayúsculas, con la ciudad o códigos). '
        + 'Di qué es: rubro (gasolina para estaciones de servicio, restaurante, mercado, persona si es el nombre de alguien…). '
        + 'nombre: el mismo comercio escrito bien y corto, sin inventar nada que no esté. '
        + 'categoria: la que mejor encaje de la lista del usuario, copiada tal cual, o null si ninguna encaja. '
        + 'seguro=false y rubro "otro" si no sabes qué es: no adivines.',
      turnos: [{ role: 'user', parts: [{ text: JSON.stringify({ comercio, categoriasDelUsuario: categorias.slice(0, 40) }) }] }],
      esquema: ESQUEMA_IA, temperatura: 0, timeoutMs: 8000,
    })
    if (!r.seguro || !(r.rubro in RUBROS)) return null
    const nombre = (r.nombre ?? '').trim()
    return { nombre: nombre && nombre.length <= 80 && !comercioDesconocido(nombre) ? nombre : null, rubro: r.rubro as Rubro, categoria: r.categoria ?? null }
  } catch (e) {
    console.warn('[MovimientosCorreo] IA no pudo clasificar el comercio:', (e as Error).message)
    return null
  }
}

// ─── Todo junto ─────────────────────────────────────────────────────────────

export interface Clasificacion {
  nombre: string
  rubro: Rubro | null
  budgetCategoryId: string | null
  esHormiga: boolean
}

/** La categoría del usuario donde encaja un rubro (la más exacta primero) */
function categoriaPara(rubro: Rubro, categorias: { id: string; nombre: string }[]): string | null {
  const porNombre = new Map(categorias.map(c => [plano(c.nombre), c.id]))
  for (const n of info(rubro).categorias) { const id = porNombre.get(n); if (id) return id }
  return null
}

/** Lo que el usuario hizo la última vez con este mismo comercio */
async function loAprendido(userId: string, comercio: string) {
  if (comercioDesconocido(comercio)) return null
  const clave = plano(comercio)
  const previos = await prisma.movimientoBanco.findMany({
    where: { userId, tipo: 'gasto', estado: 'registrado', registroId: { not: null } },
    orderBy: { resueltoEn: 'desc' }, take: 300, select: { comercio: true, registroId: true },
  })
  const previo = previos.find(p => plano(p.comercio) === clave)
  if (!previo?.registroId) return null
  return prisma.impulseExpense.findFirst({ where: { id: previo.registroId, userId }, select: { nombre: true, budgetCategoryId: true, esHormiga: true } })
}

export async function clasificarGasto(userId: string, comercio: string, monto: number, opc: { conIA?: boolean } = {}): Promise<Clasificacion> {
  if (comercioDesconocido(comercio)) return { nombre: '', rubro: null, budgetCategoryId: null, esHormiga: esGastoHormiga('', monto) }

  const [aprendido, categorias] = await Promise.all([
    loAprendido(userId, comercio),
    prisma.budgetCategory.findMany({ where: { userId, tipo: 'gasto' }, select: { id: true, nombre: true } }),
  ])
  const limpio = nombreBonito(comercio)
  let rubro = rubroConocido(limpio) ?? rubroConocido(comercio)
  if (aprendido) return { nombre: aprendido.nombre, rubro, budgetCategoryId: aprendido.budgetCategoryId, esHormiga: aprendido.esHormiga }

  let nombre = limpio
  let budgetCategoryId = rubro ? categoriaPara(rubro, categorias) : null
  if (!rubro && opc.conIA !== false) {
    const ia = await clasificarConIA(limpio, categorias.map(c => c.nombre))
    if (ia) {
      rubro = ia.rubro === 'otro' ? null : ia.rubro
      if (ia.nombre) nombre = ia.nombre
      budgetCategoryId = categorias.find(c => ia.categoria && plano(c.nombre) === plano(ia.categoria))?.id
        ?? (rubro ? categoriaPara(rubro, categorias) : null)
    }
  }
  if (!budgetCategoryId) budgetCategoryId = (await sugerirCategoria(userId, nombre).catch(() => null))?.categoryId ?? null

  return {
    nombre: rubro ? nombreConRubro(nombre, rubro) : nombre,
    rubro,
    budgetCategoryId,
    esHormiga: rubro && info(rubro).nuncaHormiga ? false : esGastoHormiga(nombre, monto),
  }
}

/** La categoría que se le propone crear según el rubro guardado */
export function categoriaNuevaPara(rubro: string | null): InfoRubro['nueva'] {
  return rubro && rubro in RUBROS ? info(rubro as Rubro).nueva : null
}
