'use strict'

const assert = require('node:assert/strict')
const { describe, it } = require('node:test')
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..')
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8')
const js = read('seasonal-snow.js')

// Extrae el cuerpo de una función de primer nivel (indentación de 2 espacios)
function cuerpo(nombre) {
  const inicio = js.indexOf(`function ${nombre}(`)
  assert.ok(inicio >= 0, `función ${nombre} no encontrada`)
  const fin = js.indexOf('\n  function ', inicio + 1)
  return js.slice(inicio, fin === -1 ? js.length : fin)
}

const PAGINAS = [
  'bitacora.html', 'clientes.html', 'compras.html', 'configuracion.html', 'conteo-inventario.html',
  'corte-caja.html', 'cotizaciones.html', 'dashboard.html', 'facturar.html',
  'facturas.html', 'historial-cortes.html', 'historial.html', 'importacion.html',
  'kardex.html', 'login.html', 'notas.html', 'pedidos.html', 'platform-empresas.html',
  'platform-login.html', 'productos.html', 'proveedores.html', 'punto-venta.html',
  'reportes.html', 'sucursales.html', 'transferencias.html', 'usuarios.html',
]

// Script de página propio de cada interfaz (el último script con src)
const SCRIPT_PAGINA = {
  'bitacora.html': 'bitacora.js', 'clientes.html': 'clientes.js',
  'compras.html': 'compras.js', 'configuracion.html': 'configuracion.js', 'conteo-inventario.html': 'conteo-inventario.js',
  'corte-caja.html': 'corte-caja.js', 'cotizaciones.html': 'cotizaciones.js',
  'dashboard.html': 'dashboard.js', 'facturar.html': 'catalogos-sat.js',
  'facturas.html': 'facturas.js', 'historial-cortes.html': 'historial-cortes.js',
  'historial.html': 'historial.js', 'importacion.html': 'importacion.js',
  'kardex.html': 'kardex.js', 'login.html': 'login.js', 'notas.html': 'notas.js',
  'pedidos.html': 'pedidos.js', 'platform-empresas.html': 'platform-empresas.js',
  'platform-login.html': 'platform-login.js', 'productos.html': 'productos.js',
  'proveedores.html': 'proveedores.js', 'punto-venta.html': 'punto-venta.js',
  'reportes.html': 'reportes.js', 'sucursales.html': 'sucursales.js',
  'transferencias.html': 'transferencias.js', 'usuarios.html': 'usuarios.js',
}

