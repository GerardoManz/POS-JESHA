// ════════════════════════════════════════════════════════════════════
//  CONTEOS CONTROLLER — Modo Conteo de Inventario
//  Ubicación: src/modules/inventario/conteos.controller.js
// ════════════════════════════════════════════════════════════════════

const bcrypt = require('bcryptjs')
const { Prisma } = require('@prisma/client')
const prisma = require('../../lib/prisma')
const getEmpresaId = require('../../helpers/getEmpresaId')
const { verificarStockPostOperacion } = require('../../helpers/verificarStock')
const {
  normalizarCodigoInterno,
  normalizarCodigoBarras,
  validarCodigoBarrasDuplicado,
  parsearErrorPrismaProducto
} = require('../productos/productos.helpers')
const {
  UNIDADES_VENTA,
  UNIDADES_COMPRA,
  normalizarUnidadVenta,
  normalizarUnidadCompra
} = require('../../helpers/unidades.helper')

const TASA_IVA = parseFloat(process.env.TASA_IVA || '0.16')
const IVA_FACTOR = 1 + TASA_IVA
const MAX_PRECIO_VENTA = 1000000

const ROLES_ADMIN = new Set(['SUPERADMIN', 'ADMIN_SUCURSAL', 'PLATFORM_ADMIN'])
const ROLES_OPERATIVOS = new Set(['SUPERADMIN', 'ADMIN_SUCURSAL', 'PLATFORM_ADMIN', 'EMPLEADO', 'PRECIOS'])

const MAX_CANTIDAD_CONTEO = 100000

function puedeEditarCampoOpcional(rol, campo, permitirReacomodo) {
  if (ROLES_ADMIN.has(rol)) return true
  if (rol === 'PRECIOS' && campo === 'precioVenta') return true
  if ((rol === 'EMPLEADO' || rol === 'PRECIOS') && Boolean(permitirReacomodo)) return true
  return false
}

function calcularPrecioBaseYMargen(precioVenta, costoActual) {
  const pv = parseFloat(Number(precioVenta).toFixed(2))
  const precioBase = parseFloat((pv / IVA_FACTOR).toFixed(2))
  const costoNum = costoActual !== null && costoActual !== undefined ? parseFloat(costoActual) : null
  const margen = (costoNum && costoNum > 0 && pv > 0)
    ? parseFloat(Math.min(((pv / costoNum - 1) * 100), 999.99).toFixed(2))
    : null
  return { precioVenta: pv, precioBase, margen }
}

function evaluarPrecioVentaConteo(rawPrecio, { rol, costoActual }) {
  const num = typeof rawPrecio === 'number' ? rawPrecio : Number(String(rawPrecio).trim())
  if (!Number.isFinite(num) || num < 0 || num >= MAX_PRECIO_VENTA) {
    const err = new Error('El precio de venta debe ser un número >= 0 y menor a $1,000,000')
    err.status = 400
    err.codigo = 'PRECIO_VENTA_INVALIDO'
    err.campo = 'precioVenta'
    throw err
  }
  const pv = parseFloat(num.toFixed(2))
  const costoNum = costoActual !== null && costoActual !== undefined ? parseFloat(costoActual) : 0
  if (!ROLES_ADMIN.has(rol) && costoNum > 0 && pv > 0 && pv < costoNum) {
    const err = new Error('El precio de venta está por debajo del rango permitido; solicita autorización de un administrador')
    err.status = 400
    err.codigo = 'PRECIO_FUERA_DE_RANGO'
    err.campo = 'precioVenta'
    throw err
  }
  return calcularPrecioBaseYMargen(pv, costoActual)
}

function esAdminConteo(rol) {
  return ROLES_ADMIN.has(rol)
}

function puedeOperarConteo(rol) {
  return ROLES_OPERATIVOS.has(rol)
}

function normalizarCantidadConteo(rawCantidad, esGranel) {
  if (rawCantidad === null || rawCantidad === undefined || rawCantidad === '') {
    const err = new Error('La cantidad es requerida')
    err.status = 400
    err.codigo = 'CANTIDAD_REQUERIDA'
    throw err
  }
  const num = typeof rawCantidad === 'number' ? rawCantidad : Number(String(rawCantidad).trim())
  if (!Number.isFinite(num) || num < 0) {
    const err = new Error('La cantidad debe ser un número mayor o igual a 0')
    err.status = 400
    err.codigo = 'CANTIDAD_INVALIDA'
    throw err
  }
  if (num >= MAX_CANTIDAD_CONTEO) {
    const err = new Error('Cantidad fuera de rango (>= 100,000). Verifica que no hayas escaneado un código de barras en el campo de cantidad.')
    err.status = 400
    err.codigo = 'CANTIDAD_EXCEDE_LIMITE'
    throw err
  }
  if (!esGranel && !Number.isInteger(num)) {
    const err = new Error('Este producto no es a granel; solo admite cantidades enteras.')
    err.status = 400
    err.codigo = 'DECIMAL_NO_PERMITIDO'
    throw err
  }
  return parseFloat(num.toFixed(3))
}

function sanitizarProductoParaRol(producto, inventarioSucursal, detalle, { rol, conteoCiego }) {
  const admin = esAdminConteo(rol)
  const ocultarStock = !admin && Boolean(conteoCiego)
  const stockActual = typeof inventarioSucursal === 'object' && inventarioSucursal !== null
    ? inventarioSucursal.stockActual
    : inventarioSucursal
  const stockMinimoAlerta = typeof inventarioSucursal === 'object' && inventarioSucursal !== null && inventarioSucursal.stockMinimoAlerta !== undefined
    ? parseFloat(Number(inventarioSucursal.stockMinimoAlerta).toFixed(3))
    : 5
  const precioVenta = producto.precioVenta !== null && producto.precioVenta !== undefined
    ? parseFloat(Number(producto.precioVenta).toFixed(2))
    : 0
  const unidadVentaNorm = normalizarUnidadVenta(producto.unidadVenta, false) || producto.unidadVenta || 'PZA'
  const unidadCompraNorm = producto.unidadCompra
    ? (normalizarUnidadCompra(producto.unidadCompra, false) || producto.unidadCompra)
    : null
  const factorConversion = producto.factorConversion !== null && producto.factorConversion !== undefined
    ? parseFloat(Number(producto.factorConversion).toFixed(4))
    : null

  const base = {
    id: producto.id,
    nombre: producto.nombre,
    codigoInterno: producto.codigoInterno,
    codigoBarras: producto.codigoBarras,
    imagenUrl: producto.imagenUrl,
    esGranel: Boolean(producto.esGranel),
    unidadVenta: unidadVentaNorm,
    unidadCompra: unidadCompraNorm,
    factorConversion,
    precioVenta,
    stockMinimoAlerta,
    categoriaId: producto.categoriaId,
    Categoria: producto.Categoria
      ? {
          id: producto.Categoria.id,
          nombre: producto.Categoria.nombre,
          departamentoId: producto.Categoria.departamentoId,
          Departamento: producto.Categoria.Departamento
            ? { id: producto.Categoria.Departamento.id, nombre: producto.Categoria.Departamento.nombre }
            : null
        }
      : null,
    stockActual: ocultarStock ? null : parseFloat(Number(stockActual || 0).toFixed(3)),
    conteo: detalle
      ? {
          id: detalle.id,
          estado: detalle.estado,
          stockContado: parseFloat(Number(detalle.stockContado).toFixed(3)),
          stockSistemaAlContar: ocultarStock ? null : parseFloat(Number(detalle.stockSistemaAlContar).toFixed(3)),
          diferencia: ocultarStock ? null : parseFloat(Number(detalle.diferencia).toFixed(3)),
          contadoPorId: detalle.contadoPorId,
          contadoPorNombre: detalle.ContadoPor?.nombre || null,
          contadoEn: detalle.contadoEn,
          notas: detalle.notas || null
        }
      : null
  }

  return base
}

function calcularProgresoConteo({ totalElegibles, contados, pendientesConStock, conDiferencia, aplicados }) {
  const total = Number(totalElegibles || 0)
  const contadosNum = Number(contados || 0)
  const pendientes = Math.max(0, total - contadosNum)
  const progresoPct = total > 0 ? parseFloat(((contadosNum / total) * 100).toFixed(1)) : 0
  return {
    totalElegibles: total,
    contados: contadosNum,
    pendientes,
    pendientesConStock: Number(pendientesConStock || 0),
    conDiferencia: Number(conDiferencia || 0),
    aplicados: Number(aplicados || 0),
    progresoPct
  }
}

