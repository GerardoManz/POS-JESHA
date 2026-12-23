'use strict'

// P2-CONTEO-INVENTARIO — Pruebas unitarias de reglas de negocio, seguridad,
// conteo ciego, candados anti-barcode/granel y progreso sin NaN.

const { describe, it } = require('node:test')
const assert = require('node:assert/strict')

const {
  esAdminConteo,
  puedeOperarConteo,
  puedeEditarCampoOpcional,
  calcularPrecioBaseYMargen,
  evaluarPrecioVentaConteo,
  normalizarCantidadConteo,
  sanitizarProductoParaRol,
  calcularProgresoConteo,
  calcularResumenEconomico,
  capturarConteoConDeps,
  cerrarConteoConDeps
} = require('../src/modules/inventario/conteos.controller')

describe('P2 Conteo de Inventario — Roles y Cero Fuga de Costos', () => {
  it('clasifica correctamente roles Admin vs Operativos', () => {
    assert.equal(esAdminConteo('SUPERADMIN'), true)
    assert.equal(esAdminConteo('ADMIN_SUCURSAL'), true)
    assert.equal(esAdminConteo('PLATFORM_ADMIN'), true)
    assert.equal(esAdminConteo('EMPLEADO'), false)
    assert.equal(esAdminConteo('PRECIOS'), false)

    assert.equal(puedeOperarConteo('EMPLEADO'), true)
    assert.equal(puedeOperarConteo('PRECIOS'), true)
    assert.equal(puedeOperarConteo('SUPERADMIN'), true)
    assert.equal(puedeOperarConteo('OTRO'), false)
  })

  it('nunca expone costo, costoPromedio ni margen en sanitizarProductoParaRol', () => {
    const productoConCostos = {
      id: 1,
      nombre: 'Martillo',
      codigoInterno: 'M-1',
      codigoBarras: '7501234567890',
      imagenUrl: null,
      esGranel: false,
      unidadVenta: 'PZA',
      categoriaId: 5,
      costo: 50,
      costoPromedio: 48,
      margen: 35,
      costoSinIvaProveedor: 42,
      Categoria: { id: 5, nombre: 'Herramientas', departamentoId: 1, Departamento: { id: 1, nombre: 'Ferretería' } }
    }

    const resEmpleado = sanitizarProductoParaRol(productoConCostos, 10, null, { rol: 'EMPLEADO', conteoCiego: false })
    assert.equal('costo' in resEmpleado, false)
    assert.equal('costoPromedio' in resEmpleado, false)
    assert.equal('margen' in resEmpleado, false)
    assert.equal('costoSinIvaProveedor' in resEmpleado, false)
    assert.equal(resEmpleado.stockActual, 10)
  })

  it('conteoCiego = true oculta stockActual, stockSistemaAlContar y diferencia a operativos pero no a Admins', () => {
    const prod = { id: 2, nombre: 'Clavo', codigoInterno: 'C-2', codigoBarras: null, imagenUrl: null, esGranel: true, unidadVenta: 'KG', categoriaId: 1, Categoria: null }
    const det = { id: 9, estado: 'CONTADO', stockContado: 12.5, stockSistemaAlContar: 10, diferencia: 2.5, contadoPorId: 3, contadoEn: new Date() }

    const op = sanitizarProductoParaRol(prod, 10, det, { rol: 'EMPLEADO', conteoCiego: true })
    assert.equal(op.stockActual, null)
    assert.equal(op.conteo.stockContado, 12.5)
    assert.equal(op.conteo.stockSistemaAlContar, null)
    assert.equal(op.conteo.diferencia, null)

    const precios = sanitizarProductoParaRol(prod, 10, det, { rol: 'PRECIOS', conteoCiego: true })
    assert.equal(precios.stockActual, null)
    assert.equal(precios.conteo.diferencia, null)

    const admin = sanitizarProductoParaRol(prod, 10, det, { rol: 'ADMIN_SUCURSAL', conteoCiego: true })
    assert.equal(admin.stockActual, 10)
    assert.equal(admin.conteo.stockSistemaAlContar, 10)
    assert.equal(admin.conteo.diferencia, 2.5)
  })
})

