'use strict'

// P2-MIXTO-FACTURACION-SAT — Pruebas unitarias y de no-regresión para Opción D:
//   - Helper resolverFormaPagoSat (regla Anexo 20 CFDI 4.0: mayor monto + desempate)
//   - Fallback legacy en lote vía MovimientoCaja (sin N+1)
//   - Aislamiento de clasificarErrorTimbrado (409 local -> VALIDACION, nunca INCIERTO)
//   - buildInvoicePayload con MIXTO
//   - Clasificación de MIXTO en factura GLOBAL + metadata contable
//   - Regla de bloqueo > $2,000 en ventas (evaluarFacturaInicialVenta)

const { describe, it } = require('node:test')
const assert = require('node:assert/strict')

const {
  FORMA_PAGO_SAT,
  PRIORIDAD_DESEMPATE_SAT,
  precargarMovimientosMixtoLegacy,
  resolverFormaPagoSat
} = require('../src/helpers/resolverFormaPagoSat')
const {
  buildInvoicePayload,
  clasificarErrorTimbrado
} = require('../src/modules/facturacion/facturacion.controller')
const {
  clasificarVentasParaGlobal,
  construirMetadataGlobalMixto
} = require('../src/modules/facturas/facturas.controller')
const {
  evaluarFacturaInicialVenta
} = require('../src/modules/ventas/ventas.controller')

describe('resolverFormaPagoSat — ventas simples y rechazo crédito', () => {
  it('resuelve los 4 métodos simples facturables', () => {
    const casos = [
      ['EFECTIVO', '01'],
      ['TRANSFERENCIA', '03'],
      ['CREDITO', '04'],
      ['DEBITO', '28']
    ]
    for (const [metodoPago, claveEsperada] of casos) {
      const res = resolverFormaPagoSat({ metodoPago, total: 150 })
      assert.equal(res.formaPagoSat, claveEsperada)
      assert.equal(res.metodoPrincipal, metodoPago)
      assert.equal(res.criterio, 'UNICO')
      assert.equal(res.origenDesglose, 'venta')
      assert.deepEqual(res.totalesPorClave, { [claveEsperada]: 150 })
    }
  })

  it('rechaza CREDITO_CLIENTE con error de dominio local 409', () => {
    assert.throws(
      () => resolverFormaPagoSat({ metodoPago: 'CREDITO_CLIENTE', total: 500 }),
      (err) => {
        assert.equal(err.status, 409)
        assert.equal(err.codigo, 'VENTA_CREDITO_FACTURACION_NO_DISPONIBLE')
        assert.equal(err.esErrorDominioLocal, true)
        return true
      }
    )
  })
})