function calcularResumenEconomico(filas) {
  let totalEncontrado = 0
  let totalPerdido = 0
  let productosEncontrados = 0
  let productosPerdidos = 0

  for (const f of (filas || [])) {
    const impacto = Number(f?.impactoEconomico ?? 0)
    if (!Number.isFinite(impacto)) continue
    if (impacto > 0) {
      totalEncontrado += impacto
      productosEncontrados++
    } else if (impacto < 0) {
      totalPerdido += Math.abs(impacto)
      productosPerdidos++
    }
  }

  const encontrado = parseFloat(totalEncontrado.toFixed(2))
  const perdido = parseFloat(totalPerdido.toFixed(2))
  const balanceNeto = parseFloat((encontrado - perdido).toFixed(2))

  return {
    totalEncontrado: encontrado,
    totalPerdido: perdido,
    balanceNeto,
    productosEncontrados,
    productosPerdidos
  }
}

async function obtenerResumenEconomicoConteo(prismaClient, conteoId) {
  const rows = await prismaClient.$queryRaw`
    SELECT
      COALESCE(SUM(CASE WHEN d.diferencia > 0 THEN d.diferencia * COALESCE(p."costoPromedio", p.costo, 0) ELSE 0 END), 0)::float AS "totalEncontrado",
      COALESCE(SUM(CASE WHEN d.diferencia < 0 THEN ABS(d.diferencia * COALESCE(p."costoPromedio", p.costo, 0)) ELSE 0 END), 0)::float AS "totalPerdido",
      COUNT(*) FILTER (WHERE d.diferencia > 0)::int AS "productosEncontrados",
      COUNT(*) FILTER (WHERE d.diferencia < 0)::int AS "productosPerdidos"
    FROM "ConteoInventarioDetalle" d
    JOIN "Producto" p ON p.id = d."productoId"
    WHERE d."conteoId" = ${conteoId}
  `
  const r = rows[0] || {}
  const encontrado = parseFloat(Number(r.totalEncontrado || 0).toFixed(2))
  const perdido = parseFloat(Number(r.totalPerdido || 0).toFixed(2))
  return {
    totalEncontrado: encontrado,
    totalPerdido: perdido,
    balanceNeto: parseFloat((encontrado - perdido).toFixed(2)),
    productosEncontrados: Number(r.productosEncontrados || 0),
    productosPerdidos: Number(r.productosPerdidos || 0)
  }
}

async function obtenerResumenConteo(prismaClient, empresaId, sucursalId, conteoId) {
  const rows = await prismaClient.$queryRaw`
    SELECT
      (SELECT COUNT(*)::int FROM "Producto" p
       WHERE p."empresaId" = ${empresaId} AND p.tipo = 'PRODUCTO' AND p.activo = true) AS "totalElegibles",
      (SELECT COUNT(*)::int FROM "ConteoInventarioDetalle" d
       WHERE d."conteoId" = ${conteoId}) AS "contados",
      (SELECT COUNT(*)::int FROM "ConteoInventarioDetalle" d
       WHERE d."conteoId" = ${conteoId} AND d.diferencia <> 0) AS "conDiferencia",
      (SELECT COUNT(*)::int FROM "ConteoInventarioDetalle" d
       WHERE d."conteoId" = ${conteoId} AND d.estado = 'APLICADO') AS "aplicados",
      (SELECT COUNT(*)::int
       FROM "Producto" p
       JOIN "InventarioSucursal" i ON i."productoId" = p.id AND i."sucursalId" = ${sucursalId}
       WHERE p."empresaId" = ${empresaId}
         AND p.tipo = 'PRODUCTO'
         AND p.activo = true
         AND i."stockActual" > 0
         AND NOT EXISTS (
           SELECT 1 FROM "ConteoInventarioDetalle" d
           WHERE d."conteoId" = ${conteoId} AND d."productoId" = p.id
         )) AS "pendientesConStock"
  `
  return calcularProgresoConteo(rows[0] || {})
}

async function registrarAuditoriaConteo(db, req, empresaId, sucursalId, accion, referencia, valorAntes, valorDespues) {
  try {
    await db.auditoria.create({
      data: {
        empresaId,
        usuarioId: req.usuario?.id ?? null,
        sucursalId,
        accion,
        modulo: 'inventario',
        referencia,
        valorAntes: valorAntes ?? undefined,
        valorDespues: valorDespues ?? undefined,
        ip: req.ip || null
      }
    })
  } catch (err) {
    console.warn('⚠️ Error registrando auditoría de conteo:', err.message)
  }
}

async function generarFolioConteo(tx, empresaId) {
  const hoy = new Date()
  const ymd = [
    hoy.getFullYear(),
    String(hoy.getMonth() + 1).padStart(2, '0'),
    String(hoy.getDate()).padStart(2, '0')
  ].join('')
  const prefijo = `CNT-${ymd}-`
  const ultimo = await tx.conteoInventario.findFirst({
    where: { empresaId, folio: { startsWith: prefijo } },
    orderBy: { id: 'desc' },
    select: { folio: true }
  })
  const seq = ultimo ? (parseInt(ultimo.folio.slice(prefijo.length), 10) || 0) + 1 : 1
  return `${prefijo}${String(seq).padStart(4, '0')}`
}

function getContexto(req) {
  const empresaId = getEmpresaId(req)
  const sucursalId = req.context?.branch?.sucursalId ?? null
  const rol = req.usuario?.rol
  const usuarioId = req.usuario?.id ? parseInt(req.usuario.id, 10) : null
  return { empresaId, sucursalId, rol, usuarioId }
}

// 1. GET /inventario/conteos/activo
async function obtenerActivo(req, res) {
  try {
    const { empresaId, sucursalId, rol, usuarioId } = getContexto(req)
    if (!puedeOperarConteo(rol)) {
      return res.status(403).json({ error: 'Sin permiso para consultar conteos', codigo: 'FORBIDDEN' })
    }

    const conteo = await prisma.conteoInventario.findFirst({
      where: { empresaId, sucursalId, estado: 'EN_CURSO' },
      include: {
        CreadoPor: { select: { id: true, nombre: true } },
        Sucursal: { select: { id: true, nombre: true } }
      }
    })

    if (!conteo) {
      return res.json({ success: true, data: null })
    }

    const esAdmin = esAdminConteo(rol)
    const [resumen, ultimos, resumenEconomico] = await Promise.all([
      obtenerResumenConteo(prisma, empresaId, sucursalId, conteo.id),
      prisma.conteoInventarioDetalle.findMany({
        where: { conteoId: conteo.id, contadoPorId: usuarioId || -1 },
        orderBy: { contadoEn: 'desc' },
        take: 5,
        include: {
          Producto: { select: { id: true, nombre: true, codigoInterno: true, unidadVenta: true, esGranel: true } }
        }
      }),
      esAdmin ? obtenerResumenEconomicoConteo(prisma, conteo.id) : Promise.resolve(null)
    ])

    const ocultarStock = !esAdminConteo(rol) && conteo.conteoCiego
    const ultimosContados = ultimos.map(d => ({
      id: d.id,
      productoId: d.productoId,
      nombre: d.Producto?.nombre || '—',
      codigoInterno: d.Producto?.codigoInterno || '',
      unidadVenta: d.Producto?.unidadVenta || 'PZA',
      esGranel: Boolean(d.Producto?.esGranel),
      stockContado: parseFloat(d.stockContado),
      diferencia: ocultarStock ? null : parseFloat(d.diferencia),
      estado: d.estado,
      contadoEn: d.contadoEn
    }))

    return res.json({
      success: true,
      data: {
        ...conteo,
        resumen,
        ...(esAdmin ? { resumenEconomico } : {}),
        ultimosContados,
        catalogosUnidades: {
          venta: UNIDADES_VENTA,
          compra: UNIDADES_COMPRA
        }
      }
    })
  } catch (err) {
    console.error('❌ Error en obtenerActivo conteo:', err)
    return res.status(err.status || 500).json({ error: 'No fue posible consultar el conteo activo.' })
  }
}

// 2. GET /inventario/conteos — historial (solo Admins)
async function listarHistorial(req, res) {
  try {
    const { empresaId, sucursalId, rol } = getContexto(req)
    if (!esAdminConteo(rol)) {
      return res.status(403).json({ error: 'Solo administradores pueden ver el historial de conteos', codigo: 'FORBIDDEN' })
    }

    const conteos = await prisma.conteoInventario.findMany({
      where: { empresaId, sucursalId },
      orderBy: { creadoEn: 'desc' },
      take: 30,
      include: {
        CreadoPor: { select: { id: true, nombre: true } },
        CerradoPor: { select: { id: true, nombre: true } },
        _count: { select: { detalles: true } }
      }
    })

    return res.json({ success: true, data: conteos })
  } catch (err) {
    console.error('❌ Error listando historial de conteos:', err)
    return res.status(500).json({ error: 'No fue posible cargar el historial de conteos.' })
  }
}