describe('P2 Conteo de Inventario — Candado Anti-Barcode y Granel', () => {
  it('rechaza cantidades negativas, NaN o >= 100000 (anti-barcode)', () => {
    assert.throws(() => normalizarCantidadConteo(-1, false), /mayor o igual a 0/)
    assert.throws(() => normalizarCantidadConteo('abc', false), /mayor o igual a 0/)
    assert.throws(() => normalizarCantidadConteo(7501234567890, false), /100,000/)
    assert.throws(() => normalizarCantidadConteo(100000, true), /100,000/)
  })

  it('rechaza decimales cuando esGranel = false y normaliza a 3 decimales cuando esGranel = true', () => {
    assert.throws(() => normalizarCantidadConteo(2.5, false), /no es a granel/)
    assert.equal(normalizarCantidadConteo(15, false), 15)
    assert.equal(normalizarCantidadConteo(0, false), 0)
    assert.equal(normalizarCantidadConteo(2.3456, true), 2.346)
    assert.equal(normalizarCantidadConteo('1.25', true), 1.25)
  })
})

describe('P2 Conteo de Inventario — Progreso y Empresa Nueva (0 productos)', () => {
  it('devuelve progresoPct = 0 sin NaN cuando totalElegibles = 0', () => {
    const res = calcularProgresoConteo({
      totalElegibles: 0,
      contados: 0,
      pendientesConStock: 0,
      conDiferencia: 0,
      aplicados: 0
    })
    assert.equal(res.totalElegibles, 0)
    assert.equal(res.pendientes, 0)
    assert.equal(res.progresoPct, 0)
    assert.equal(Number.isNaN(res.progresoPct), false)
  })

  it('calcula correctamente pendientes y porcentaje con ~5,200 productos', () => {
    const res = calcularProgresoConteo({
      totalElegibles: 5200,
      contados: 1300,
      pendientesConStock: 2100,
      conDiferencia: 45,
      aplicados: 10
    })
    assert.equal(res.pendientes, 3900)
    assert.equal(res.progresoPct, 25)
  })
})