describe('resolverFormaPagoSat — ventas MIXTO (regla SAT mayor monto)', () => {
  it('gana efectivo (01) cuando efectivo tiene el mayor monto', () => {
    const res = resolverFormaPagoSat({
      metodoPago: 'MIXTO',
      total: 1000,
      desglosePagos: [
        { metodo: 'EFECTIVO', monto: 700, recibido: 1000 },
        { metodo: 'DEBITO', monto: 300 }
      ]
    })
    assert.equal(res.formaPagoSat, '01')
    assert.equal(res.metodoPrincipal, 'EFECTIVO')
    assert.equal(res.criterio, 'MAYOR_MONTO')
    assert.equal(res.origenDesglose, 'desglosePagos')
    assert.deepEqual(res.totalesPorClave, { '28': 300, '01': 700 })
  })

  it('gana tarjeta débito (28) aunque efectivo tenga billete recibido mayor al monto', () => {
    const res = resolverFormaPagoSat({
      metodoPago: 'MIXTO',
      total: 700,
      desglosePagos: [
        { metodo: 'EFECTIVO', monto: 200, recibido: 1000 },
        { metodo: 'DEBITO', monto: 500 }
      ]
    })
    assert.equal(res.formaPagoSat, '28')
    assert.equal(res.metodoPrincipal, 'DEBITO')
    assert.equal(res.criterio, 'MAYOR_MONTO')
    assert.deepEqual(res.totalesPorClave, { '28': 500, '01': 200 })
  })

  it('gana transferencia (03) cuando transferencia es el mayor monto', () => {
    const res = resolverFormaPagoSat({
      metodoPago: 'MIXTO',
      total: 1200,
      desglosePagos: [
        { metodo: 'EFECTIVO', monto: 200, recibido: 200 },
        { metodo: 'CREDITO', monto: 300 },
        { metodo: 'TRANSFERENCIA', monto: 700 }
      ]
    })
    assert.equal(res.formaPagoSat, '03')
    assert.equal(res.metodoPrincipal, 'TRANSFERENCIA')
    assert.equal(res.criterio, 'MAYOR_MONTO')
  })

  it('agrupa y suma múltiples líneas del mismo método antes de elegir el máximo', () => {
    const res = resolverFormaPagoSat({
      metodoPago: 'MIXTO',
      total: 1100,
      desglosePagos: [
        { metodo: 'DEBITO', monto: 300 },
        { metodo: 'DEBITO', monto: 300 },
        { metodo: 'EFECTIVO', monto: 500, recibido: 500 }
      ]
    })
    assert.equal(res.formaPagoSat, '28')
    assert.equal(res.metodoPrincipal, 'DEBITO')
    assert.equal(res.criterio, 'MAYOR_MONTO')
    assert.deepEqual(res.totalesPorClave, { '28': 600, '01': 500 })
  })

  it('empates exactos respetan prioridad determinista 03 > 28 > 04 > 01', () => {
    assert.deepEqual(PRIORIDAD_DESEMPATE_SAT, ['03', '28', '04', '01'])

    const empate03vs28 = resolverFormaPagoSat({
      metodoPago: 'MIXTO',
      total: 1000,
      desglosePagos: [
        { metodo: 'DEBITO', monto: 500 },
        { metodo: 'TRANSFERENCIA', monto: 500 }
      ]
    })
    assert.equal(empate03vs28.formaPagoSat, '03')
    assert.equal(empate03vs28.criterio, 'DESEMPATE_PRIORIDAD')

    const empate28vs04 = resolverFormaPagoSat({
      metodoPago: 'MIXTO',
      total: 1000,
      desglosePagos: [
        { metodo: 'CREDITO', monto: 500 },
        { metodo: 'DEBITO', monto: 500 }
      ]
    })
    assert.equal(empate28vs04.formaPagoSat, '28')
    assert.equal(empate28vs04.criterio, 'DESEMPATE_PRIORIDAD')

    const empate04vs01 = resolverFormaPagoSat({
      metodoPago: 'MIXTO',
      total: 1000,
      desglosePagos: [
        { metodo: 'EFECTIVO', monto: 500, recibido: 500 },
        { metodo: 'CREDITO', monto: 500 }
      ]
    })
    assert.equal(empate04vs01.formaPagoSat, '04')
    assert.equal(empate04vs01.criterio, 'DESEMPATE_PRIORIDAD')

    const empate28vs01 = resolverFormaPagoSat({
      metodoPago: 'MIXTO',
      total: 1000,
      desglosePagos: [
        { metodo: 'EFECTIVO', monto: 500, recibido: 1000 },
        { metodo: 'DEBITO', monto: 500 }
      ]
    })
    assert.equal(empate28vs01.formaPagoSat, '28')
    assert.equal(empate28vs01.criterio, 'DESEMPATE_PRIORIDAD')
  })
})

describe('resolverFormaPagoSat — lote heterogéneo (base CONJUNTA)', () => {
  it('agrega pagos de ventas simples y MIXTO en un solo lote', () => {
    const res = resolverFormaPagoSat([
      { metodoPago: 'EFECTIVO', total: 400 },
      {
        metodoPago: 'MIXTO',
        total: 600,
        desglosePagos: [
          { metodo: 'DEBITO', monto: 350 },
          { metodo: 'EFECTIVO', monto: 250, recibido: 500 }
        ]
      },
      { metodoPago: 'DEBITO', total: 400 }
    ])
    // Totales: DEBITO = 750, EFECTIVO = 650 → gana DEBITO ('28')
    assert.equal(res.formaPagoSat, '28')
    assert.equal(res.metodoPrincipal, 'DEBITO')
    assert.equal(res.criterio, 'MAYOR_MONTO')
    assert.equal(res.origenDesglose, 'mixto')
    assert.deepEqual(res.totalesPorClave, { '28': 750, '01': 650 })
  })
})