// 3. POST /inventario/conteos — abrir sesión (solo Admins)
async function crearConteo(req, res) {
  try {
    const { empresaId, sucursalId, rol, usuarioId } = getContexto(req)
    if (!esAdminConteo(rol)) {
      return res.status(403).json({ error: 'Solo administradores pueden iniciar un conteo', codigo: 'FORBIDDEN' })
    }

    const nombre = typeof req.body?.nombre === 'string' && req.body.nombre.trim()
      ? req.body.nombre.trim().slice(0, 120)
      : `Conteo físico ${new Date().toLocaleDateString('es-MX')}`
    const notas = typeof req.body?.notas === 'string' && req.body.notas.trim() ? req.body.notas.trim().slice(0, 500) : null
    const permitirReacomodo = Boolean(req.body?.permitirReacomodo)
    const conteoCiego = Boolean(req.body?.conteoCiego)

    const existeActivo = await prisma.conteoInventario.findFirst({
      where: { empresaId, sucursalId, estado: 'EN_CURSO' },
      select: { id: true, folio: true }
    })
    if (existeActivo) {
      return res.status(409).json({
        error: `Ya existe un conteo en curso (${existeActivo.folio}) para esta sucursal.`,
        codigo: 'CONTEO_ACTIVO_EXISTENTE'
      })
    }

    const totalElegibles = await prisma.producto.count({
      where: { empresaId, tipo: 'PRODUCTO', activo: true }
    })

    const conteo = await prisma.$transaction(async (tx) => {
      const folio = await generarFolioConteo(tx, empresaId)
      const creado = await tx.conteoInventario.create({
        data: {
          empresaId,
          sucursalId,
          folio,
          nombre,
          notas,
          estado: 'EN_CURSO',
          permitirReacomodo,
          conteoCiego,
          totalProductosSnapshot: totalElegibles,
          creadoPorId: usuarioId
        }
      })
      await registrarAuditoriaConteo(tx, req, empresaId, sucursalId, 'CONTEO_INICIAR', `conteo:${creado.id}`, null, {
        folio: creado.folio,
        permitirReacomodo,
        conteoCiego,
        totalProductosSnapshot: totalElegibles
      })
      return creado
    })

    return res.status(201).json({ success: true, data: conteo })
  } catch (err) {
    if (err?.code === 'P2002') {
      return res.status(409).json({
        error: 'Ya existe un conteo en curso en esta sucursal.',
        codigo: 'CONTEO_ACTIVO_EXISTENTE'
      })
    }
    console.error('❌ Error creando conteo:', err)
    return res.status(500).json({ error: 'No fue posible iniciar el conteo.' })
  }
}

// 4. PATCH /inventario/conteos/:id/configuracion (solo Admins)
async function actualizarConfiguracion(req, res) {
  try {
    const { empresaId, sucursalId, rol } = getContexto(req)
    if (!esAdminConteo(rol)) {
      return res.status(403).json({ error: 'Solo administradores pueden cambiar la configuración', codigo: 'FORBIDDEN' })
    }
    const id = parseInt(req.params.id, 10)
    const conteo = await prisma.conteoInventario.findFirst({ where: { id, empresaId, sucursalId } })
    if (!conteo) return res.status(404).json({ error: 'Conteo no encontrado' })
    if (conteo.estado !== 'EN_CURSO') {
      return res.status(409).json({ error: 'Solo se puede configurar un conteo en curso', codigo: 'CONTEO_NO_EN_CURSO' })
    }

    const data = {}
    if (typeof req.body?.permitirReacomodo === 'boolean') data.permitirReacomodo = req.body.permitirReacomodo
    if (typeof req.body?.conteoCiego === 'boolean') data.conteoCiego = req.body.conteoCiego

    if (Object.keys(data).length === 0) {
      return res.status(400).json({ error: 'Sin cambios válidos' })
    }

    const actualizado = await prisma.conteoInventario.update({ where: { id }, data })
    await registrarAuditoriaConteo(
      prisma,
      req,
      empresaId,
      sucursalId,
      'CONTEO_CONFIGURACION',
      `conteo:${id}`,
      { permitirReacomodo: conteo.permitirReacomodo, conteoCiego: conteo.conteoCiego },
      { permitirReacomodo: actualizado.permitirReacomodo, conteoCiego: actualizado.conteoCiego }
    )

    return res.json({ success: true, data: actualizado })
  } catch (err) {
    console.error('❌ Error actualizando configuración de conteo:', err)
    return res.status(500).json({ error: 'No fue posible actualizar la configuración.' })
  }
}

// 5. GET /inventario/conteos/:id/buscar
async function buscarProductosConteo(req, res) {
  try {
    const { empresaId, sucursalId, rol } = getContexto(req)
    if (!puedeOperarConteo(rol)) {
      return res.status(403).json({ error: 'Sin permiso para buscar en conteo', codigo: 'FORBIDDEN' })
    }
    const conteoId = parseInt(req.params.id, 10)
    const conteo = await prisma.conteoInventario.findFirst({ where: { id: conteoId, empresaId, sucursalId } })
    if (!conteo) return res.status(404).json({ error: 'Conteo no encontrado' })

    const q = typeof req.query.q === 'string' ? req.query.q.trim() : ''
    const filtro = String(req.query.filtro || 'TODOS').toUpperCase()
    const page = Math.max(parseInt(req.query.page, 10) || 1, 1)
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 30, 1), 100)
    const skip = (page - 1) * limit

    const selectProducto = {
      id: true,
      nombre: true,
      codigoInterno: true,
      codigoBarras: true,
      imagenUrl: true,
      esGranel: true,
      unidadVenta: true,
      unidadCompra: true,
      factorConversion: true,
      precioVenta: true,
      categoriaId: true,
      Categoria: {
        select: {
          id: true,
          nombre: true,
          departamentoId: true,
          Departamento: { select: { id: true, nombre: true } }
        }
      },
      InventarioSucursal: { where: { sucursalId }, select: { stockActual: true, stockMinimoAlerta: true } },
      ConteoInventarioDetalle: {
        where: { conteoId },
        include: { ContadoPor: { select: { id: true, nombre: true } } }
      }
    }

    // Prioridad 1: coincidencia exacta por código de barras o código interno (escáner)
    if (q) {
      const exacto = await prisma.producto.findFirst({
        where: {
          empresaId,
          tipo: 'PRODUCTO',
          activo: true,
          OR: [
            { codigoBarras: q },
            { codigoInterno: q }
          ]
        },
        select: selectProducto
      })

      if (exacto) {
        const item = sanitizarProductoParaRol(
          exacto,
          exacto.InventarioSucursal?.[0] || { stockActual: 0, stockMinimoAlerta: 5 },
          exacto.ConteoInventarioDetalle?.[0] || null,
          { rol, conteoCiego: conteo.conteoCiego }
        )
        return res.json({
          success: true,
          matchExacto: true,
          data: [item],
          paginacion: { total: 1, pagina: 1, totalPaginas: 1 }
        })
      }
    }

    const where = { empresaId, tipo: 'PRODUCTO', activo: true }
    if (q) {
      const palabras = q.split(/\s+/).filter(Boolean)
      where.AND = palabras.map(p => ({
        OR: [
          { nombre: { contains: p, mode: 'insensitive' } },
          { codigoInterno: { contains: p, mode: 'insensitive' } },
          { codigoBarras: { contains: p, mode: 'insensitive' } }
        ]
      }))
    }

    if (filtro === 'PENDIENTES') {
      where.ConteoInventarioDetalle = { none: { conteoId } }
    } else if (filtro === 'PENDIENTES_CON_STOCK') {
      where.ConteoInventarioDetalle = { none: { conteoId } }
      where.InventarioSucursal = { some: { sucursalId, stockActual: { gt: 0 } } }
    } else if (filtro === 'CONTADOS') {
      where.ConteoInventarioDetalle = { some: { conteoId } }
    } else if (filtro === 'CON_DIFERENCIA') {
      where.ConteoInventarioDetalle = { some: { conteoId, diferencia: { not: 0 } } }
    }

    const [productos, total] = await Promise.all([
      prisma.producto.findMany({
        where,
        select: selectProducto,
        orderBy: { nombre: 'asc' },
        skip,
        take: limit
      }),
      prisma.producto.count({ where })
    ])

    const data = productos.map(p =>
      sanitizarProductoParaRol(
        p,
        p.InventarioSucursal?.[0] || { stockActual: 0, stockMinimoAlerta: 5 },
        p.ConteoInventarioDetalle?.[0] || null,
        { rol, conteoCiego: conteo.conteoCiego }
      )
    )

    return res.json({
      success: true,
      matchExacto: false,
      data,
      paginacion: {
        total,
        pagina: page,
        totalPaginas: Math.ceil(total / limit)
      }
    })
  } catch (err) {
    console.error('❌ Error buscando productos en conteo:', err)
    return res.status(500).json({ error: 'No fue posible buscar productos.' })
  }
}