describe('P2 Conteo de Inventario — Campos Opcionales, Permisos Opción B y Precio Venta', () => {
  it('matriz Opción B Unificada: Admin siempre, PRECIOS siempre precioVenta, EMPLEADO solo con switch activo', () => {
    // Admin siempre
    assert.equal(puedeEditarCampoOpcional('SUPERADMIN', 'codigoInterno', false), true)
    assert.equal(puedeEditarCampoOpcional('ADMIN_SUCURSAL', 'precioVenta', false), true)
    assert.equal(puedeEditarCampoOpcional('PLATFORM_ADMIN', 'stockMinimoAlerta', false), true)

    // PRECIOS: siempre precioVenta, demás solo con permitirReacomodo = true
    assert.equal(puedeEditarCampoOpcional('PRECIOS', 'precioVenta', false), true)
    assert.equal(puedeEditarCampoOpcional('PRECIOS', 'codigoInterno', false), false)
    assert.equal(puedeEditarCampoOpcional('PRECIOS', 'stockMinimoAlerta', false), false)
    assert.equal(puedeEditarCampoOpcional('PRECIOS', 'codigoInterno', true), true)
    assert.equal(puedeEditarCampoOpcional('PRECIOS', 'categoriaId', true), true)

    // EMPLEADO: bloqueado con switch apagado, habilitado con switch encendido
    assert.equal(puedeEditarCampoOpcional('EMPLEADO', 'precioVenta', false), false)
    assert.equal(puedeEditarCampoOpcional('EMPLEADO', 'codigoBarras', false), false)
    assert.equal(puedeEditarCampoOpcional('EMPLEADO', 'precioVenta', true), true)
    assert.equal(puedeEditarCampoOpcional('EMPLEADO', 'stockMinimoAlerta', true), true)
  })

  it('calcula precioBase sin IVA (16%) y margen igual que productos.controller.js', () => {
    const res = calcularPrecioBaseYMargen(116, 58)
    assert.equal(res.precioVenta, 116)
    assert.equal(res.precioBase, 100)
    assert.equal(res.margen, 100)
  })

  it('candado anti-pérdida bloquea a EMPLEADO/PRECIOS bajo costo SIN revelar el costo, pero permite a Admin', () => {
    assert.throws(
      () => evaluarPrecioVentaConteo(40, { rol: 'EMPLEADO', costoActual: 55 }),
      (err) => {
        assert.equal(err.status, 400)
        assert.equal(err.codigo, 'PRECIO_FUERA_DE_RANGO')
        assert.equal(err.campo, 'precioVenta')
        assert.equal(err.message.includes('55'), false, 'nunca debe revelar el costo al operativo')
        return true
      }
    )

    assert.throws(
      () => evaluarPrecioVentaConteo(40, { rol: 'PRECIOS', costoActual: 55 }),
      (err) => err.codigo === 'PRECIO_FUERA_DE_RANGO' && !err.message.includes('55')
    )

    // Admin sí puede autorizar precio menor al costo
    const resAdmin = evaluarPrecioVentaConteo(40, { rol: 'ADMIN_SUCURSAL', costoActual: 55 })
    assert.equal(resAdmin.precioVenta, 40)
    assert.equal(resAdmin.precioBase, 34.48)
  })

  it('sanitizarProductoParaRol expone stockMinimoAlerta y precioVenta sin filtrar costos', () => {
    const prod = {
      id: 10, nombre: 'Reflector', codigoInterno: 'R-10', codigoBarras: null,
      imagenUrl: null, esGranel: false, unidadVenta: 'PZA', precioVenta: 299.5,
      costo: 120, costoPromedio: 118, margen: 150, categoriaId: 3, Categoria: null
    }
    const res = sanitizarProductoParaRol(prod, { stockActual: 12, stockMinimoAlerta: 4 }, null, { rol: 'EMPLEADO', conteoCiego: true })
    assert.equal(res.precioVenta, 299.5)
    assert.equal(res.stockMinimoAlerta, 4)
    assert.equal(res.stockActual, null)
    assert.equal('costo' in res, false)
    assert.equal('margen' in res, false)
  })
})