describe('precargarMovimientosMixtoLegacy — fallback en lote sin N+1', () => {
  it('no consulta la BD cuando ninguna venta MIXTO requiere fallback', async () => {
    let llamadas = 0
    const prismaMock = {
      movimientoCaja: {
        findMany: async () => {
          llamadas++
          return []
        }
      }
    }

    const mapa = await precargarMovimientosMixtoLegacy(prismaMock, 1, [
      { folio: 'V-1', metodoPago: 'EFECTIVO', total: 100 },
      {
        folio: 'V-2',
        metodoPago: 'MIXTO',
        total: 300,
        desglosePagos: [
          { metodo: 'EFECTIVO', monto: 100 },
          { metodo: 'DEBITO', monto: 200 }
        ]
      }
    ])

    assert.equal(llamadas, 0)
    assert.equal(mapa.size, 0)
  })

  it('precarga en UNA sola query IN para ventas MIXTO legacy y resuelve correctamente', async () => {
    let llamadas = 0
    let ultimoWhere = null
    const prismaMock = {
      movimientoCaja: {
        findMany: async ({ where }) => {
          llamadas++
          ultimoWhere = where
          return [
            { referencia: 'V-LEG-1', metodoPago: 'EFECTIVO', monto: '200.00' },
            { referencia: 'V-LEG-1', metodoPago: 'TRANSFERENCIA', monto: '800.00' }
          ]
        }
      }
    }

    const ventaLegacyOk = { folio: 'V-LEG-1', metodoPago: 'MIXTO', total: 1000, desglosePagos: null }
    const ventaLegacySinMovs = { folio: 'V-LEG-2', metodoPago: 'MIXTO', total: 500, desglosePagos: [] }

    const mapa = await precargarMovimientosMixtoLegacy(prismaMock, 7, [ventaLegacyOk, ventaLegacySinMovs])
    assert.equal(llamadas, 1)
    assert.equal(ultimoWhere.empresaId, 7)
    assert.equal(ultimoWhere.tipo, 'VENTA')
    assert.deepEqual(ultimoWhere.referencia, { in: ['V-LEG-1', 'V-LEG-2'] })

    const resOk = resolverFormaPagoSat(ventaLegacyOk, { movimientosPorFolio: mapa })
    assert.equal(resOk.formaPagoSat, '03')
    assert.equal(resOk.origenDesglose, 'movimientoCaja')
    assert.deepEqual(resOk.totalesPorClave, { '03': 800, '01': 200 })

    // Legacy sin desglose ni movimientos -> error de dominio local que NO se clasifica como INCIERTO
    let errorCapturado = null
    try {
      resolverFormaPagoSat(ventaLegacySinMovs, { movimientosPorFolio: mapa })
    } catch (err) {
      errorCapturado = err
    }
    assert.ok(errorCapturado)
    assert.equal(errorCapturado.status, 409)
    assert.equal(errorCapturado.codigo, 'MIXTO_SIN_DESGLOSE_FACTURABLE')
    assert.equal(errorCapturado.esErrorDominioLocal, true)
    assert.equal(clasificarErrorTimbrado(errorCapturado), 'VALIDACION')
  })
})

describe('No-regresión: buildInvoicePayload y clasificarErrorTimbrado', () => {
  it('buildInvoicePayload acepta venta MIXTO y coloca payment_form SAT de mayor monto', () => {
    const payload = buildInvoicePayload({
      rfc: 'XAXX010101000',
      razonSocial: 'PUBLICO EN GENERAL',
      regimenFiscal: '616',
      codigoPostal: '98600',
      usoCfdi: 'S01',
      email: 'cliente@test.com',
      metodoPago: 'MIXTO',
      desglosePagos: [
        { metodo: 'EFECTIVO', monto: 200, recibido: 500 },
        { metodo: 'DEBITO', monto: 380 }
      ],
      detalles: [
        { cantidad: 1, precioUnitario: 580, descuento: 0, Producto: { nombre: 'Martillo', claveSat: '27111600', unidadSat: 'H87', tipo: 'PRODUCTO' } }
      ],
      datosEmisor: { cp: '98600' },
      descuento: 0,
      totalVenta: 580,
      lugarExpedicion: '98600'
    })
    assert.equal(payload.payment_form, '28')
    assert.equal(payload.payment_method, 'PUE')
  })

  it('clasificarErrorTimbrado mantiene 409 de Facturapi como INCIERTO pero 409 local como VALIDACION', () => {
    const errFacturapi409 = Object.assign(new Error('Idempotency conflict'), { status: 409 })
    assert.equal(clasificarErrorTimbrado(errFacturapi409), 'INCIERTO')

    const errLocal409 = Object.assign(new Error('Error dominio'), { status: 409, esErrorDominioLocal: true })
    assert.equal(clasificarErrorTimbrado(errLocal409), 'VALIDACION')
  })
})

