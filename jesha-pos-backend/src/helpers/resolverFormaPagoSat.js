// ════════════════════════════════════════════════════════════════════
//  RESOLVER FORMA DE PAGO SAT (CFDI 4.0 — Anexo 20)
//  src/helpers/resolverFormaPagoSat.js
//
//  Regla oficial SAT (Guía de llenado CFDI 4.0):
//  - En PUE solo existe una clave FormaPago.
//  - Cuando una operación se liquida con más de una forma de pago
//    (venta MIXTO o lote CONJUNTA), se declara la forma de pago con
//    la que se cubrió el MAYOR MONTO.
//  - En caso de empate exacto, prioridad determinista:
//      TRANSFERENCIA ('03') > DEBITO ('28') > CREDITO ('04') > EFECTIVO ('01')
//  - Para efectivo en desglosePagos se lee ESTRICTAMENTE `monto`
//    (neto aplicado), NUNCA `recibido` (billete entregado / cambio).
// ════════════════════════════════════════════════════════════════════

const FORMA_PAGO_SAT = Object.freeze({
  EFECTIVO:      '01',
  TRANSFERENCIA: '03',
  CREDITO:       '04',
  DEBITO:        '28'
})

const SAT_A_METODO = Object.freeze({
  '01': 'EFECTIVO',
  '03': 'TRANSFERENCIA',
  '04': 'CREDITO',
  '28': 'DEBITO'
})

const PRIORIDAD_DESEMPATE_SAT = Object.freeze(['03', '28', '04', '01'])

function crearErrorFormaPago(codigo, mensaje, status = 409) {
  const err = new Error(mensaje)
  err.status = status
  err.codigo = codigo
  err.esErrorDominioLocal = true
  err.expose = true
  return err
}

function parsearCentavosPositivos(valor) {
  if (valor == null) return null
  let num
  if (typeof valor === 'number') {
    num = valor
  } else if (typeof valor === 'string') {
    const trimmed = valor.trim()
    if (!trimmed) return null
    num = Number(trimmed)
  } else {
    try { num = Number(String(valor)) } catch { return null }
  }
  if (!Number.isFinite(num) || num <= 0) return null
  const centavos = Math.round(num * 100)
  return centavos > 0 ? centavos : null
}

/**
 * Extrae y valida líneas de `desglosePagos` de una venta MIXTO.
 * Lee estrictamente `pago.monto` (NUNCA `pago.recibido`).
 * Si encuentra `CREDITO_CLIENTE` dentro del desglose, lanza error de dominio.
 * Si el arreglo es nulo, vacío o malformado, devuelve `null` para permitir fallback.
 */
function extraerDesgloseValido(desglosePagos) {
  if (!Array.isArray(desglosePagos) || desglosePagos.length === 0) return null

  const lineas = []
  for (const pago of desglosePagos) {
    if (!pago || typeof pago !== 'object') return null
    const metodo = typeof pago.metodo === 'string' ? pago.metodo.trim().toUpperCase() : ''
    if (metodo === 'CREDITO_CLIENTE') {
      throw crearErrorFormaPago(
        'VENTA_CREDITO_FACTURACION_NO_DISPONIBLE',
        'La facturación de ventas con componente a crédito no está disponible en línea.',
        409
      )
    }
    const claveSat = FORMA_PAGO_SAT[metodo]
    if (!claveSat) return null
    const centavos = parsearCentavosPositivos(pago.monto)
    if (centavos == null) return null
    lineas.push({ metodo, claveSat, centavos })
  }

  return lineas.length > 0 ? lineas : null
}

/**
 * Extrae líneas válidas desde registros de MovimientoCaja (tipo VENTA).
 */
function extraerMovimientosValidos(movimientos) {
  if (!Array.isArray(movimientos) || movimientos.length === 0) return null

  const lineas = []
  for (const mov of movimientos) {
    if (!mov || typeof mov !== 'object') continue
    const metodo = typeof mov.metodoPago === 'string' ? mov.metodoPago.trim().toUpperCase() : ''
    const claveSat = FORMA_PAGO_SAT[metodo]
    if (!claveSat) continue
    const centavos = parsearCentavosPositivos(mov.monto)
    if (centavos == null) continue
    lineas.push({ metodo, claveSat, centavos })
  }

  return lineas.length > 0 ? lineas : null
}

