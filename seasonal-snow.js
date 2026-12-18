// ════════════════════════════════════════════════════
//  SEASONAL-SNOW.JS — Efecto de nieve navideña automático
//
//  • Activo únicamente en diciembre (mes local = 11), todo año.
//  • Programador recursivo con setTimeout: frontera exacta de temporada
//    (1-dic / 1-ene 00:00 hora local) y chequeo de calendario cada ≤15 min
//    para detectar cambios manuales de reloj o zona horaria.
//  • Un solo temporizador de temporada (seasonTimer): NUNCA se limpia en
//    stop(). El temporizador de resize (resizeTimer) pertenece al canvas
//    y sí se limpia en stop().
//  • simulateDate() solo afecta la fecha de evaluación visual; el programador
//    de producción usa siempre el reloj real del dispositivo.
//  • start()/stop() idempotentes, una sola instancia por documento,
//    pausa en pestaña oculta, respeto a prefers-reduced-motion.
//  • Tema: evento jesha:themechange + MutationObserver(data-theme).
//  • Sin dependencias, sin CDN, sin botones ni configuración.
// ════════════════════════════════════════════════════
;(function () {
  'use strict'

  // Guarda contra carga duplicada del script en el mismo documento:
  // la segunda ejecución no registra listeners ni temporizadores.
  if (window.__JESHA_SNOW_INSTALLED__) return
  window.__JESHA_SNOW_INSTALLED__ = true

  const CANVAS_ID = 'jesha-snow-canvas'
  const STYLE_ID = 'jesha-snow-style'
  // Límite seguro de setTimeout (2^31 - 1 ms) con margen de seguridad
  const MAX_SLEEP_MS = 2147483647 - 60000
  // Chequeo máximo del calendario: detecta cambios de reloj/zona horaria
  const MAX_CHECK_MS = 15 * 60 * 1000
  const RESIZE_DEBOUNCE_MS = 150
  const MAX_DT_S = 0.1 // clamp de delta time tras suspensión
  const COLOR_DARK = [255, 255, 255]
  const COLOR_LIGHT = [130, 160, 195]

  // ── Estado del canvas (solo existe mientras el efecto está montado) ──
  const state = {
    running: false,
    canvas: null,
    ctx: null,
    particles: [],
    rafId: null,
    lastFrameTime: null,
    width: 0,
    height: 0,
    colorRGB: COLOR_DARK,
    resizeTimer: null, // pertenece al canvas → se limpia en detener()
    observer: null,
    themeHandler: null,
  }

  // Pertenece al programador anual → NUNCA se limpia en detener()
  let seasonTimer = null
  // Fecha simulada (solo depuración visual); el scheduler usa reloj real
  let simulatedDate = null
  let motionQuery = null

  // ════════════════════════════════════════════════════
  //  TEMPORADA — función pura (mes local del dispositivo)
  // ════════════════════════════════════════════════════
  function esTemporadaNavidena(fecha) {
    const f = fecha || new Date()
    return f.getMonth() === 11
  }

  // Fecha usada para EVALUAR el estado visual (simulada o real)
  function getFechaEvaluacion() {
    return simulatedDate ? new Date(simulatedDate.getTime()) : new Date()
  }

  // ════════════════════════════════════════════════════
  //  PROGRAMADOR DE TEMPORADA (reloj real del dispositivo)
  // ════════════════════════════════════════════════════
  function calcularProximaFrontera(ahora) {
    const anio = ahora.getFullYear()
    const inicioDiciembre = new Date(anio, 11, 1, 0, 0, 0, 0)
    if (ahora < inicioDiciembre) return inicioDiciembre
    return new Date(anio + 1, 0, 1, 0, 0, 0, 0)
  }

  // Un único setTimeout recursivo: duerme hasta la frontera si está a
  // ≤15 min (transición precisa) o 15 min si está lejos (reconciliación
  // de cambios de reloj), siempre por debajo del límite seguro.
  function programarTemporada() {
    if (seasonTimer !== null) {
      clearTimeout(seasonTimer)
      seasonTimer = null
    }
    const ahoraReal = new Date() // reloj real SIEMPRE (nunca el simulado)
    const frontera = calcularProximaFrontera(ahoraReal)
    let restante = frontera.getTime() - ahoraReal.getTime()
    if (restante < 0) restante = 0
    const espera = Math.min(restante, MAX_CHECK_MS, MAX_SLEEP_MS)
    seasonTimer = setTimeout(alOnSeasonTimer, espera)
  }

  function alOnSeasonTimer() {
    seasonTimer = null
    evaluarTemporada()
    programarTemporada()
  }

  // ════════════════════════════════════════════════════
  //  MÁQUINA DE ESTADOS
  // ════════════════════════════════════════════════════
  function evaluarTemporada() {
    const enTemporada = esTemporadaNavidena(getFechaEvaluacion())
    const reducido = Boolean(motionQuery && motionQuery.matches)
    if (enTemporada && !reducido) iniciar()
    else detener()
  }

  // Inicialización idempotente: una sola instancia, un solo canvas,
  // un solo ciclo de animación, un solo juego de listeners.
  function iniciar() {
    if (state.running) return
    if (!document.body) return

    // Elimina cualquier canvas huérfano para garantizar unicidad
    const huérfano = document.getElementById(CANVAS_ID)
    if (huérfano) huérfano.remove()

    const canvas = document.createElement('canvas')
    canvas.id = CANVAS_ID
    canvas.setAttribute('aria-hidden', 'true')
    canvas.style.cssText =
      'position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;' +
      'user-select:none;display:block;z-index:900;'
    document.body.appendChild(canvas)

    state.canvas = canvas
    state.ctx = canvas.getContext('2d')
    state.running = true

    ajustarTamano()
    window.addEventListener('resize', onResize)

    state.themeHandler = onTemaCambiado
    window.addEventListener('jesha:themechange', state.themeHandler)
    state.observer = new MutationObserver(onTemaCambiado)
    state.observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    })
    aplicarTema()

    if (document.visibilityState === 'visible') reanudarAnimacion()
  }

  // Desmontaje completo e idempotente. NO toca seasonTimer (el programador
  // anual debe seguir vivo para reactivar la nieve el próximo diciembre)
  // ni los listeners globales (calendario, foco, prefers-reduced-motion).
  function detener() {
    if (state.rafId !== null) {
      cancelAnimationFrame(state.rafId)
      state.rafId = null
    }
    state.lastFrameTime = null

    if (state.resizeTimer !== null) {
      clearTimeout(state.resizeTimer)
      state.resizeTimer = null
    }
    window.removeEventListener('resize', onResize)

    if (state.observer) {
      state.observer.disconnect()
      state.observer = null
    }
    if (state.themeHandler) {
      window.removeEventListener('jesha:themechange', state.themeHandler)
      state.themeHandler = null
    }

    if (state.canvas) {
      state.canvas.remove()
      state.canvas = null
    }
    state.ctx = null
    state.particles.length = 0
    state.width = 0
    state.height = 0
    state.running = false
  }

  function pausarAnimacion() {
    if (state.rafId !== null) {
      cancelAnimationFrame(state.rafId)
      state.rafId = null
    }
    state.lastFrameTime = null
  }

  function reanudarAnimacion() {
    if (!state.running || state.rafId !== null) return
    if (document.visibilityState !== 'visible') return
    if (motionQuery && motionQuery.matches) return
    // Sin salto tras suspensión: el primer frame calcula dt = 0
    state.lastFrameTime = null
    state.rafId = requestAnimationFrame(alFrame)
  }

  // Teardown total (solo para uso explícito; el flujo automático usa detener)
  function destruir() {
    detener()
    if (seasonTimer !== null) {
      clearTimeout(seasonTimer)
      seasonTimer = null
    }
    if (motionQuery) {
      if (motionQuery.removeEventListener) motionQuery.removeEventListener('change', evaluarTemporada)
      else if (motionQuery.removeListener) motionQuery.removeListener(evaluarTemporada)
    }
    document.removeEventListener('visibilitychange', alVisibilidad)
    window.removeEventListener('focus', reconciliar)
    window.removeEventListener('pageshow', reconciliar)
    window.__JESHA_SNOW_INSTALLED__ = false
  }

  // ════════════════════════════════════════════════════
  //  RECONCILIACIÓN — reloj, zona horaria, pestaña, foco
  // ════════════════════════════════════════════════════
  function reconciliar() {
    evaluarTemporada()
    programarTemporada()
    if (state.running && document.visibilityState === 'visible') {
      reanudarAnimacion()
    }
  }

  function alVisibilidad() {
    if (document.visibilityState === 'visible') {
      reconciliar()
    } else if (state.running) {
      pausarAnimacion()
    }
  }

  // ════════════════════════════════════════════════════
  //  RENDER — canvas, partículas, delta time, HiDPI
  // ════════════════════════════════════════════════════
  function cantidadObjetivo() {
    return window.innerWidth >= 768 ? 28 : 12
  }

  function crearParticula(conYAleatoria) {
    return {
      x: Math.random() * state.width,
      y: conYAleatoria ? Math.random() * state.height : -4 - Math.random() * 40,
      radius: 1.2 + Math.random() * 1.8, // 1.2 – 3 px
      opacity: 0.14 + Math.random() * 0.22, // 0.14 – 0.36
      // 0.25–0.80 px/frame a 60 Hz → px/segundo (normalizado con delta time)
      velocidadY: (0.25 + Math.random() * 0.55) * 60,
      swayAmp: 2 + Math.random() * 6,
      swaySpeed: 0.6 + Math.random() * 0.9,
      swayPhase: Math.random() * Math.PI * 2,
    }
  }

  function reiniciarParticula(p, desdeArriba) {
    p.x = Math.random() * state.width
    p.y = desdeArriba ? -4 - Math.random() * 40 : Math.random() * state.height
  }

  function ajustarParticulas() {
    const objetivo = cantidadObjetivo()
    while (state.particles.length > objetivo) state.particles.pop()
    while (state.particles.length < objetivo) {
      state.particles.push(crearParticula(state.particles.length > 0))
    }
  }

  function ajustarTamano() {
    if (!state.canvas || !state.ctx) return
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    state.width = window.innerWidth
    state.height = window.innerHeight
    state.canvas.width = Math.round(state.width * dpr)
    state.canvas.height = Math.round(state.height * dpr)
    state.ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ajustarParticulas()
  }

  function onResize() {
    if (state.resizeTimer !== null) clearTimeout(state.resizeTimer)
    state.resizeTimer = setTimeout(() => {
      state.resizeTimer = null
      if (!state.running) return
      ajustarTamano()
    }, RESIZE_DEBOUNCE_MS)
  }

  function alFrame(ts) {
    state.rafId = null
    if (!state.running || document.visibilityState !== 'visible') return
    const ctx = state.ctx
    if (!ctx) return

    let dt = 0
    if (state.lastFrameTime !== null) {
      dt = Math.min((ts - state.lastFrameTime) / 1000, MAX_DT_S)
    }
    state.lastFrameTime = ts

    ctx.clearRect(0, 0, state.width, state.height)
    const rgb = state.colorRGB
    const colorBase = rgb[0] + ',' + rgb[1] + ',' + rgb[2]

    for (let i = 0; i < state.particles.length; i++) {
      const p = state.particles[i]
      p.y += p.velocidadY * dt
      p.x += Math.sin((ts / 1000) * p.swaySpeed + p.swayPhase) * p.swayAmp * dt

      if (p.y - p.radius > state.height) reiniciarParticula(p, true)
      if (p.x < -p.radius) p.x = state.width + p.radius
      else if (p.x > state.width + p.radius) p.x = -p.radius

      ctx.fillStyle = 'rgba(' + colorBase + ',' + p.opacity + ')'
      ctx.beginPath()
      ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2)
      ctx.fill()
    }

    state.rafId = requestAnimationFrame(alFrame)
  }

  // ════════════════════════════════════════════════════
  //  TEMA (jesha:themechange + MutationObserver de data-theme)
  // ════════════════════════════════════════════════════
  function aplicarTema() {
    const claro = document.documentElement.getAttribute('data-theme') === 'light'
    state.colorRGB = claro ? COLOR_LIGHT : COLOR_DARK
  }

  function onTemaCambiado() {
    aplicarTema()
  }

  // ════════════════════════════════════════════════════
  //  ESTILO DE IMPRESIÓN (inyectado una sola vez)
  // ════════════════════════════════════════════════════
  function inyectarEstilos() {
    if (document.getElementById(STYLE_ID)) return
    const style = document.createElement('style')
    style.id = STYLE_ID
    style.textContent =
      '@media print { #' + CANVAS_ID + ' { display: none !important; } }'
    ;(document.head || document.body).appendChild(style)
  }

  // ════════════════════════════════════════════════════
  //  INICIALIZACIÓN (una sola vez por documento)
  // ════════════════════════════════════════════════════
  function init() {
    inyectarEstilos()

    // Preferencia de movimiento: listener PERMANENTE aunque no haya
    // canvas, para detectar cambios con la página abierta en cualquier mes.
    if (motionQuery) {
      if (motionQuery.addEventListener) motionQuery.addEventListener('change', evaluarTemporada)
      else if (motionQuery.addListener) motionQuery.addListener(evaluarTemporada)
    }

    document.addEventListener('visibilitychange', alVisibilidad)
    window.addEventListener('focus', reconciliar)
    window.addEventListener('pageshow', reconciliar)

    evaluarTemporada()
    programarTemporada()
  }

  motionQuery = window.matchMedia
    ? window.matchMedia('(prefers-reduced-motion: reduce)')
    : null

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true })
  } else {
    init()
  }

  // ════════════════════════════════════════════════════
  //  DEPURACIÓN — window.__jeshaSnowDebug (no enumerable)
  //  simulateDate() cambia SOLO la fecha de evaluación visual;
  //  el programador anual continúa usando el reloj real.
  // ════════════════════════════════════════════════════
  function simulateDate(iso) {
    if (typeof iso !== 'string') {
      throw new Error('simulateDate: se espera una fecha ISO en texto, ej. "2027-12-01T00:01:00"')
    }
    const d = new Date(iso)
    if (isNaN(d.getTime())) {
      throw new Error('simulateDate: fecha inválida → ' + iso)
    }
    simulatedDate = d
    evaluarTemporada()
    programarTemporada()
  }

  function resetDebug() {
    simulatedDate = null
    evaluarTemporada()
    programarTemporada()
  }

  Object.defineProperty(window, '__jeshaSnowDebug', {
    value: Object.freeze({ simulateDate: simulateDate, reset: resetDebug }),
    enumerable: false,
    writable: false,
    configurable: true,
  })
})()