describe('Factura GLOBAL con ventas MIXTO', () => {
  it('clasifica cada venta MIXTO exactamente en la global de su método principal y separa irrecuperables', () => {
    const ventasCandidatas = [
      { id: 1, folio: 'V-1', metodoPago: 'DEBITO', total: 200 },
      {
        id: 2, folio: 'V-2', metodoPago: 'MIXTO', total: 700,
        desglosePagos: [{ metodo: 'DEBITO', monto: 500 }, { metodo: 'EFECTIVO', monto: 200, recibido: 500 }]
      },
      {
        id: 3, folio: 'V-3', metodoPago: 'MIXTO', total: 600,
        desglosePagos: [{ metodo: 'EFECTIVO', monto: 400, recibido: 500 }, { metodo: 'DEBITO', monto: 200 }]
      },
      { id: 4, folio: 'V-4', metodoPago: 'MIXTO', total: 300, desglosePagos: null }
    ]

    const resDebito = clasificarVentasParaGlobal(ventasCandidatas, 'DEBITO', new Map())
    assert.deepEqual(resDebito.incluidas.map(v => v.id), [1, 2])
    assert.deepEqual(resDebito.mixtoIncluidas.map(v => v.id), [2])
    assert.deepEqual(resDebito.mixtoIrrecuperables.map(v => v.id), [4])

    const resEfectivo = clasificarVentasParaGlobal(ventasCandidatas, 'EFECTIVO', new Map())
    assert.deepEqual(resEfectivo.incluidas.map(v => v.id), [3])
    assert.deepEqual(resEfectivo.mixtoIncluidas.map(v => v.id), [3])
    assert.deepEqual(resEfectivo.mixtoIrrecuperables.map(v => v.id), [4])

    const metaDebito = construirMetadataGlobalMixto(resDebito.incluidas, resDebito.resolucionesPorVentaId, 'DEBITO')
    assert.equal(metaDebito.formaPagoSat, FORMA_PAGO_SAT.DEBITO)
    assert.equal(metaDebito.mixtoIncluidas.count, 1)
    assert.equal(metaDebito.mixtoIncluidas.total, 700)
    assert.deepEqual(metaDebito.mixtoIncluidas.desglosePorClaveSat, { '28': 500, '01': 200 })
  })
})

describe('Regla de bloqueo > $2,000 en ventas MIXTO (evaluarFacturaInicialVenta)', () => {
  it('$3,000 con $2,800 transferencia + $200 efectivo -> forma SAT 03 -> DISPONIBLE', () => {
    const res = evaluarFacturaInicialVenta({
      metodoPago: 'MIXTO',
      totalEsperado: 3000,
      desglosePagos: [
        { metodo: 'TRANSFERENCIA', monto: 2800 },
        { metodo: 'EFECTIVO', monto: 200, recibido: 500 }
      ]
    })
    assert.equal(res.facturaEstado, 'DISPONIBLE')
  })

  it('$3,000 con $1,800 efectivo + $1,200 débito -> forma SAT 01 -> BLOQUEADA', () => {
    const res = evaluarFacturaInicialVenta({
      metodoPago: 'MIXTO',
      totalEsperado: 3000,
      desglosePagos: [
        { metodo: 'EFECTIVO', monto: 1800, recibido: 2000 },
        { metodo: 'DEBITO', monto: 1200 }
      ]
    })
    assert.equal(res.facturaEstado, 'BLOQUEADA')
  })

  it('$3,000 con empate $1,500 efectivo + $1,500 débito -> desempate SAT 28 -> DISPONIBLE', () => {
    const res = evaluarFacturaInicialVenta({
      metodoPago: 'MIXTO',
      totalEsperado: 3000,
      desglosePagos: [
        { metodo: 'EFECTIVO', monto: 1500, recibido: 2000 },
        { metodo: 'DEBITO', monto: 1500 }
      ]
    })
    assert.equal(res.facturaEstado, 'DISPONIBLE')
  })

  it('$1,900 con $1,500 efectivo + $400 débito -> total <= $2,000 -> DISPONIBLE', () => {
    const res = evaluarFacturaInicialVenta({
      metodoPago: 'MIXTO',
      totalEsperado: 1900,
      desglosePagos: [
        { metodo: 'EFECTIVO', monto: 1500, recibido: 2000 },
        { metodo: 'DEBITO', monto: 400 }
      ]
    })
    assert.equal(res.facturaEstado, 'DISPONIBLE')
  })
})