function obtenerMovimientosDeFolio(movimientosPorFolio, folio) {
  if (!movimientosPorFolio || !folio) return null
  if (movimientosPorFolio instanceof Map) {
    return movimientosPorFolio.get(folio) || null
  }
  return movimientosPorFolio[folio] || null
}

/**
 * Indica si una venta MIXTO necesita fallback a MovimientoCaja porque
 * su desglosePagos está ausente, vacío o malformado.
 */
function necesitaFallbackMovimientos(venta) {
  if (!venta || venta.metodoPago !== 'MIXTO') return false
  try {
    return extraerDesgloseValido(venta.desglosePagos) === null
  } catch {
    return false
  }
}

/**
 * Precarga en UNA sola consulta (`IN`) los movimientos de caja `tipo = 'VENTA'`
 * únicamente para ventas MIXTO legacy sin `desglosePagos` válido.
 * Si ninguna venta requiere fallback, no ejecuta ninguna consulta a BD.
 */
async function precargarMovimientosMixtoLegacy(prismaClient, empresaId, ventasInput) {
  const ventas = Array.isArray(ventasInput) ? ventasInput : (ventasInput ? [ventasInput] : [])
  const folios = [
    ...new Set(
      ventas
        .filter(v => necesitaFallbackMovimientos(v) && typeof v.folio === 'string' && v.folio.trim() !== '')
        .map(v => v.folio)
    )
  ]

  const mapa = new Map()
  if (folios.length === 0) return mapa

  const movimientos = await prismaClient.movimientoCaja.findMany({
    where: {
      empresaId,
      tipo: 'VENTA',
      referencia: { in: folios }
    },
    select: {
      referencia: true,
      metodoPago: true,
      monto: true
    }
  })

  for (const mov of movimientos) {
    if (!mov.referencia) continue
    if (!mapa.has(mov.referencia)) mapa.set(mov.referencia, [])
    mapa.get(mov.referencia).push(mov)
  }

  return mapa
}

/**
 * Resuelve la FormaPago SAT (CFDI 4.0) para una venta individual o un lote de ventas.
 *
 * @param {object|object[]} ventasInput - Una venta o arreglo de ventas con { metodoPago, total, desglosePagos?, folio? }
 * @param {object} [options]
 * @param {Map|Record<string, Array>} [options.movimientosPorFolio] - Respaldo precargado de MovimientoCaja para MIXTO legacy
 * @returns {{
 *   formaPagoSat: string,
 *   metodoPrincipal: string,
 *   criterio: 'UNICO' | 'MAYOR_MONTO' | 'DESEMPATE_PRIORIDAD',
 *   totalesPorClave: Record<string, number>,
 *   origenDesglose: 'venta' | 'desglosePagos' | 'movimientoCaja' | 'mixto'
 * }}
 */