// 6. POST /inventario/conteos/:id/capturar
async function capturarConteoConDeps(req, res, { db = prisma } = {}) {
  try {
    const { empresaId, sucursalId, rol, usuarioId } = getContexto(req)
    if (!puedeOperarConteo(rol)) {
      return res.status(403).json({ error: 'Sin permiso para capturar conteo', codigo: 'FORBIDDEN' })
    }
    const conteoId = parseInt(req.params.id, 10)
    const productoId = parseInt(req.body?.productoId, 10)
    const modo = String(req.body?.modo || 'REEMPLAZAR').toUpperCase()
    const aplicarDirecto = Boolean(req.body?.aplicarDirecto)
    const notas = typeof req.body?.notas === 'string' && req.body.notas.trim() ? req.body.notas.trim().slice(0, 300) : null

    if (!productoId || Number.isNaN(productoId)) {
      return res.status(400).json({ error: 'productoId inválido', codigo: 'PRODUCTO_INVALIDO' })
    }
    if (!['REEMPLAZAR', 'SUMAR'].includes(modo)) {
      return res.status(400).json({ error: 'modo inválido (use REEMPLAZAR o SUMAR)', codigo: 'MODO_INVALIDO' })
    }
    if (aplicarDirecto && !esAdminConteo(rol)) {
      return res.status(403).json({ error: 'Solo administradores pueden aplicar ajustes directos', codigo: 'FORBIDDEN' })
    }

    const conteo = await db.conteoInventario.findFirst({ where: { id: conteoId, empresaId, sucursalId } })
    if (!conteo) return res.status(404).json({ error: 'Conteo no encontrado' })
    if (conteo.estado !== 'EN_CURSO') {
      return res.status(409).json({ error: 'El conteo ya no está en curso', codigo: 'CONTEO_NO_EN_CURSO' })
    }

    const producto = await db.producto.findFirst({
      where: { id: productoId, empresaId, tipo: 'PRODUCTO', activo: true },
      select: {
        id: true,
        nombre: true,
        esGranel: true,
        unidadVenta: true,
        unidadCompra: true,
        factorConversion: true,
        codigoInterno: true,
        codigoBarras: true,
        precioVenta: true,
        precioBase: true,
        costo: true,
        margen: true,
        categoriaId: true,
        InventarioSucursal: {
          where: { sucursalId },
          select: { stockMinimoAlerta: true }
        }
      }
    })
    if (!producto) {
      return res.status(404).json({ error: 'Producto físico activo no encontrado en esta empresa', codigo: 'PRODUCTO_NO_ENCONTRADO' })
    }

    const usuarioNombre = req.usuario?.nombre || 'Usuario'

    // ── Preparar cambios opcionales (solo los realmente distintos al valor actual) ──
    const has = (k) => Object.prototype.hasOwnProperty.call(req.body || {}, k) && req.body[k] !== undefined
    const prodUpdates = {}
    const valorAntes = {}
    const valorDespues = {}
    let nuevoStockMinimo = null

    const exigirPermisoCampo = (campo) => {
      if (!puedeEditarCampoOpcional(rol, campo, conteo.permitirReacomodo)) {
        const err = new Error('No tienes permiso para modificar datos opcionales en este conteo.')
        err.status = 403
        err.codigo = 'CAMPO_OPCIONAL_NO_PERMITIDO'
        err.campo = campo
        throw err
      }
    }

    // ── Unidades y granel (se evalúan ANTES de validar decimales en cantidad y stockMinimoAlerta) ──
    if (has('esGranel')) {
      const nuevoGranel = Boolean(req.body.esGranel)
      const actualGranel = Boolean(producto.esGranel)
      if (nuevoGranel !== actualGranel) {
        exigirPermisoCampo('esGranel')
        prodUpdates.esGranel = nuevoGranel
        valorAntes.esGranel = actualGranel
        valorDespues.esGranel = nuevoGranel
      }
    }
    const esGranelEfectivo = prodUpdates.esGranel !== undefined ? prodUpdates.esGranel : Boolean(producto.esGranel)

    const uvActualNorm = normalizarUnidadVenta(producto.unidadVenta, false) || producto.unidadVenta || null
    if (has('unidadVenta') && req.body.unidadVenta !== '' && req.body.unidadVenta !== null) {
      const uvNorm = normalizarUnidadVenta(req.body.unidadVenta, false)
      if (!uvNorm) {
        const err = new Error(`Unidad de venta no válida: "${req.body.unidadVenta}". Usa una unidad del catálogo.`)
        err.status = 400
        err.codigo = 'UNIDAD_VENTA_INVALIDA'
        err.campo = 'unidadVenta'
        throw err
      }
      if (uvNorm !== uvActualNorm) {
        exigirPermisoCampo('unidadVenta')
        prodUpdates.unidadVenta = uvNorm
        valorAntes.unidadVenta = uvActualNorm
        valorDespues.unidadVenta = uvNorm
      }
    }
    const unidadVentaEfectiva = prodUpdates.unidadVenta !== undefined ? prodUpdates.unidadVenta : (uvActualNorm || 'PZA')

    const ucActualNorm = producto.unidadCompra
      ? (normalizarUnidadCompra(producto.unidadCompra, false) || producto.unidadCompra)
      : null
    if (has('unidadCompra')) {
      let ucNorm = null
      if (req.body.unidadCompra !== '' && req.body.unidadCompra !== null) {
        ucNorm = normalizarUnidadCompra(req.body.unidadCompra, false)
        if (!ucNorm) {
          const err = new Error(`Unidad de compra no válida: "${req.body.unidadCompra}". Usa una unidad del catálogo.`)
          err.status = 400
          err.codigo = 'UNIDAD_COMPRA_INVALIDA'
          err.campo = 'unidadCompra'
          throw err
        }
      }
      if (ucNorm !== ucActualNorm) {
        exigirPermisoCampo('unidadCompra')
        prodUpdates.unidadCompra = ucNorm
        valorAntes.unidadCompra = ucActualNorm
        valorDespues.unidadCompra = ucNorm
      }
    }
    const unidadCompraEfectiva = prodUpdates.unidadCompra !== undefined ? prodUpdates.unidadCompra : ucActualNorm

    const fcActualNorm = producto.factorConversion !== null && producto.factorConversion !== undefined
      ? parseFloat(Number(producto.factorConversion).toFixed(4))
      : null
    if (has('factorConversion')) {
      let fcNorm = null
      if (req.body.factorConversion !== '' && req.body.factorConversion !== null) {
        const numFc = typeof req.body.factorConversion === 'number'
          ? req.body.factorConversion
          : Number(String(req.body.factorConversion).trim())
        if (!Number.isFinite(numFc) || numFc <= 0 || numFc >= MAX_CANTIDAD_CONTEO) {
          const err = new Error('El factor de conversión debe ser un número mayor a 0 y menor a 100,000.')
          err.status = 400
          err.codigo = 'FACTOR_CONVERSION_INVALIDO'
          err.campo = 'factorConversion'
          throw err
        }
        fcNorm = parseFloat(numFc.toFixed(4))
      }
      if (fcNorm !== fcActualNorm) {
        exigirPermisoCampo('factorConversion')
        prodUpdates.factorConversion = fcNorm
        valorAntes.factorConversion = fcActualNorm
        valorDespues.factorConversion = fcNorm
      }
    }
    const factorEfectivo = prodUpdates.factorConversion !== undefined ? prodUpdates.factorConversion : fcActualNorm

    if (
      (prodUpdates.unidadCompra !== undefined || prodUpdates.factorConversion !== undefined || prodUpdates.unidadVenta !== undefined) &&
      unidadCompraEfectiva &&
      unidadCompraEfectiva !== unidadVentaEfectiva &&
      (!factorEfectivo || factorEfectivo <= 0)
    ) {
      const err = new Error('Indica cuántas unidades de venta trae el empaque (factor de conversión mayor a 0).')
      err.status = 400
      err.codigo = 'FACTOR_CONVERSION_REQUERIDO'
      err.campo = 'factorConversion'
      throw err
    }

    let cantidad
    try {
      cantidad = normalizarCantidadConteo(req.body?.cantidad, esGranelEfectivo)
    } catch (err) {
      if (err.codigo === 'DECIMAL_NO_PERMITIDO' && prodUpdates.esGranel === false) {
        err.campo = 'esGranel'
      }
      throw err
    }

    if (has('codigoInterno')) {
      const codInt = normalizarCodigoInterno(req.body.codigoInterno)
      if (!codInt) {
        const err = new Error('La clave principal (código interno) no puede quedar vacía.')
        err.status = 400
        err.codigo = 'CODIGO_INTERNO_REQUERIDO'
        err.campo = 'codigoInterno'
        throw err
      }
      if (codInt !== producto.codigoInterno) {
        exigirPermisoCampo('codigoInterno')
        prodUpdates.codigoInterno = codInt
        valorAntes.codigoInterno = producto.codigoInterno
        valorDespues.codigoInterno = codInt
      }
    }

    if (has('codigoBarras')) {
      const codBar = normalizarCodigoBarras(req.body.codigoBarras)
      const actualBar = producto.codigoBarras ?? null
      if (codBar !== actualBar) {
        exigirPermisoCampo('codigoBarras')
        prodUpdates.codigoBarras = codBar
        valorAntes.codigoBarras = actualBar
        valorDespues.codigoBarras = codBar
      }
    }

    if (has('precioVenta') && req.body.precioVenta !== '' && req.body.precioVenta !== null) {
      const actualPv = producto.precioVenta !== null && producto.precioVenta !== undefined ? parseFloat(producto.precioVenta) : 0
      const { precioVenta: pvNuevo, precioBase: pbNuevo, margen: margenNuevo } = evaluarPrecioVentaConteo(req.body.precioVenta, {
        rol,
        costoActual: producto.costo
      })
      if (pvNuevo !== actualPv) {
        exigirPermisoCampo('precioVenta')
        prodUpdates.precioVenta = pvNuevo
        prodUpdates.precioBase = pbNuevo
        prodUpdates.margen = margenNuevo
        valorAntes.precioVenta = actualPv
        valorAntes.precioBase = producto.precioBase !== null ? parseFloat(producto.precioBase) : null
        valorDespues.precioVenta = pvNuevo
        valorDespues.precioBase = pbNuevo
      }
    }

    if (has('categoriaId') && req.body.categoriaId !== '' && req.body.categoriaId !== null) {
      const catId = parseInt(req.body.categoriaId, 10)
      if (!catId || Number.isNaN(catId)) {
        const err = new Error('Categoría inválida')
        err.status = 400
        err.codigo = 'CATEGORIA_INVALIDA'
        err.campo = 'categoriaId'
        throw err
      }
      if (catId !== producto.categoriaId) {
        exigirPermisoCampo('categoriaId')
        prodUpdates.categoriaId = catId
        valorAntes.categoriaId = producto.categoriaId
        valorDespues.categoriaId = catId
      }
    }

    if (has('stockMinimoAlerta') && req.body.stockMinimoAlerta !== '' && req.body.stockMinimoAlerta !== null) {
      const minActual = producto.InventarioSucursal?.[0]
        ? parseFloat(Number(producto.InventarioSucursal[0].stockMinimoAlerta).toFixed(3))
        : 5
      let minNormalizado
      try {
        minNormalizado = normalizarCantidadConteo(req.body.stockMinimoAlerta, esGranelEfectivo)
      } catch (err) {
        if (err.codigo === 'DECIMAL_NO_PERMITIDO' && prodUpdates.esGranel === false) {
          err.campo = 'esGranel'
        } else {
          err.campo = 'stockMinimoAlerta'
        }
        throw err
      }
      if (minNormalizado !== minActual) {
        exigirPermisoCampo('stockMinimoAlerta')
        nuevoStockMinimo = minNormalizado
        valorAntes.stockMinimoAlerta = minActual
        valorDespues.stockMinimoAlerta = minNormalizado
      }
    }

    // ── Desglose opcional de empaques para trazabilidad en capturasJson ──
    let desgloseEmpaque = null
    if (req.body?.desgloseEmpaque && typeof req.body.desgloseEmpaque === 'object' && !Array.isArray(req.body.desgloseEmpaque)) {
      const rawD = req.body.desgloseEmpaque
      const cantEmp = Number(rawD.cantidadEmpaques)
      const facEmp = Number(rawD.factorConversion)
      const sueltas = Number(rawD.sueltas ?? 0)
      if (Number.isFinite(cantEmp) && cantEmp >= 0 && Number.isFinite(facEmp) && facEmp > 0 && Number.isFinite(sueltas) && sueltas >= 0) {
        desgloseEmpaque = {
          unidadCompra: String(rawD.unidadCompra || unidadCompraEfectiva || '').trim().toUpperCase() || null,
          cantidadEmpaques: parseFloat(cantEmp.toFixed(3)),
          factorConversion: parseFloat(facEmp.toFixed(4)),
          sueltas: parseFloat(sueltas.toFixed(3))
        }
      }
    }

    const resultado = await db.$transaction(async (tx) => {
      // ── 1) Validar y aplicar datos opcionales ANTES del conteo (atómico: si falla 409/400, no se duplica SUMAR) ──
      if (prodUpdates.codigoInterno !== undefined) {
        const dupInt = await tx.producto.findFirst({
          where: { empresaId, codigoInterno: prodUpdates.codigoInterno, id: { not: productoId } },
          select: { id: true }
        })
        if (dupInt) {
          const err = new Error('El código interno ya existe en esta empresa')
          err.status = 409
          err.codigo = 'CODIGO_INTERNO_DUPLICADO'
          err.campo = 'codigoInterno'
          throw err
        }
      }

      if (prodUpdates.codigoBarras !== undefined && prodUpdates.codigoBarras !== null) {
        const dupBar = await validarCodigoBarrasDuplicado({
          empresaId,
          codigoBarras: prodUpdates.codigoBarras,
          excluirId: productoId,
          prismaClient: tx
        })
        if (dupBar) {
          const err = new Error('El código de barras ya existe en esta empresa')
          err.status = 409
          err.codigo = 'CODIGO_BARRAS_DUPLICADO'
          err.campo = 'codigoBarras'
          throw err
        }
      }

      if (prodUpdates.categoriaId !== undefined) {
        const catValida = await tx.categoria.findFirst({
          where: { id: prodUpdates.categoriaId, OR: [{ empresaId }, { empresaId: null, esGlobal: true }] },
          select: { id: true }
        })
        if (!catValida) {
          const err = new Error('Categoría no encontrada o fuera de alcance')
          err.status = 404
          err.codigo = 'CATEGORIA_NO_ENCONTRADA'
          err.campo = 'categoriaId'
          throw err
        }
      }

      if (Object.keys(prodUpdates).length > 0) {
        await tx.producto.update({
          where: { id: productoId },
          data: prodUpdates
        })
      }

      if (nuevoStockMinimo !== null) {
        await tx.inventarioSucursal.upsert({
          where: { productoId_sucursalId: { productoId, sucursalId } },
          update: { stockMinimoAlerta: nuevoStockMinimo },
          create: { productoId, sucursalId, stockActual: 0, stockMinimoAlerta: nuevoStockMinimo }
        })
      }

      if (Object.keys(valorDespues).length > 0) {
        await registrarAuditoriaConteo(
          tx,
          req,
          empresaId,
          sucursalId,
          'CONTEO_EDICION_DATOS_PRODUCTO',
          `conteo:${conteoId}:prod:${productoId}`,
          valorAntes,
          valorDespues
        )
      }

      // ── 2) Lock de fila de inventario (si existe) para leer stock vigente ──
      const invRows = await tx.$queryRaw`
        SELECT "stockActual" FROM "InventarioSucursal"
        WHERE "productoId" = ${productoId} AND "sucursalId" = ${sucursalId}
        FOR UPDATE
      `
      const stockSistemaActual = invRows[0] ? parseFloat(Number(invRows[0].stockActual).toFixed(3)) : 0

      // Lock de fila de detalle si ya fue contado (evita race condition en SUMAR)
      const detRows = await tx.$queryRaw`
        SELECT id, "stockContado", "stockSistemaAlContar", "capturasJson", estado
        FROM "ConteoInventarioDetalle"
        WHERE "conteoId" = ${conteoId} AND "productoId" = ${productoId}
        FOR UPDATE
      `
      const existente = detRows[0] || null

      const stockContadoFinal = (modo === 'SUMAR' && existente)
        ? parseFloat((parseFloat(existente.stockContado) + cantidad).toFixed(3))
        : cantidad

      const stockSistemaAlContar = stockSistemaActual
      const diferencia = parseFloat((stockContadoFinal - stockSistemaAlContar).toFixed(3))

      const capturasPrevias = Array.isArray(existente?.capturasJson) ? existente.capturasJson : []
      const nuevaCaptura = {
        usuarioId,
        usuarioNombre,
        modo,
        cantidad,
        stockSistemaMomento: stockSistemaActual,
        ...(desgloseEmpaque ? { desgloseEmpaque } : {}),
        fecha: new Date().toISOString()
      }
      const capturasJson = [...capturasPrevias, nuevaCaptura]

      let detalle
      if (existente) {
        detalle = await tx.conteoInventarioDetalle.update({
          where: { id: existente.id },
          data: {
            stockSistemaAlContar,
            stockContado: stockContadoFinal,
            diferencia,
            estado: aplicarDirecto ? 'APLICADO' : 'CONTADO',
            contadoPorId: usuarioId,
            contadoEn: new Date(),
            aplicadoPorId: aplicarDirecto ? usuarioId : null,
            aplicadoEn: aplicarDirecto ? new Date() : null,
            notas: notas ?? undefined,
            capturasJson
          }
        })
      } else {
        detalle = await tx.conteoInventarioDetalle.create({
          data: {
            conteoId,
            productoId,
            stockSistemaAlContar,
            stockContado: stockContadoFinal,
            diferencia,
            estado: aplicarDirecto ? 'APLICADO' : 'CONTADO',
            contadoPorId: usuarioId,
            contadoEn: new Date(),
            aplicadoPorId: aplicarDirecto ? usuarioId : null,
            aplicadoEn: aplicarDirecto ? new Date() : null,
            notas,
            capturasJson
          }
        })
      }

      if (aplicarDirecto && diferencia !== 0) {
        const stockDespues = parseFloat((stockSistemaActual + diferencia).toFixed(3))
        await tx.inventarioSucursal.upsert({
          where: { productoId_sucursalId: { productoId, sucursalId } },
          update: { stockActual: stockDespues },
          create: { productoId, sucursalId, stockActual: stockDespues, stockMinimoAlerta: 5 }
        })
        await tx.movimientoInventario.create({
          data: {
            empresaId,
            productoId,
            sucursalId,
            usuarioId,
            tipo: diferencia > 0 ? 'AJUSTE_POSITIVO' : 'AJUSTE_NEGATIVO',
            cantidad: Math.abs(diferencia),
            stockAntes: stockSistemaActual,
            stockDespues,
            referencia: conteo.folio,
            notas: notas || `Ajuste directo en conteo ${conteo.folio}`
          }
        })
      }

      return detalle
    })

    if (aplicarDirecto) {
      verificarStockPostOperacion(db, empresaId, sucursalId, [productoId]).catch(() => {})
    }

    const ocultarStock = !esAdminConteo(rol) && conteo.conteoCiego
    const resumen = await obtenerResumenConteo(db, empresaId, sucursalId, conteoId)

    return res.json({
      success: true,
      data: {
        id: resultado.id,
        productoId: resultado.productoId,
        estado: resultado.estado,
        stockContado: parseFloat(resultado.stockContado),
        stockSistemaAlContar: ocultarStock ? null : parseFloat(resultado.stockSistemaAlContar),
        diferencia: ocultarStock ? null : parseFloat(resultado.diferencia),
        contadoEn: resultado.contadoEn
      },
      resumen
    })
  } catch (err) {
    const prismaErr = parsearErrorPrismaProducto(err)
    if (prismaErr) {
      return res.status(prismaErr.status).json({ error: prismaErr.error, codigo: 'DUPLICADO_PRODUCTO', campo: prismaErr.campo })
    }
    if (err.status) {
      return res.status(err.status).json({ error: err.message, codigo: err.codigo, ...(err.campo ? { campo: err.campo } : {}) })
    }
    console.error('❌ Error capturando conteo:', err)
    return res.status(500).json({ error: 'No fue posible guardar el conteo del producto.' })
  }
}

