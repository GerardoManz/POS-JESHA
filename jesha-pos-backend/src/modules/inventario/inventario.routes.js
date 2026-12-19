// ════════════════════════════════════════════════════════════════════
//  INVENTARIO ROUTES
//  Ubicación: src/modules/inventario/inventario.routes.js
//  Nota: requireAuth se aplica desde app.js (igual que productos, ventas, etc.)
// ════════════════════════════════════════════════════════════════════

const express = require('express')
const router  = express.Router()
const ctrl    = require('./inventario.controller')
const kardexCtrl = require('./kardex.controller')
const transferCtrl = require('./transferencias.controller')
const conteosCtrl = require('./conteos.controller')
const { requestContext } = require('../../middlewares/request-context.middleware')
const { branchRequired, tenantGlobal } = require('../../middlewares/scope.middleware')

router.use(requestContext)

// GET /inventario/producto/:productoId/kardex — Kardex de producto (branch-aware)
router.get('/producto/:productoId/kardex', tenantGlobal, kardexCtrl.kardex)

// POST /inventario/ajuste-rapido
router.post('/ajuste-rapido', branchRequired, ctrl.ajusteRapido)

// ── Transferencias ─────────────────────────────────────────────
// POST /inventario/transferencias — Crear transferencia (requiere branch context)
router.post('/transferencias', branchRequired, transferCtrl.crear)

// GET /inventario/transferencias — Listado histórico (branch-aware)
router.get('/transferencias', tenantGlobal, transferCtrl.listar)

// GET /inventario/transferencias/:id — Detalle (branch-aware)
router.get('/transferencias/:id', tenantGlobal, transferCtrl.detalle)

// ── Modo Conteo de Inventario (branchRequired) ─────────────────
router.get('/conteos/activo', branchRequired, conteosCtrl.obtenerActivo)
router.get('/conteos', branchRequired, conteosCtrl.listarHistorial)
router.post('/conteos', branchRequired, conteosCtrl.crearConteo)
router.patch('/conteos/:id/configuracion', branchRequired, conteosCtrl.actualizarConfiguracion)
router.get('/conteos/:id/buscar', branchRequired, conteosCtrl.buscarProductosConteo)
router.post('/conteos/:id/capturar', branchRequired, conteosCtrl.capturarConteo)
router.patch('/conteos/:id/productos/:productoId/categoria', branchRequired, conteosCtrl.reacomodarCategoria)
router.post('/conteos/:id/no-encontrado', branchRequired, conteosCtrl.registrarNoEncontrado)
router.get('/conteos/:id/diferencias', branchRequired, conteosCtrl.obtenerDiferencias)
router.post('/conteos/:id/aplicar', branchRequired, conteosCtrl.aplicarAjustes)
router.post('/conteos/:id/cerrar', branchRequired, conteosCtrl.cerrarConteo)
router.post('/conteos/:id/cancelar', branchRequired, conteosCtrl.cancelarConteo)
router.get('/conteos/:id/exportar-excel', branchRequired, conteosCtrl.exportarExcelConteo)

module.exports = router