function resolverFormaPagoSat(ventasInput, options = {}) {
  const ventas = Array.isArray(ventasInput) ? ventasInput : (ventasInput ? [ventasInput] : [])
  if (ventas.length === 0) {
    throw crearErrorFormaPago(
      'VENTAS_REQUERIDAS',
      'Se requiere al menos una venta para resolver la forma de pago SAT.',
      400
    )
  }

  const { movimientosPorFolio } = options
  const totalesCentavos = {}
  const origenes = new Set()

  const acumular = (claveSat, centavos) => {
    totalesCentavos[claveSat] = (totalesCentavos[claveSat] || 0) + centavos
  }

  for (const venta of ventas) {
    if (!venta || typeof venta !== 'object') {
      throw crearErrorFormaPago('VENTA_INVALIDA', 'Registro de venta inválido para resolver forma de pago.', 400)
    }

    const metodo = typeof venta.metodoPago === 'string' ? venta.metodoPago.trim().toUpperCase() : ''

    if (metodo === 'CREDITO_CLIENTE') {
      throw crearErrorFormaPago(
        'VENTA_CREDITO_FACTURACION_NO_DISPONIBLE',
        'La facturación de ventas a crédito no está disponible en línea. Solicita tu factura directamente en sucursal.',
        409
      )
    }

    if (metodo === 'MIXTO') {
      const lineasDesglose = extraerDesgloseValido(venta.desglosePagos)
      if (lineasDesglose) {
        for (const linea of lineasDesglose) {
          acumular(linea.claveSat, linea.centavos)
        }
        origenes.add('desglosePagos')
        continue
      }

      const movs = obtenerMovimientosDeFolio(movimientosPorFolio, venta.folio)
      const lineasMovs = extraerMovimientosValidos(movs)
      if (lineasMovs) {
        for (const linea of lineasMovs) {
          acumular(linea.claveSat, linea.centavos)
        }
        origenes.add('movimientoCaja')
        continue
      }

      throw crearErrorFormaPago(
        'MIXTO_SIN_DESGLOSE_FACTURABLE',
        `La venta ${venta.folio || venta.id || ''} tiene pago mixto sin desglose válido ni respaldo en movimientos de caja.`.trim(),
        409
      )
    }

    const claveSat = FORMA_PAGO_SAT[metodo]
    if (!claveSat) {
      throw crearErrorFormaPago(
        'METODO_PAGO_NO_FACTURABLE',
        `El método de pago ${metodo || 'desconocido'} no es facturable.`,
        409
      )
    }

    const centavosTotal = parsearCentavosPositivos(venta.total)
    if (centavosTotal == null) {
      if (ventas.length === 1 && venta.total == null) {
        return {
          formaPagoSat: claveSat,
          metodoPrincipal: SAT_A_METODO[claveSat],
          criterio: 'UNICO',
          totalesPorClave: {},
          origenDesglose: 'venta'
        }
      }
      throw crearErrorFormaPago(
        'VENTA_TOTAL_INVALIDO',
        `El total de la venta ${venta.folio || venta.id || ''} es inválido para determinar la forma de pago SAT.`.trim(),
        400
      )
    }

    acumular(claveSat, centavosTotal)
    origenes.add('venta')
  }

  const clavesConMonto = Object.keys(totalesCentavos).filter(k => totalesCentavos[k] > 0)
  if (clavesConMonto.length === 0) {
    throw crearErrorFormaPago(
      'MIXTO_SIN_DESGLOSE_FACTURABLE',
      'No se encontraron montos válidos para determinar la forma de pago SAT.',
      409
    )
  }

  let maxCentavos = 0
  for (const clave of clavesConMonto) {
    if (totalesCentavos[clave] > maxCentavos) {
      maxCentavos = totalesCentavos[clave]
    }
  }

  const empatadas = clavesConMonto.filter(k => totalesCentavos[k] === maxCentavos)
  const formaPagoSat = empatadas.length === 1
    ? empatadas[0]
    : PRIORIDAD_DESEMPATE_SAT.find(clave => empatadas.includes(clave))

  const criterio = clavesConMonto.length === 1
    ? 'UNICO'
    : empatadas.length > 1
      ? 'DESEMPATE_PRIORIDAD'
      : 'MAYOR_MONTO'

  const totalesPorClave = {}
  for (const clave of PRIORIDAD_DESEMPATE_SAT) {
    if (totalesCentavos[clave] > 0) {
      totalesPorClave[clave] = parseFloat((totalesCentavos[clave] / 100).toFixed(2))
    }
  }

  const origenDesglose = origenes.size === 1 ? [...origenes][0] : 'mixto'

  return {
    formaPagoSat,
    metodoPrincipal: SAT_A_METODO[formaPagoSat],
    criterio,
    totalesPorClave,
    origenDesglose
  }
}

module.exports = {
  FORMA_PAGO_SAT,
  SAT_A_METODO,
  PRIORIDAD_DESEMPATE_SAT,
  crearErrorFormaPago,
  extraerDesgloseValido,
  necesitaFallbackMovimientos,
  precargarMovimientosMixtoLegacy,
  resolverFormaPagoSat
}