async function capturarConteo(req, res) {
  return capturarConteoConDeps(req, res)
}

// 7. PATCH /inventario/conteos/:id/productos/:productoId/categoria
async function reacomodarCategoria(req, res) {
  try {
    const { empresaId, sucursalId, rol } = getContexto(req)
    if (!puedeOperarConteo(rol)) {
      return res.status(403).json({ error: 'Sin permiso', codigo: 'FORBIDDEN' })
    }

    const conteoId = parseInt(req.params.id, 10)
    const productoId = parseInt(req.params.productoId, 10)
    const categoriaId = parseInt(req.body?.categoriaId, 10)

    if (!categoriaId || Number.isNaN(categoriaId)) {
      return res.status(400).json({ error: 'categoriaId inválido', codigo: 'CATEGORIA_INVALIDA' })
    }

    const conteo = await prisma.conteoInventario.findFirst({ where: { id: conteoId, empresaId, sucursalId } })
    if (!conteo) return res.status(404).json({ error: 'Conteo no encontrado' })
    if (conteo.estado !== 'EN_CURSO') {
      return res.status(409).json({ error: 'El conteo no está en curso', codigo: 'CONTEO_NO_EN_CURSO' })
    }
    if (!conteo.permitirReacomodo) {
      return res.status(403).json({ error: 'El reacomodo de categorías está deshabilitado en este conteo', codigo: 'REACOMODO_DESHABILITADO' })
    }

    const [producto, categoria] = await Promise.all([
      prisma.producto.findFirst({
        where: { id: productoId, empresaId },
        select: { id: true, nombre: true, categoriaId: true }
      }),
      prisma.categoria.findFirst({
        where: { id: categoriaId, OR: [{ empresaId }, { empresaId: null, esGlobal: true }] },
        select: { id: true, nombre: true }
      })
    ])

    if (!producto) return res.status(404).json({ error: 'Producto no encontrado' })
    if (!categoria) return res.status(404).json({ error: 'Categoría no encontrada o fuera de alcance' })

    if (producto.categoriaId === categoriaId) {
      return res.json({ success: true, data: { id: producto.id, categoriaId } })
    }

    await prisma.$transaction(async (tx) => {
      await tx.producto.update({
        where: { id: productoId },
        data: { categoriaId }
      })
      await registrarAuditoriaConteo(
        tx,
        req,
        empresaId,
        sucursalId,
        'CONTEO_REACOMODO_CATEGORIA',
        `conteo:${conteoId}:prod:${productoId}`,
        { categoriaId: producto.categoriaId },
        { categoriaId, categoriaNombre: categoria.nombre }
      )
    })

    return res.json({ success: true, data: { id: productoId, categoriaId, categoriaNombre: categoria.nombre } })
  } catch (err) {
    console.error('❌ Error reacomodando categoría:', err)
    return res.status(500).json({ error: 'No fue posible reacomodar la categoría.' })
  }
}