describe('P2 Conteo de Inventario — Cierre de Conteo con Contraseña en Incompleto', () => {
  function crearMockEnv({ pendientes = 0, detallesPendientes = [], passwordHash = '$2a$10$hashvalido' } = {}) {
    let estadoConteo = 'EN_CURSO'
    let auditoriaRegistrada = null
    let detallesAplicados = 0

    const tx = {
      $queryRaw: async (strings) => {
        const sql = Array.isArray(strings) ? strings.join(' ') : String(strings)
        if (sql.includes('ConteoInventarioDetalle')) return detallesPendientes
        if (sql.includes('InventarioSucursal')) return [{ stockActual: 10 }]
        return []
      },
      inventarioSucursal: {
        upsert: async () => ({})
      },
      movimientoInventario: {
        create: async () => ({})
      },
      conteoInventarioDetalle: {
        update: async () => { detallesAplicados++; return {} }
      },
      conteoInventario: {
        update: async ({ data }) => {
          estadoConteo = data.estado
          return { id: 1, folio: 'CNT-20261219-0001', estado: data.estado, cerradoPorId: data.cerradoPorId, cerradoEn: data.cerradoEn }
        }
      }
    }

    const db = {
      conteoInventario: {
        findFirst: async () => ({ id: 1, empresaId: 1, sucursalId: 1, folio: 'CNT-20261219-0001', estado: estadoConteo })
      },
      $queryRaw: async () => [{
        totalElegibles: 100,
        contados: 100 - pendientes,
        pendientesConStock: pendientes,
        conDiferencia: detallesPendientes.length,
        aplicados: 0
      }],
      usuario: {
        findUnique: async () => ({ id: 7, activo: true, passwordHash })
      },
      $transaction: async (fn) => fn(tx),
      auditoria: {
        create: async ({ data }) => { auditoriaRegistrada = data; return data }
      }
    }

    const req = (body = {}) => ({
      params: { id: '1' },
      body,
      ip: '127.0.0.1',
      usuario: { id: 7, rol: 'SUPERADMIN', empresaId: 1 },
      context: {
        version: 1,
        kind: 'TENANT',
        actor: { id: 7, rol: 'SUPERADMIN', activo: true },
        tenant: { empresaId: 1 },
        branch: { mode: 'SELECTED', sucursalId: 1 }
      }
    })

    const res = () => {
      const out = { statusCode: 200, body: null }
      out.status = (code) => { out.statusCode = code; return out }
      out.json = (payload) => { out.body = payload; return out }
      return out
    }

    return {
      db,
      req,
      res,
      getEstado: () => estadoConteo,
      getAuditoria: () => auditoriaRegistrada,
      getDetallesAplicados: () => detallesAplicados
    }
  }

  it('cierre con pendientes > 0 sin password responde 400 PASSWORD_REQUERIDA_CONTEO_INCOMPLETO', async () => {
    const env = crearMockEnv({ pendientes: 25 })
    const r = env.res()
    await cerrarConteoConDeps(env.req({}), r, { db: env.db, comparePassword: async () => true })
    assert.equal(r.statusCode, 400)
    assert.equal(r.body.codigo, 'PASSWORD_REQUERIDA_CONTEO_INCOMPLETO')
    assert.equal(env.getEstado(), 'EN_CURSO')
  })

  it('cierre con pendientes > 0 y password incorrecta responde 401 PASSWORD_INCORRECTA y deja sesión EN_CURSO', async () => {
    const env = crearMockEnv({ pendientes: 12 })
    const r = env.res()
    await cerrarConteoConDeps(env.req({ password: 'mal-password' }), r, { db: env.db, comparePassword: async () => false })
    assert.equal(r.statusCode, 401)
    assert.equal(r.body.codigo, 'PASSWORD_INCORRECTA')
    assert.equal(env.getEstado(), 'EN_CURSO')
  })

  it('cierre con pendientes > 0 y password válida responde 200, aplica pendientes y registra parcial: true en Auditoria', async () => {
    const env = crearMockEnv({
      pendientes: 10,
      detallesPendientes: [{ id: 50, productoId: 9, stockSistemaAlContar: 10, stockContado: 13, diferencia: 3, estado: 'CONTADO' }]
    })
    const r = env.res()
    await cerrarConteoConDeps(env.req({ password: 'clave-real-ok', aplicarPendientes: true }), r, { db: env.db, comparePassword: async (p) => p === 'clave-real-ok' })
    assert.equal(r.statusCode, 200)
    assert.equal(r.body.success, true)
    assert.equal(r.body.parcial, true)
    assert.equal(r.body.pendientesAlCerrar, 10)
    assert.equal(r.body.aplicadosEnCierre, 1)
    assert.equal(env.getEstado(), 'CERRADO')
    assert.equal(env.getDetallesAplicados(), 1)
    assert.equal(env.getAuditoria()?.accion, 'CONTEO_CERRAR')
    assert.equal(env.getAuditoria()?.valorDespues?.parcial, true)
    assert.equal(env.getAuditoria()?.valorDespues?.pendientesAlCerrar, 10)
    assert.equal(env.getAuditoria()?.valorDespues?.aplicadosEnCierre, 1)
  })

  it('cierre con pendientes === 0 permite cerrar sin password y responde 200', async () => {
    const env = crearMockEnv({ pendientes: 0 })
    const r = env.res()
    await cerrarConteoConDeps(env.req({}), r, { db: env.db, comparePassword: async () => { throw new Error('no debe pedir password') } })
    assert.equal(r.statusCode, 200)
    assert.equal(r.body.success, true)
    assert.equal(r.body.parcial, false)
    assert.equal(env.getEstado(), 'CERRADO')
    assert.equal(env.getAuditoria()?.valorDespues?.parcial, false)
  })
})

