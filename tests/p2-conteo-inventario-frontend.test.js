'use strict'

const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..')
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8')

describe('P2 Conteo de Inventario — Frontend contrato y whitelists', () => {
  it('conteo-inventario.html carga theme.js, dashboard.css y seasonal-snow.js antes de conteo-inventario.js', () => {
    const html = read('conteo-inventario.html')
    assert.ok(html.includes('src="theme.js"'))
    assert.ok(html.includes('href="dashboard.css"'))
    assert.ok(html.includes('href="conteo-inventario.css"'))
    assert.ok(html.includes('src="seasonal-snow.js"'))
    assert.ok(html.includes('src="conteo-inventario.js"'))
    assert.ok(html.indexOf('theme.js') < html.indexOf('dashboard.css'))
    assert.ok(html.indexOf('seasonal-snow.js') < html.indexOf('conteo-inventario.js'))
  })

  it('productos.html incluye #btn-modo-conteo y no reintroduce los 3 botones retirados', () => {
    const html = read('productos.html')
    assert.ok(html.includes('id="btn-modo-conteo"'))
    assert.ok(html.includes('href="conteo-inventario.html"'))
    assert.equal(html.includes('btn-subir-solo-nuevos'), false)
    assert.equal(html.includes('btn-descargar-plantilla'), false)
    assert.equal(html.includes('btn-subir-plantilla'), false)
  })

  it('build-frontend.ps1 y build-frontend.sh incluyen los 3 assets de conteo-inventario', () => {
    for (const script of ['build-frontend.ps1', 'build-frontend.sh']) {
      const txt = read(script)
      assert.ok(txt.includes('conteo-inventario.html'), `falta html en ${script}`)
      assert.ok(txt.includes('conteo-inventario.css'), `falta css en ${script}`)
      assert.ok(txt.includes('conteo-inventario.js'), `falta js en ${script}`)
    }
  })

  it('sidebar.js exige sucursal en conteo-inventario y permite EMPLEADO y PRECIOS', () => {
    const sb = read('sidebar.js')
    assert.ok(sb.includes("'conteo-inventario'"))
    // EMPLEADO y PRECIOS no deben tener 'conteo-inventario' en ROL_BLOQUEADO
    const bloqueRol = sb.slice(sb.indexOf('const ROL_BLOQUEADO'), sb.indexOf('window.jeshaMensajeSeguro'))
    assert.equal(bloqueRol.includes('conteo-inventario'), false)
  })

  it('conteo-inventario.js no expone costos ni pone en cero productos no contados', () => {
    const js = read('conteo-inventario.js')
    assert.equal(js.includes('costoPromedio'), false)
    assert.equal(js.includes('costoSinIvaProveedor'), false)
    assert.ok(js.includes('aplicarPendientes'))
    assert.ok(js.includes('>= 100000'))
    assert.ok(js.includes('captura-opcionales-details'), 'debe incluir bloque <details> colapsado para campos opcionales')
  })

  it('incluye botón Guardar conteo de inventario y modal #modal-guardar-conteo con campo de contraseña', () => {
    const html = read('conteo-inventario.html')
    const js = read('conteo-inventario.js')
    assert.ok(html.includes('id="btn-guardar-conteo-header"'))
    assert.ok(html.includes('Guardar conteo de inventario'))
    assert.ok(html.includes('id="modal-guardar-conteo"'))
    assert.ok(html.includes('id="guardar-password-input"'))
    assert.ok(html.includes('type="password"'))
    assert.ok(js.includes('abrirModalGuardarConteo'))
    assert.ok(js.includes('PASSWORD_INCORRECTA'))
  })

  it('usa clases nativas JESHA (.btn-primary, .conteo-grid, .conteo-card) sin .panel en tarjetas', () => {
    const css = read('conteo-inventario.css')
    const html = read('conteo-inventario.html')
    assert.ok(css.includes('.btn-primary {'))
    assert.ok(css.includes('.btn-secondary {'))
    assert.ok(css.includes('.conteo-grid {'))
    assert.ok(css.includes('.conteo-card {'))
    assert.ok(css.includes('.stock-pill {'))
    assert.equal(html.includes('class="panel'), false, 'no usar .panel (min-height: 200px) en conteo-inventario.html')
  })

  it('incluye calculadora rápida de empaques y selects de unidad/granel en el acordeón opcional', () => {
    const js = read('conteo-inventario.js')
    const css = read('conteo-inventario.css')
    assert.ok(js.includes('captura-calc-empaque'))
    assert.ok(js.includes('calc-empaques'))
    assert.ok(js.includes('calc-sueltas'))
    assert.ok(js.includes('desgloseEmpaque'))
    assert.ok(js.includes('opt-unidad-venta'))
    assert.ok(js.includes('opt-unidad-compra'))
    assert.ok(js.includes('opt-factor-conversion'))
    assert.ok(js.includes('opt-es-granel'))
    assert.ok(css.includes('.conteo-calc-empaque {'))
    assert.ok(css.includes('.conteo-card-empaque-tag {'))
  })

  it('permite abrir el modal al dar clic en la imagen y muestra resumen económico en diferencias y cierre', () => {
    const html = read('conteo-inventario.html')
    const js = read('conteo-inventario.js')
    const css = read('conteo-inventario.css')
    assert.ok(js.includes('conteo-card-image-wrap') && js.includes('Clic para contar o corregir producto'))
    assert.ok(html.includes('id="diferencias-resumen-economico"'))
    assert.ok(html.includes('id="guardar-resumen-economico"'))
    assert.ok(js.includes('renderResumenEconomico'))
    assert.ok(css.includes('.conteo-econ-grid {'))
  })
})