// 8. POST /inventario/conteos/:id/no-encontrado
async function registrarNoEncontrado(req, res) {
  try {
    const { empresaId, sucursalId, rol, usuarioId } = getContexto(req)
    if (!puedeOperarConteo(rol)) {
      return res.status(403).json({ error: 'Sin permiso', codigo: 'FORBIDDEN' })
    }
    const conteoId = parseInt(req.params.id, 10)
    const descripcion = typeof req.body?.descripcion === 'string' ? req.body.descripcion.trim() : ''
    const codigo = typeof req.body?.codigo === 'string' ? req.body.codigo.trim().slice(0, 80) : null
    const cantidadEstimada = req.body?.cantidad !== undefined && req.body?.cantidad !== '' ? Number(req.body.cantidad) : null

    if (!descripcion) {
      return res.status(400).json({ error: 'Describe el producto o código no encontrado' })
    }

    const conteo = await prisma.conteoInventario.findFirst({ where: { id: conteoId, empresaId, sucursalId } })
    if (!conteo) return res.status(404).json({ error: 'Conteo no encontrado' })
    if (conteo.estado !== 'EN_CURSO') {
      return res.status(409).json({ error: 'El conteo no está en curso' })
    }

    const actuales = Array.isArray(conteo.noEncontradosJson) ? conteo.noEncontradosJson : []
    const nuevo = {
      codigo,
      descripcion: descripcion.slice(0, 200),
      cantidad: Number.isFinite(cantidadEstimada) ? cantidadEstimada : null,
      usuarioId,
      usuarioNombre: req.usuario?.nombre || 'Usuario',
      fecha: new Date().toISOString()
    }

    await prisma.conteoInventario.update({
      where: { id: conteoId },
      data: { noEncontradosJson: [...actuales, nuevo] }
    })

    return res.status(201).json({ success: true, data: nuevo })
  } catch (err) {
    console.error('❌ Error registrando no encontrado:', err)
    return res.status(500).json({ error: 'No fue posible registrar el reporte.' })
  }
}