describe('seasonal-snow: módulo', { concurrency: 1 }, () => {
  it('es una IIFE autocontenida con guarda de instancia duplicada', () => {
    assert.match(js, /;\(function \(\) \{\s*\n\s*'use strict'/)
    assert.ok(js.includes('if (window.__JESHA_SNOW_INSTALLED__) return'))
    assert.ok(js.includes('window.__JESHA_SNOW_INSTALLED__ = true'))
  })

  it('no depende de red, CDN ni módulos ES', () => {
    for (const prohibido of ['fetch(', 'XMLHttpRequest', 'import ', 'require(', 'cdn.']) {
      assert.ok(!js.includes(prohibido), `no debe contener: ${prohibido}`)
    }
  })

  it('evalúa temporada por mes local (11 = diciembre) sin año fijo', () => {
    const fn = cuerpo('esTemporadaNavidena')
    assert.ok(fn.includes('getMonth() === 11'))
    assert.ok(!/20\d\d/.test(fn), 'no debe fijar años específicos')
  })
})

describe('seasonal-snow: programador de temporada', { concurrency: 1 }, () => {
  it('usa setTimeout recursivo y jamás setInterval', () => {
    assert.ok(!js.includes('setInterval'), 'está prohibido setInterval')
    const prog = cuerpo('programarTemporada')
    assert.ok(prog.includes('setTimeout('))
    assert.ok(prog.includes('clearTimeout(seasonTimer)'))
  })

  it('respeta el límite seguro de temporizador y el chequeo ≤15 min', () => {
    assert.ok(js.includes('const MAX_SLEEP_MS = 2147483647 - 60000'))
    assert.ok(js.includes('const MAX_CHECK_MS = 15 * 60 * 1000'))
    const prog = cuerpo('programarTemporada')
    assert.ok(prog.includes('Math.min(restante, MAX_CHECK_MS, MAX_SLEEP_MS)'))
  })

  it('calcula fronteras locales 1-dic y 1-ene con constructor local', () => {
    const calc = cuerpo('calcularProximaFrontera')
    assert.ok(calc.includes('new Date(anio, 11, 1, 0, 0, 0, 0)'))
    assert.ok(calc.includes('new Date(anio + 1, 0, 1, 0, 0, 0, 0)'))
    assert.ok(!calc.includes('Date.UTC'), 'no usar UTC para la temporada')
  })

  it('el programador usa el reloj real, nunca la fecha simulada', () => {
    const prog = cuerpo('programarTemporada')
    assert.ok(prog.includes('const ahoraReal = new Date()'))
    assert.ok(!prog.includes('simulatedDate'), 'no debe leer la fecha simulada')
    const alTimer = cuerpo('alOnSeasonTimer')
    assert.ok(alTimer.includes('evaluarTemporada()'))
    assert.ok(alTimer.includes('programarTemporada()'))
  })
})

describe('seasonal-snow: ciclo de vida', { concurrency: 1 }, () => {
  it('start es idempotente y garantiza una sola instancia', () => {
    const fn = cuerpo('iniciar')
    assert.ok(fn.includes('if (state.running) return'))
    assert.ok(fn.includes('document.getElementById(CANVAS_ID)'))
    assert.ok(fn.includes('MutationObserver'))
    assert.ok(fn.includes("addEventListener('jesha:themechange'"))
  })

  it('stop limpia canvas/listeners/temporizador de resize pero NO el anual', () => {
    const fn = cuerpo('detener')
    assert.ok(fn.includes('cancelAnimationFrame'))
    assert.ok(fn.includes('clearTimeout(state.resizeTimer)'))
    assert.ok(fn.includes('removeEventListener'))
    assert.ok(fn.includes('observer.disconnect()'))
    assert.ok(fn.includes('state.canvas.remove()'))
    assert.ok(fn.includes('state.particles.length = 0'))
    assert.ok(!fn.includes('seasonTimer'), 'detener() no debe tocar el temporizador anual')
  })

  it('start y stop son idempotentes (llamadas repetidas seguras)', () => {
    const start = cuerpo('iniciar')
    const early = start.slice(start.indexOf('{'), start.indexOf('state.running = true'))
    assert.ok(early.indexOf('if (state.running) return') < early.indexOf('document.createElement'))
    const stop = cuerpo('detener')
    // Ningún acceso sin guardas: todo va con comprobación de nulo
    assert.ok(stop.includes('if (state.rafId !== null)'))
    assert.ok(stop.includes('if (state.resizeTimer !== null)'))
    assert.ok(stop.includes('if (state.observer)'))
    assert.ok(stop.includes('if (state.canvas)'))
  })

  it('separa pausa de pestaña de reanudación sin salto temporal', () => {
    const pausa = cuerpo('pausarAnimacion')
    assert.ok(pausa.includes('cancelAnimationFrame'))
    assert.ok(pausa.includes('state.lastFrameTime = null'))
    const reanuda = cuerpo('reanudarAnimacion')
    assert.ok(reanuda.includes("document.visibilityState !== 'visible'"))
    assert.ok(reanuda.includes('state.lastFrameTime = null'))
  })

  it('reconcilia en visibilitychange, focus y pageshow', () => {
    assert.ok(js.includes("document.addEventListener('visibilitychange'"))
    assert.ok(js.includes("window.addEventListener('focus'"))
    assert.ok(js.includes("window.addEventListener('pageshow'"))
    assert.ok(cuerpo('reconciliar').includes('programarTemporada()'))
  })
})

describe('seasonal-snow: render y accesibilidad', { concurrency: 1 }, () => {
  it('canvas con z-index 900, aria-hidden y pointer-events none', () => {
    assert.ok(js.includes("const CANVAS_ID = 'jesha-snow-canvas'"))
    const fn = cuerpo('iniciar')
    assert.ok(fn.includes("canvas.id = CANVAS_ID"))
    assert.ok(fn.includes("canvas.setAttribute('aria-hidden', 'true')"))
    assert.ok(fn.includes('pointer-events:none'))
    assert.ok(fn.includes('z-index:900'))
  })

  it('normaliza delta time y limita saltos tras suspensión', () => {
    assert.ok(js.includes('const MAX_DT_S = 0.1'))
    assert.ok(cuerpo('alFrame').includes('Math.min((ts - state.lastFrameTime) / 1000, MAX_DT_S)'))
    assert.ok(js.includes('requestAnimationFrame'))
  })

  it('adapta HiDPI con tope 2 y densidad 28/12 según ancho', () => {
    assert.ok(js.includes('Math.min(window.devicePixelRatio || 1, 2)'))
    assert.ok(cuerpo('cantidadObjetivo').includes('window.innerWidth >= 768 ? 28 : 12'))
  })

  it('respeta prefers-reduced-motion con listener permanente', () => {
    assert.ok(js.includes("matchMedia('(prefers-reduced-motion: reduce)')"))
    assert.ok(cuerpo('init').includes("addEventListener('change', evaluarTemporada)"))
    assert.ok(cuerpo('evaluarTemporada').includes('motionQuery && motionQuery.matches'))
  })

  it('oculta el canvas al imprimir', () => {
    const fn = cuerpo('inyectarEstilos')
    assert.ok(fn.includes('@media print'))
    assert.ok(fn.includes("@media print { #' + CANVAS_ID"), 'selector del canvas')
    assert.ok(fn.includes('display: none !important'))
    assert.ok(js.includes("document.getElementById(STYLE_ID)"), 'inyección única')
  })

  it('lee el tema de data-theme con observer acotado', () => {
    const fn = cuerpo('iniciar')
    assert.ok(fn.includes("attributeFilter: ['data-theme']"))
    assert.ok(fn.includes('jesha:themechange'))
    const tema = cuerpo('aplicarTema')
    assert.ok(tema.includes("getAttribute('data-theme') === 'light'"))
  })

  it('usa sprite cache offscreen de copos de 6 puntas y lo limpia en detener()', () => {
    const cristal = cuerpo('dibujarCristalOffscreen')
    assert.ok(cristal.includes("document.createElement('canvas')"))
    assert.ok(cristal.includes('k < 6'), 'debe dibujar simetría hexagonal de 6 puntas')
    assert.ok(cristal.includes('Math.PI / 3'))
    const cache = cuerpo('construirSprites')
    assert.ok(cache.includes('Math.min(window.devicePixelRatio || 1, 2)'))
    assert.ok(cache.includes('state.sprites ='))
    const stop = cuerpo('detener')
    assert.ok(stop.includes('state.sprites.length = 0'), 'detener() debe liberar el caché de sprites')
  })

  it('rota copos normalizados por dt y renderiza con drawImage', () => {
    const particula = cuerpo('crearParticula')
    assert.ok(particula.includes('angle:'))
    assert.ok(particula.includes('spin:'))
    assert.ok(particula.includes('spriteIndex:'))
    const frame = cuerpo('alFrame')
    assert.ok(frame.includes('p.angle += p.spin * dt'))
    assert.ok(frame.includes('ctx.rotate(p.angle)'))
    assert.ok(frame.includes('ctx.drawImage(sprite,'))
    assert.ok(!frame.includes('ctx.arc('), 'alFrame debe usar sprites offscreen y no círculos arc')
  })

  it('reconstruye el caché de sprites al cambiar el tema y usa color claro legible', () => {
    const tema = cuerpo('aplicarTema')
    assert.ok(tema.includes('construirSprites()'))
    assert.ok(tema.includes('COLOR_LIGHT'))
    assert.ok(!js.includes('COLOR_LIGHT = [255, 255, 255]'), 'COLOR_LIGHT no debe ser blanco')
    const inicio = cuerpo('iniciar')
    assert.ok(inicio.includes('aplicarTema()'))
  })
})

describe('seasonal-snow: API de depuración', { concurrency: 1 }, () => {
  it('expone solo simulateDate y reset, no enumerable', () => {
    assert.ok(js.includes("Object.defineProperty(window, '__jeshaSnowDebug'"))
    assert.ok(js.includes('enumerable: false'))
    const bloque = js.slice(js.indexOf("'__jeshaSnowDebug'"))
    assert.ok(bloque.includes('simulateDate: simulateDate'))
    assert.ok(bloque.includes('reset: resetDebug'))
    assert.equal((js.match(/function simulateDate\(/g) || []).length, 1)
    assert.equal((js.match(/function resetDebug\(/g) || []).length, 1)
  })

  it('simulateDate valida la fecha y reevalúa sin tocar el reloj real', () => {
    const fn = cuerpo('simulateDate')
    assert.ok(fn.includes('isNaN(d.getTime())'))
    assert.ok(fn.includes('simulatedDate = d'))
    assert.ok(fn.includes('evaluarTemporada()'))
    assert.ok(fn.includes('programarTemporada()'))
    assert.ok(!fn.includes('Date.now ='), 'nunca mutar el reloj global')
    const reset = cuerpo('resetDebug')
    assert.ok(reset.includes('simulatedDate = null'))
    assert.ok(reset.includes('evaluarTemporada()'))
  })
})

describe('seasonal-snow: integración', { concurrency: 1 }, () => {
  it('las 25 interfaces funcionales cargan el módulo', () => {
    for (const pagina of PAGINAS) {
      const html = read(pagina)
      assert.ok(html.includes('src="seasonal-snow.js"'), `falta seasonal-snow.js en ${pagina}`)
    }
    assert.equal(PAGINAS.length, 26)
  })

  it('el módulo se carga antes del script de página', () => {
    for (const [pagina, script] of Object.entries(SCRIPT_PAGINA)) {
      const html = read(pagina)
      assert.ok(
        html.indexOf('seasonal-snow.js') < html.indexOf(`src="${script}"`),
        `orden incorrecto en ${pagina}`
      )
    }
  })

  it('no se inyecta en index ni en fragmentos de sidebar', () => {
    for (const archivo of ['index.html', 'sidebar.html', 'platform-sidebar.html']) {
      assert.ok(!read(archivo).includes('seasonal-snow.js'), `no debe estar en ${archivo}`)
    }
  })

  it('está en ambas whitelists de build', () => {
    assert.ok(read('build-frontend.ps1').includes('"seasonal-snow.js"'))
    assert.ok(read('build-frontend.sh').includes('seasonal-snow.js'))
  })
})