describe('P2 Conteo de Inventario — Doble Unidad, Empaques y Granel en Captura', () => {
  function crearMockCaptura({
    rol = 'SUPERADMIN',
    permitirReacomodo = false,
    producto = {}
  } = {}) {
    const prodBase = {
      id: 42,
      nombre: 'Tornillo 1/4',
      esGranel: false,
      unidadVenta: 'PZA',
      unidadCompra: null,
      factorConversion: null,
      codigoInterno: 'T-01',
      codigoBarras: null,
      precioVenta: 2.5,
      precioBase: 2.16,
      costo: 1.1,
      margen: 127.27,
      categoriaId: 5,
      InventarioSucursal: [{ stockMinimoAlerta: 10 }],
      ...producto
    }

    let prodUpdateData = null
    let detalleGuardado = null
    let auditoriaGuardada = null

    const tx = {
      producto: {
        findFirst: async () => null,
        update: async ({ data }) => { prodUpdateData = data; return { ...prodBase, ...data } }
      },
      inventarioSucursal: { upsert: async () => ({}) },
      auditoria: { create: async ({ data }) => { auditoriaGuardada = data; return data } },
      $queryRaw: async (strings) => {
        const sql = Array.isArray(strings) ? strings.join(' ') : String(strings)
        if (sql.includes('InventarioSucursal')) return [{ stockActual: 50 }]
        if (sql.includes('ConteoInventarioDetalle')) return []
        return []
      },
      conteoInventarioDetalle: {
        create: async ({ data }) => {
          detalleGuardado = { id: 99, ...data, contadoEn: new Date() }
          return detalleGuardado
        },
        update: async ({ data }) => {
          detalleGuardado = { id: 99, ...data, contadoEn: new Date() }
          return detalleGuardado
        }
      },
      movimientoInventario: { create: async () => ({}) }
    }

    const db = {
      conteoInventario: {
        findFirst: async () => ({
          id: 1, empresaId: 1, sucursalId: 1, folio: 'CNT-20261219-0001',
          estado: 'EN_CURSO', permitirReacomodo, conteoCiego: false
        })
      },
      producto: { findFirst: async () => prodBase },
      $transaction: async (fn) => fn(tx),
      $queryRaw: async () => [{ totalElegibles: 10, contados: 1, pendientesConStock: 5, conDiferencia: 1, aplicados: 0 }]
    }

    const branchMode = (rol === 'ADMIN_SUCURSAL' || rol === 'EMPLEADO') ? 'FIXED' : 'SELECTED'
    const req = (body) => ({
      params: { id: '1' },
      body: { productoId: 42, ...body },
      ip: '127.0.0.1',
      usuario: { id: 7, nombre: 'Tester', rol, empresaId: 1 },
      context: {
        version: 1,
        kind: 'TENANT',
        actor: { id: 7, rol, activo: true },
        tenant: { empresaId: 1 },
        branch: { mode: branchMode, sucursalId: 1 }
      }
    })
    const res = () => {
      const out = { statusCode: 200, body: null }
      out.status = (code) => { out.statusCode = code; return out }
      out.json = (payload) => { out.body = payload; return out }
      return out
    }

    return {
      db, req, res,
      getProdUpdate: () => prodUpdateData,
      getDetalle: () => detalleGuardado,
      getAuditoria: () => auditoriaGuardada
    }
  }

  it('guarda desgloseEmpaque en capturasJson y total en unidadVenta sin alterar costo/precioVenta', async () => {
    const env = crearMockCaptura({
      rol: 'SUPERADMIN',
      producto: { unidadCompra: 'BOLSA', unidadVenta: 'PZA', factorConversion: 100 }
    })
    const r = env.res()
    await capturarConteoConDeps(env.req({
      cantidad: 315,
      desgloseEmpaque: { unidadCompra: 'BOLSA', cantidadEmpaques: 3, factorConversion: 100, sueltas: 15 }
    }), r, { db: env.db })

    assert.equal(r.statusCode, 200)
    assert.equal(env.getDetalle().stockContado, 315)
    assert.deepEqual(env.getDetalle().capturasJson[0].desgloseEmpaque, {
      unidadCompra: 'BOLSA',
      cantidadEmpaques: 3,
      factorConversion: 100,
      sueltas: 15
    })
    assert.equal(env.getProdUpdate(), null)
  })

  it('edita opcionalmente unidadCompra/unidadVenta/factorConversion/esGranel con normalización, Auditoria y costo/precio intactos', async () => {
    const env = crearMockCaptura({ rol: 'ADMIN_SUCURSAL' })
    const r = env.res()
    await capturarConteoConDeps(env.req({
      cantidad: 2.5,
      unidadVenta: 'kilo',
      unidadCompra: 'bulto',
      factorConversion: 25,
      esGranel: true
    }), r, { db: env.db })

    assert.equal(r.statusCode, 200)
    assert.equal(env.getProdUpdate().unidadVenta, 'KG')
    assert.equal(env.getProdUpdate().unidadCompra, 'BULTO')
    assert.equal(env.getProdUpdate().factorConversion, 25)
    assert.equal(env.getProdUpdate().esGranel, true)
    assert.equal('costo' in env.getProdUpdate(), false)
    assert.equal('precioVenta' in env.getProdUpdate(), false)
    assert.equal(env.getAuditoria()?.accion, 'CONTEO_EDICION_DATOS_PRODUCTO')
    assert.equal(env.getAuditoria()?.valorDespues?.unidadVenta, 'KG')
    assert.equal(env.getAuditoria()?.valorDespues?.unidadCompra, 'BULTO')
  })

  it('permite esGranel false -> true con cantidad decimal (2.5) y rechaza 400 en esGranel true -> false con decimal', async () => {
    const envOk = crearMockCaptura({ rol: 'SUPERADMIN', producto: { esGranel: false } })
    const rOk = envOk.res()
    await capturarConteoConDeps(envOk.req({ cantidad: 2.5, esGranel: true }), rOk, { db: envOk.db })
    assert.equal(rOk.statusCode, 200)
    assert.equal(envOk.getDetalle().stockContado, 2.5)

    const envBad = crearMockCaptura({ rol: 'SUPERADMIN', producto: { esGranel: true } })
    const rBad = envBad.res()
    await capturarConteoConDeps(envBad.req({ cantidad: 2.5, esGranel: false }), rBad, { db: envBad.db })
    assert.equal(rBad.statusCode, 400)
    assert.equal(rBad.body.codigo, 'DECIMAL_NO_PERMITIDO')
    assert.equal(rBad.body.campo, 'esGranel')
    assert.equal(envBad.getDetalle(), null)
  })

  it('bloquea con 403 a EMPLEADO si intenta editar unidades cuando permitirReacomodo = false', async () => {
    const env = crearMockCaptura({ rol: 'EMPLEADO', permitirReacomodo: false })
    const r = env.res()
    await capturarConteoConDeps(env.req({
      cantidad: 10,
      unidadCompra: 'CAJA',
      factorConversion: 12
    }), r, { db: env.db })
    assert.equal(r.statusCode, 403)
    assert.equal(r.body.codigo, 'CAMPO_OPCIONAL_NO_PERMITIDO')
    assert.equal(env.getDetalle(), null)
  })
})

describe('P2 Conteo de Inventario — Resumen Económico (Ahorro / Pérdida)', () => {
  it('calcula totalEncontrado, totalPerdido y balanceNeto correctamente', () => {
    const res = calcularResumenEconomico([
      { impactoEconomico: 250.5 },
      { impactoEconomico: 100 },
      { impactoEconomico: -120.25 },
      { impactoEconomico: 0 },
      { impactoEconomico: -30.25 }
    ])
    assert.equal(res.totalEncontrado, 350.5)
    assert.equal(res.totalPerdido, 150.5)
    assert.equal(res.balanceNeto, 200)
    assert.equal(res.productosEncontrados, 2)
    assert.equal(res.productosPerdidos, 2)
  })
})