// 9. GET /inventario/conteos/:id/diferencias (solo Admins)
async function obtenerDiferencias(req, res) {
  try {
    const { empresaId, sucursalId, rol } = getContexto(req)
    if (!esAdminConteo(rol)) {
      return res.status(403).json({ error: 'Solo administradores pueden revisar diferencias', codigo: 'FORBIDDEN' })
    }
    const conteoId = parseInt(req.params.id, 10)
    const conteo = await prisma.conteoInventario.findFirst({ where: { id: conteoId, empresaId, sucursalId } })
    if (!conteo) return res.status(404).json({ error: 'Conteo no encontrado' })

    const detalles = await prisma.conteoInventarioDetalle.findMany({
      where: { conteoId },
      include: {
        Producto: {
          select: {
            id: true, nombre: true, codigoInterno: true, unidadVenta: true, esGranel: true,
            costo: true, costoPromedio: true,
            InventarioSucursal: { where: { sucursalId }, select: { stockActual: true } }
          }
        },
        ContadoPor: { select: { id: true, nombre: true } }
      }
    })

    const productoIds = detalles.map(d => d.productoId)
    const minContadoEn = detalles.length > 0
      ? new Date(Math.min(...detalles.map(d => new Date(d.contadoEn).getTime())))
      : null

    const movsPosteriores = (productoIds.length > 0 && minContadoEn)
      ? await prisma.movimientoInventario.findMany({
          where: {
            empresaId,
            sucursalId,
            productoId: { in: productoIds },
            creadoEn: { gt: minContadoEn }
          },
          select: { productoId: true, creadoEn: true, tipo: true }
        })
      : []

    const filas = detalles.map(d => {
      const costoUnit = parseFloat(d.Producto?.costoPromedio ?? d.Producto?.costo ?? 0) || 0
      const dif = parseFloat(d.diferencia)
      const impactoEconomico = parseFloat((dif * costoUnit).toFixed(2))
      const huboMovimientosPosteriores = movsPosteriores.some(
        m => m.productoId === d.productoId && new Date(m.creadoEn) > new Date(d.contadoEn)
      )

      return {
        id: d.id,
        productoId: d.productoId,
        codigoInterno: d.Producto?.codigoInterno || '',
        nombre: d.Producto?.nombre || '—',
        unidadVenta: d.Producto?.unidadVenta || 'PZA',
        esGranel: Boolean(d.Producto?.esGranel),
        stockSistemaAlContar: parseFloat(d.stockSistemaAlContar),
        stockSistemaVigente: parseFloat(d.Producto?.InventarioSucursal?.[0]?.stockActual ?? 0),
        stockContado: parseFloat(d.stockContado),
        diferencia: dif,
        costo: costoUnit,
        impactoEconomico,
        estado: d.estado,
        contadoPorNombre: d.ContadoPor?.nombre || '—',
        contadoEn: d.contadoEn,
        huboMovimientosPosteriores
      }
    })

    filas.sort((a, b) => Math.abs(b.impactoEconomico) - Math.abs(a.impactoEconomico))
    const resumenEconomico = calcularResumenEconomico(filas)

    return res.json({ success: true, data: filas, resumenEconomico })
  } catch (err) {
    console.error('❌ Error obteniendo diferencias:', err)
    return res.status(500).json({ error: 'No fue posible cargar las diferencias del conteo.' })
  }
}

// Helper interno transaccional (FOR UPDATE + delta + idempotente) compartido por aplicarAjustes y cerrarConteo
async function aplicarDetallesEnTx(tx, { conteo, empresaId, sucursalId, usuarioId, detalleId = null }) {
  const detallesLock = detalleId
    ? await tx.$queryRaw`
        SELECT id, "productoId", "stockSistemaAlContar", "stockContado", diferencia, estado
        FROM "ConteoInventarioDetalle"
        WHERE id = ${detalleId} AND "conteoId" = ${conteo.id} AND estado = 'CONTADO'
        FOR UPDATE
      `
    : await tx.$queryRaw`
        SELECT id, "productoId", "stockSistemaAlContar", "stockContado", diferencia, estado
        FROM "ConteoInventarioDetalle"
        WHERE "conteoId" = ${conteo.id} AND estado = 'CONTADO'
        FOR UPDATE
      `

  let countAplicados = 0
  let countMovs = 0
  const afectados = []

  for (const det of detallesLock) {
    const prodId = Number(det.productoId)
    const diferencia = parseFloat((parseFloat(det.stockContado) - parseFloat(det.stockSistemaAlContar)).toFixed(3))

    if (diferencia !== 0) {
      const invRows = await tx.$queryRaw`
        SELECT "stockActual" FROM "InventarioSucursal"
        WHERE "productoId" = ${prodId} AND "sucursalId" = ${sucursalId}
        FOR UPDATE
      `
      const stockVigente = invRows[0] ? parseFloat(Number(invRows[0].stockActual).toFixed(3)) : 0
      const stockDespues = parseFloat((stockVigente + diferencia).toFixed(3))

      await tx.inventarioSucursal.upsert({
        where: { productoId_sucursalId: { productoId: prodId, sucursalId } },
        update: { stockActual: stockDespues },
        create: { productoId: prodId, sucursalId, stockActual: stockDespues, stockMinimoAlerta: 5 }
      })

      await tx.movimientoInventario.create({
        data: {
          empresaId,
          productoId: prodId,
          sucursalId,
          usuarioId,
          tipo: diferencia > 0 ? 'AJUSTE_POSITIVO' : 'AJUSTE_NEGATIVO',
          cantidad: Math.abs(diferencia),
          stockAntes: stockVigente,
          stockDespues,
          referencia: conteo.folio,
          notas: `Ajuste por conteo físico ${conteo.folio}`
        }
      })
      countMovs++
      afectados.push(prodId)
    }

    await tx.conteoInventarioDetalle.update({
      where: { id: Number(det.id) },
      data: { estado: 'APLICADO', aplicadoPorId: usuarioId, aplicadoEn: new Date() }
    })
    countAplicados++
  }

  return { aplicados: countAplicados, movimientosCreados: countMovs, productoIdsAfectados: afectados }
}

// 10. POST /inventario/conteos/:id/aplicar (solo Admins — delta + FOR UPDATE + idempotente)
async function aplicarAjustes(req, res) {
  try {
    const { empresaId, sucursalId, rol, usuarioId } = getContexto(req)
    if (!esAdminConteo(rol)) {
      return res.status(403).json({ error: 'Solo administradores pueden aplicar ajustes de inventario', codigo: 'FORBIDDEN' })
    }
    const conteoId = parseInt(req.params.id, 10)
    const detalleId = req.body?.detalleId ? parseInt(req.body.detalleId, 10) : null
    const todos = Boolean(req.body?.todos)

    if (!detalleId && !todos) {
      return res.status(400).json({ error: 'Indica detalleId o todos: true' })
    }

    const conteo = await prisma.conteoInventario.findFirst({ where: { id: conteoId, empresaId, sucursalId } })
    if (!conteo) return res.status(404).json({ error: 'Conteo no encontrado' })
    if (conteo.estado !== 'EN_CURSO') {
      return res.status(409).json({ error: 'Solo se pueden aplicar ajustes de un conteo en curso', codigo: 'CONTEO_NO_EN_CURSO' })
    }

    const { aplicados, movimientosCreados, productoIdsAfectados } = await prisma.$transaction((tx) =>
      aplicarDetallesEnTx(tx, { conteo, empresaId, sucursalId, usuarioId, detalleId })
    )

    if (productoIdsAfectados.length > 0) {
      verificarStockPostOperacion(prisma, empresaId, sucursalId, productoIdsAfectados).catch(() => {})
    }

    return res.json({ success: true, aplicados, movimientosCreados })
  } catch (err) {
    console.error('❌ Error aplicando ajustes de conteo:', err)
    return res.status(500).json({ error: 'No fue posible aplicar los ajustes.' })
  }
}

// 11. POST /inventario/conteos/:id/cerrar (solo Admins; exige password si pendientes > 0)
async function cerrarConteoConDeps(req, res, { db = prisma, comparePassword = bcrypt.compare } = {}) {
  try {
    const { empresaId, sucursalId, rol, usuarioId } = getContexto(req)
    if (!esAdminConteo(rol)) {
      return res.status(403).json({ error: 'Solo administradores pueden cerrar el conteo', codigo: 'FORBIDDEN' })
    }
    const conteoId = parseInt(req.params.id, 10)
    const aplicarPendientes = req.body?.aplicarPendientes !== false

    const conteo = await db.conteoInventario.findFirst({ where: { id: conteoId, empresaId, sucursalId } })
    if (!conteo) return res.status(404).json({ error: 'Conteo no encontrado' })
    if (conteo.estado !== 'EN_CURSO') {
      return res.status(409).json({ error: 'El conteo no está en curso', codigo: 'CONTEO_NO_EN_CURSO' })
    }

    const resumen = await obtenerResumenConteo(db, empresaId, sucursalId, conteoId)
    const pendientes = resumen.pendientes

    if (pendientes > 0) {
      const password = req.body?.password
      if (typeof password !== 'string' || password.trim().length === 0) {
        return res.status(400).json({
          error: 'Faltan productos por contar. Ingresa tu contraseña para finalizar el conteo de inventario.',
          codigo: 'PASSWORD_REQUERIDA_CONTEO_INCOMPLETO',
          pendientes
        })
      }

      const usuarioAuth = usuarioId
        ? await db.usuario.findUnique({
            where: { id: usuarioId },
            select: { id: true, activo: true, passwordHash: true }
          })
        : null

      const passwordValida = Boolean(
        usuarioAuth &&
        usuarioAuth.activo &&
        usuarioAuth.passwordHash &&
        (await comparePassword(password, usuarioAuth.passwordHash))
      )

      if (!passwordValida) {
        return res.status(401).json({
          error: 'Contraseña incorrecta. No se finalizó el conteo.',
          codigo: 'PASSWORD_INCORRECTA'
        })
      }
    }

    const { cerrado, aplicadosEnCierre, productoIdsAfectados } = await db.$transaction(async (tx) => {
      let aplicados = 0
      let afectados = []
      if (aplicarPendientes) {
        const resAplicar = await aplicarDetallesEnTx(tx, { conteo, empresaId, sucursalId, usuarioId, detalleId: null })
        aplicados = resAplicar.aplicados
        afectados = resAplicar.productoIdsAfectados
      }

      const conteoCerrado = await tx.conteoInventario.update({
        where: { id: conteoId },
        data: { estado: 'CERRADO', cerradoPorId: usuarioId, cerradoEn: new Date() }
      })

      return { cerrado: conteoCerrado, aplicadosEnCierre: aplicados, productoIdsAfectados: afectados }
    })

    if (productoIdsAfectados.length > 0) {
      verificarStockPostOperacion(db, empresaId, sucursalId, productoIdsAfectados).catch(() => {})
    }

    await registrarAuditoriaConteo(
      db,
      req,
      empresaId,
      sucursalId,
      'CONTEO_CERRAR',
      `conteo:${conteoId}`,
      { estado: 'EN_CURSO' },
      {
        estado: 'CERRADO',
        aplicarPendientes,
        parcial: pendientes > 0,
        pendientesAlCerrar: pendientes,
        aplicadosEnCierre
      }
    )

    return res.json({
      success: true,
      data: cerrado,
      parcial: pendientes > 0,
      pendientesAlCerrar: pendientes,
      aplicadosEnCierre
    })
  } catch (err) {
    console.error('❌ Error cerrando conteo:', err)
    return res.status(500).json({ error: 'No fue posible cerrar el conteo.' })
  }
}

async function cerrarConteo(req, res) {
  return cerrarConteoConDeps(req, res)
}

// 12. POST /inventario/conteos/:id/cancelar (solo Admins)
async function cancelarConteo(req, res) {
  try {
    const { empresaId, sucursalId, rol, usuarioId } = getContexto(req)
    if (!esAdminConteo(rol)) {
      return res.status(403).json({ error: 'Solo administradores pueden cancelar el conteo', codigo: 'FORBIDDEN' })
    }
    const conteoId = parseInt(req.params.id, 10)
    const conteo = await prisma.conteoInventario.findFirst({ where: { id: conteoId, empresaId, sucursalId } })
    if (!conteo) return res.status(404).json({ error: 'Conteo no encontrado' })
    if (conteo.estado !== 'EN_CURSO') {
      return res.status(409).json({ error: 'Solo se puede cancelar un conteo en curso' })
    }

    const cancelado = await prisma.conteoInventario.update({
      where: { id: conteoId },
      data: { estado: 'CANCELADO', cerradoPorId: usuarioId, cerradoEn: new Date() }
    })

    await registrarAuditoriaConteo(prisma, req, empresaId, sucursalId, 'CONTEO_CANCELAR', `conteo:${conteoId}`, { estado: 'EN_CURSO' }, { estado: 'CANCELADO' })

    return res.json({ success: true, data: cancelado })
  } catch (err) {
    console.error('❌ Error cancelando conteo:', err)
    return res.status(500).json({ error: 'No fue posible cancelar el conteo.' })
  }
}

// 13. GET /inventario/conteos/:id/exportar-excel (solo Admins)
async function exportarExcelConteo(req, res) {
  try {
    const { empresaId, sucursalId, rol } = getContexto(req)
    if (!esAdminConteo(rol)) {
      return res.status(403).json({ error: 'Solo administradores pueden exportar el conteo', codigo: 'FORBIDDEN' })
    }
    const conteoId = parseInt(req.params.id, 10)
    const conteo = await prisma.conteoInventario.findFirst({ where: { id: conteoId, empresaId, sucursalId } })
    if (!conteo) return res.status(404).json({ error: 'Conteo no encontrado' })

    const ExcelJS = require('exceljs')
    const detalles = await prisma.conteoInventarioDetalle.findMany({
      where: { conteoId },
      include: {
        Producto: { select: { id: true, codigoInterno: true, nombre: true, unidadVenta: true, costo: true, costoPromedio: true } },
        ContadoPor: { select: { nombre: true } }
      },
      orderBy: { contadoEn: 'asc' }
    })

    const wb = new ExcelJS.Workbook()
    const ws = wb.addWorksheet('Conteo')
    ws.columns = [
      { header: 'Código', key: 'codigo', width: 16 },
      { header: 'Producto', key: 'nombre', width: 38 },
      { header: 'Unidad', key: 'unidad', width: 10 },
      { header: 'Stock Sistema', key: 'sistema', width: 14 },
      { header: 'Stock Contado', key: 'contado', width: 14 },
      { header: 'Diferencia', key: 'diferencia', width: 14 },
      { header: 'Costo', key: 'costo', width: 12 },
      { header: 'Impacto $', key: 'impacto', width: 14 },
      { header: 'Contado por', key: 'usuario', width: 22 },
      { header: 'Hora', key: 'hora', width: 20 },
      { header: 'Estado', key: 'estado', width: 12 },
      { header: 'Movimientos posteriores', key: 'movs', width: 22 }
    ]

    const filasExcel = []
    for (const d of detalles) {
      const costo = parseFloat(d.Producto?.costoPromedio ?? d.Producto?.costo ?? 0) || 0
      const dif = parseFloat(d.diferencia)
      const impacto = parseFloat((dif * costo).toFixed(2))
      filasExcel.push({ impactoEconomico: impacto })
      const row = ws.addRow({
        codigo: d.Producto?.codigoInterno || '',
        nombre: d.Producto?.nombre || '',
        unidad: d.Producto?.unidadVenta || 'PZA',
        sistema: parseFloat(d.stockSistemaAlContar),
        contado: parseFloat(d.stockContado),
        diferencia: dif,
        costo,
        impacto,
        usuario: d.ContadoPor?.nombre || '',
        hora: new Date(d.contadoEn).toLocaleString('es-MX'),
        estado: d.estado,
        movs: 'Revisar en sistema'
      })
      row.getCell('costo').numFmt = '$#,##0.00'
      row.getCell('impacto').numFmt = '$#,##0.00'
    }

    const resumenEcon = calcularResumenEconomico(filasExcel)
    ws.addRow({})

    const rowEncontrado = ws.addRow({
      nombre: `TOTAL AHORRADO / PRODUCTO ENCONTRADO (${resumenEcon.productosEncontrados} prod.)`,
      impacto: resumenEcon.totalEncontrado
    })
    rowEncontrado.font = { bold: true, color: { argb: 'FF15803D' } }
    rowEncontrado.getCell('impacto').numFmt = '+$#,##0.00;-$#,##0.00;$0.00'

    const rowPerdido = ws.addRow({
      nombre: `TOTAL PERDIDO / PRODUCTO FALTANTE (${resumenEcon.productosPerdidos} prod.)`,
      impacto: -resumenEcon.totalPerdido
    })
    rowPerdido.font = { bold: true, color: { argb: 'FFB91C1C' } }
    rowPerdido.getCell('impacto').numFmt = '+$#,##0.00;-$#,##0.00;$0.00'

    const etiquetaBalance = resumenEcon.balanceNeto >= 0
      ? 'BALANCE NETO FINAL (AHORRO / SOBRANTE)'
      : 'BALANCE NETO FINAL (PÉRDIDA / FALTANTE)'
    const rowBalance = ws.addRow({
      nombre: etiquetaBalance,
      impacto: resumenEcon.balanceNeto
    })
    rowBalance.font = {
      bold: true,
      color: { argb: resumenEcon.balanceNeto >= 0 ? 'FF15803D' : 'FFB91C1C' }
    }
    rowBalance.getCell('impacto').numFmt = '+$#,##0.00;-$#,##0.00;$0.00'

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    res.setHeader('Content-Disposition', `attachment; filename="conteo-${conteo.folio}.xlsx"`)
    await wb.xlsx.write(res)
    res.end()
  } catch (err) {
    console.error('❌ Error exportando Excel de conteo:', err)
    return res.status(500).json({ error: 'No fue posible exportar el Excel del conteo.' })
  }
}

module.exports = {
  // Helpers puros para tests
  esAdminConteo,
  puedeOperarConteo,
  puedeEditarCampoOpcional,
  calcularPrecioBaseYMargen,
  evaluarPrecioVentaConteo,
  normalizarCantidadConteo,
  sanitizarProductoParaRol,
  calcularProgresoConteo,
  calcularResumenEconomico,
  // Endpoints
  obtenerActivo,
  listarHistorial,
  crearConteo,
  actualizarConfiguracion,
  buscarProductosConteo,
  capturarConteo,
  capturarConteoConDeps,
  reacomodarCategoria,
  registrarNoEncontrado,
  obtenerDiferencias,
  aplicarAjustes,
  cerrarConteo,
  cerrarConteoConDeps,
  cancelarConteo,
  exportarExcelConteo
}
