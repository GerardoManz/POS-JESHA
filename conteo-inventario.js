// ════════════════════════════════════════════════════════════════════
//  CONTEO-INVENTARIO.JS — Frontend Modo Conteo de Inventario (JESHA)
// ════════════════════════════════════════════════════════════════════
;(function () {
  'use strict'

  const API_URL = window.__JESHA_API_URL__ || 'http://localhost:3000'
  const ROLES_ADMIN = new Set(['SUPERADMIN', 'ADMIN_SUCURSAL', 'PLATFORM_ADMIN'])
  const usuario = window.jeshaSession?.getUsuario() || {}
  const rolActual = window.jeshaSession?.getEffectiveRol?.() || usuario.rol || 'EMPLEADO'
  const ES_ADMIN = ROLES_ADMIN.has(rolActual)
  const ES_PRECIOS = rolActual === 'PRECIOS'

  let sesionActiva = null
  let productoSeleccionado = null
  let modoCaptura = 'REEMPLAZAR'
  let filtroActual = 'PENDIENTES'
  let paginaActual = 1
  let totalPaginas = 1
  let debounceTimer = null
  let departamentosCache = null
  let categoriasCache = null
  let usoCalcEmpaque = false

  const CATALOGO_VENTA_FALLBACK = [
    { valor: 'PZA', label: 'pza' }, { valor: 'KG', label: 'kg' }, { valor: 'MT', label: 'm' },
    { valor: 'LT', label: 'L' }, { valor: 'CAJA', label: 'caja' }, { valor: 'BOLSA', label: 'bolsa' },
    { valor: 'PAQUETE', label: 'paquete' }, { valor: 'ROLLO', label: 'rollo' }, { valor: 'PAR', label: 'par' }
  ]
  const CATALOGO_COMPRA_FALLBACK = [
    { valor: 'CAJA', label: 'caja' }, { valor: 'BOLSA', label: 'bolsa' }, { valor: 'PAQUETE', label: 'paquete' },
    { valor: 'ROLLO', label: 'rollo' }, { valor: 'BULTO', label: 'bulto' }, { valor: 'PZA', label: 'pza' },
    { valor: 'KG', label: 'kg' }, { valor: 'MT', label: 'm' }
  ]

  function getCatalogosUnidades() {
    const c = sesionActiva?.catalogosUnidades
    return {
      venta: Array.isArray(c?.venta) && c.venta.length > 0 ? c.venta : CATALOGO_VENTA_FALLBACK,
      compra: Array.isArray(c?.compra) && c.compra.length > 0 ? c.compra : CATALOGO_COMPRA_FALLBACK
    }
  }

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
  }

  function fmtStock(val) {
    if (val === null || val === undefined) return '—'
    const n = Number(val)
    if (!Number.isFinite(n)) return '—'
    return Number.isInteger(n) ? String(n) : n.toFixed(3).replace(/\.?0+$/, '')
  }

  function fmtPrecio(val) {
    const n = Number(val)
    return Number.isFinite(n) ? `$${n.toFixed(2)}` : '$0.00'
  }

  function cardImageUrl(raw) {
    if (!raw) return ''
    try {
      const url = new URL(raw, API_URL)
      if (url.hostname.includes('cloudinary') && !url.href.includes('/upload/c_pad,')) {
        const parts = url.href.split('/upload/')
        if (parts.length === 2) return `${parts[0]}/upload/c_pad,w_400,h_300,f_auto,q_auto/${parts[1]}`
      }
      return url.href
    } catch {
      return ''
    }
  }

  function placeholderImgHtml(texto = 'Sin imagen') {
    return `
      <div class="conteo-card-placeholder">
        <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
          <rect x="3" y="3" width="18" height="18" rx="2" ry="2"/>
          <circle cx="8.5" cy="8.5" r="1.5"/>
          <polyline points="21 15 16 10 5 21"/>
        </svg>
        <span>${esc(texto)}</span>
      </div>
    `
  }

  function puedeEditarOpcionalesCompletos() {
    return ES_ADMIN || Boolean(sesionActiva?.permitirReacomodo)
  }

  function puedeEditarPrecioVenta() {
    return ES_ADMIN || ES_PRECIOS || Boolean(sesionActiva?.permitirReacomodo)
  }

  async function apiJson(path, options = {}) {
    const headers = new Headers(options.headers || {})
    if (!(options.body instanceof FormData) && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json')
    }
    const res = await fetch(`${API_URL}${path}`, { ...options, headers })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) {
      const err = new Error(data.error || `Error HTTP ${res.status}`)
      err.status = res.status
      err.codigo = data.codigo
      err.campo = data.campo || null
      throw err
    }
    return data
  }

  function actualizarEstadoRed() {
    const badge = document.getElementById('conteo-red-badge')
    if (badge) badge.style.display = navigator.onLine ? 'none' : 'inline-flex'
  }

  document.addEventListener('DOMContentLoaded', async () => {
    window.addEventListener('online', actualizarEstadoRed)
    window.addEventListener('offline', actualizarEstadoRed)
    actualizarEstadoRed()

    configurarEventos()
    await cargarEstadoInicial()
  })

  function configurarEventos() {
    document.getElementById('form-iniciar-conteo')?.addEventListener('submit', onIniciarConteo)
    document.getElementById('btn-refrescar-estado')?.addEventListener('click', cargarEstadoInicial)

    document.getElementById('switch-ciego-vivo')?.addEventListener('change', (e) => actualizarConfiguracionVivo({ conteoCiego: e.target.checked }))
    document.getElementById('switch-reacomodo-vivo')?.addEventListener('change', (e) => actualizarConfiguracionVivo({ permitirReacomodo: e.target.checked }))

    document.querySelectorAll('.conteo-tab').forEach(btn => {
      btn.addEventListener('click', () => cambiarTab(btn.dataset.tab))
    })

    const searchInput = document.getElementById('conteo-search-input')
    searchInput?.addEventListener('input', () => {
      clearTimeout(debounceTimer)
      debounceTimer = setTimeout(() => { paginaActual = 1; buscarProductos(false) }, 300)
    })
    searchInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault()
        clearTimeout(debounceTimer)
        paginaActual = 1
        buscarProductos(true)
      }
    })

    document.querySelectorAll('.conteo-pill').forEach(pill => {
      pill.addEventListener('click', () => {
        document.querySelectorAll('.conteo-pill').forEach(p => p.classList.remove('active'))
        pill.classList.add('active')
        filtroActual = pill.dataset.filtro
        paginaActual = 1
        buscarProductos(false)
      })
    })

    document.getElementById('btn-conteo-prev')?.addEventListener('click', () => {
      if (paginaActual > 1) { paginaActual--; buscarProductos(false) }
    })
    document.getElementById('btn-conteo-next')?.addEventListener('click', () => {
      if (paginaActual < totalPaginas) { paginaActual++; buscarProductos(false) }
    })

    document.getElementById('btn-anotar-no-encontrado')?.addEventListener('click', abrirModalNoEncontrado)
    document.getElementById('btn-cerrar-modal-ne')?.addEventListener('click', cerrarModalNoEncontrado)
    document.getElementById('btn-cancelar-modal-ne')?.addEventListener('click', cerrarModalNoEncontrado)
    document.getElementById('form-no-encontrado')?.addEventListener('submit', onGuardarNoEncontrado)

    document.getElementById('modal-captura')?.addEventListener('click', (e) => {
      if (e.target.id === 'modal-captura') cerrarModalCaptura()
    })
    document.getElementById('modal-guardar-conteo')?.addEventListener('click', (e) => {
      if (e.target.id === 'modal-guardar-conteo') cerrarModalGuardarConteo()
    })
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        cerrarModalCaptura()
        cerrarModalNoEncontrado()
        cerrarModalGuardarConteo()
      }
    })

    document.getElementById('btn-aplicar-todos')?.addEventListener('click', onAplicarTodos)
    document.getElementById('btn-exportar-conteo')?.addEventListener('click', onExportarExcel)
    document.getElementById('btn-guardar-conteo-header')?.addEventListener('click', abrirModalGuardarConteo)
    document.getElementById('btn-cerrar-conteo')?.addEventListener('click', abrirModalGuardarConteo)
    document.getElementById('btn-cerrar-modal-guardar')?.addEventListener('click', cerrarModalGuardarConteo)
    document.getElementById('btn-cancelar-modal-guardar')?.addEventListener('click', cerrarModalGuardarConteo)
    document.getElementById('form-guardar-conteo')?.addEventListener('submit', onConfirmarGuardarConteo)
    document.getElementById('btn-cancelar-conteo')?.addEventListener('click', onCancelarConteo)

    configurarVozConteo()
  }

  function configurarVozConteo() {
    const btn = document.getElementById('btn-voz-conteo')
    const input = document.getElementById('conteo-search-input')
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition
    if (!btn || !input || !SpeechRec) return
    btn.hidden = false
    const rec = new SpeechRec()
    rec.lang = 'es-MX'
    rec.interimResults = false
    rec.onresult = (ev) => {
      const texto = ev.results?.[0]?.[0]?.transcript?.trim()
      if (texto) {
        input.value = texto
        paginaActual = 1
        buscarProductos(false)
      }
    }
    btn.addEventListener('click', () => { try { rec.start() } catch {} })
  }

  async function cargarEstadoInicial() {
    try {
      const resp = await apiJson('/inventario/conteos/activo')
      sesionActiva = resp.data
      if (sesionActiva) {
        mostrarVistaSesionActiva()
      } else {
        await mostrarVistaSinSesion()
      }
    } catch (err) {
      window.jeshaToast?.(window.jeshaMensajeSeguro?.(err.message, 'No fue posible cargar el conteo.'), 'error')
    }
  }

  async function mostrarVistaSinSesion() {
    document.getElementById('vista-sesion-activa').style.display = 'none'
    document.getElementById('vista-sin-sesion').style.display = 'flex'

    if (ES_ADMIN) {
      document.getElementById('panel-iniciar-conteo').style.display = 'block'
      document.getElementById('panel-operativo-sin-sesion').style.display = 'none'
      document.getElementById('inicio-nombre').value = `Conteo físico ${new Date().toLocaleDateString('es-MX')}`
      await cargarHistorialConteos()
    } else {
      document.getElementById('panel-iniciar-conteo').style.display = 'none'
      document.getElementById('panel-operativo-sin-sesion').style.display = 'flex'
      document.getElementById('panel-historial-conteos').style.display = 'none'
    }
  }

  async function cargarHistorialConteos() {
    try {
      const resp = await apiJson('/inventario/conteos')
      const lista = resp.data || []
      const panel = document.getElementById('panel-historial-conteos')
      const cont = document.getElementById('historial-conteos-lista')
      panel.style.display = 'block'
      if (lista.length === 0) {
        cont.innerHTML = '<p class="conteo-muted">Aún no hay conteos registrados en esta sucursal.</p>'
        return
      }
      cont.innerHTML = lista.map(c => `
        <div class="conteo-surface conteo-row-card">
          <div>
            <strong>${esc(c.folio)}</strong> · ${esc(c.nombre)}
            <div class="conteo-muted">${esc(c.estado)} · ${c._count?.detalles || 0} contados · ${new Date(c.creadoEn).toLocaleDateString('es-MX')}</div>
          </div>
          <button type="button" class="btn-secondary" data-export-id="${c.id}" data-export-folio="${esc(c.folio)}">Exportar Excel</button>
        </div>
      `).join('')
      cont.querySelectorAll('[data-export-id]').forEach(btn => {
        btn.addEventListener('click', () => descargarExcelPorId(btn.dataset.exportId, btn.dataset.exportFolio))
      })
    } catch {}
  }

  async function onIniciarConteo(e) {
    e.preventDefault()
    try {
      const body = {
        nombre: document.getElementById('inicio-nombre').value.trim(),
        notas: document.getElementById('inicio-notas').value.trim(),
        conteoCiego: document.getElementById('inicio-ciego').checked,
        permitirReacomodo: document.getElementById('inicio-reacomodo').checked
      }
      await apiJson('/inventario/conteos', { method: 'POST', body: JSON.stringify(body) })
      window.Sonidos?.play('success')
      window.jeshaToast?.('Sesión de conteo iniciada', 'success')
      await cargarEstadoInicial()
    } catch (err) {
      window.Sonidos?.play('error')
      window.jeshaToast?.(window.jeshaMensajeSeguro?.(err.message, 'No fue posible iniciar el conteo.'), 'error')
    }
  }

  function mostrarVistaSesionActiva() {
    document.getElementById('vista-sin-sesion').style.display = 'none'
    document.getElementById('vista-sesion-activa').style.display = 'block'

    document.getElementById('sesion-folio').textContent = sesionActiva.folio
    document.getElementById('sesion-nombre').textContent = sesionActiva.nombre

    const ocultarDif = !ES_ADMIN && sesionActiva.conteoCiego
    document.getElementById('badge-ciego').style.display = sesionActiva.conteoCiego ? 'inline-flex' : 'none'
    document.getElementById('badge-reacomodo').style.display = sesionActiva.permitirReacomodo ? 'inline-flex' : 'none'
    document.getElementById('kpi-diferencias-wrap').style.display = ocultarDif ? 'none' : 'flex'
    document.getElementById('pill-con-diferencia').style.display = ocultarDif ? 'none' : 'inline-flex'

    if (ES_ADMIN) {
      document.getElementById('controles-admin-sesion').style.display = 'flex'
      document.getElementById('tab-diferencias-btn').style.display = 'inline-flex'
      document.getElementById('switch-ciego-vivo').checked = Boolean(sesionActiva.conteoCiego)
      document.getElementById('switch-reacomodo-vivo').checked = Boolean(sesionActiva.permitirReacomodo)
    }

    pintarResumen(sesionActiva.resumen)
    pintarUltimosContados(sesionActiva.ultimosContados || [])
    pintarNoEncontrados()
    buscarProductos(false)
    document.getElementById('conteo-search-input')?.focus()
  }

  function pintarResumen(r) {
    if (!r) return
    if (sesionActiva) sesionActiva.resumen = r
    const pct = Number.isFinite(r.progresoPct) ? r.progresoPct : 0
    document.getElementById('conteo-progress-fill').style.width = `${pct}%`
    document.getElementById('conteo-progress-pct').textContent = `${pct}%`
    document.getElementById('kpi-contados').textContent = r.contados ?? 0
    document.getElementById('kpi-pendientes').textContent = r.pendientes ?? 0
    document.getElementById('kpi-pendientes-stock').textContent = r.pendientesConStock ?? 0
    document.getElementById('kpi-diferencias').textContent = r.conDiferencia ?? 0
  }

  function pintarUltimosContados(items) {
    const wrap = document.getElementById('ultimos-contados-wrap')
    const chips = document.getElementById('ultimos-contados-chips')
    if (!items || items.length === 0) { wrap.style.display = 'none'; return }
    wrap.style.display = 'flex'
    chips.innerHTML = items.map(u => `
      <button type="button" class="conteo-ultimo-chip" data-codigo="${esc(u.codigoInterno || u.nombre)}">
        ${esc(u.nombre)} · <strong>${fmtStock(u.stockContado)} ${esc(u.unidadVenta)}</strong>
      </button>
    `).join('')
    chips.querySelectorAll('.conteo-ultimo-chip').forEach(btn => {
      btn.addEventListener('click', () => {
        const input = document.getElementById('conteo-search-input')
        input.value = btn.dataset.codigo
        paginaActual = 1
        buscarProductos(true)
      })
    })
  }

  async function actualizarConfiguracionVivo(patch) {
    try {
      const resp = await apiJson(`/inventario/conteos/${sesionActiva.id}/configuracion`, {
        method: 'PATCH',
        body: JSON.stringify(patch)
      })
      sesionActiva.conteoCiego = resp.data.conteoCiego
      sesionActiva.permitirReacomodo = resp.data.permitirReacomodo
      mostrarVistaSesionActiva()
      window.jeshaToast?.('Configuración actualizada', 'success')
    } catch (err) {
      window.jeshaToast?.(window.jeshaMensajeSeguro?.(err.message, 'Error al actualizar configuración.'), 'error')
    }
  }

  async function buscarProductos(desdeEnter) {
    if (!sesionActiva) return
    const q = document.getElementById('conteo-search-input')?.value?.trim() || ''
    const params = new URLSearchParams({ q, filtro: filtroActual, page: String(paginaActual), limit: '30' })
    try {
      const resp = await apiJson(`/inventario/conteos/${sesionActiva.id}/buscar?${params}`)
      const items = resp.data || []
      totalPaginas = resp.paginacion?.totalPaginas || 1
      renderResultados(items)
      renderPaginacion()

      if (desdeEnter && resp.matchExacto && items.length === 1) {
        abrirModalCaptura(items[0])
      } else if (desdeEnter && items.length === 0 && q) {
        window.Sonidos?.play('error')
        navigator.vibrate?.(40)
      }
    } catch (err) {
      window.jeshaToast?.(window.jeshaMensajeSeguro?.(err.message, 'No fue posible buscar productos.'), 'error')
    }
  }

  function estadoVisualCard(p) {
    if (!p.conteo) return { cardClass: 'estado-pendiente', pillClass: 'pendiente', label: 'Pendiente' }
    if (p.conteo.estado === 'APLICADO') return { cardClass: 'estado-aplicado', pillClass: 'aplicado', label: 'Aplicado' }
    const ocultarDif = !ES_ADMIN && sesionActiva?.conteoCiego
    if (!ocultarDif && p.conteo.diferencia !== null && Number(p.conteo.diferencia) !== 0) {
      return { cardClass: 'estado-diferencia', pillClass: 'diferencia', label: 'Con diferencia' }
    }
    return { cardClass: 'estado-contado', pillClass: 'contado', label: 'Contado' }
  }

  function renderResultados(items) {
    const cont = document.getElementById('conteo-resultados-lista')
    if (items.length === 0) {
      cont.innerHTML = `<div class="conteo-surface conteo-empty-state" style="grid-column:1/-1;"><p class="conteo-muted">${
        sesionActiva?.resumen?.totalElegibles === 0
          ? 'No hay productos físicos activos en esta empresa.'
          : 'No se encontraron productos con este filtro.'
      }</p></div>`
      return
    }

    cont.innerHTML = items.map((p, idx) => {
      const est = estadoVisualCard(p)
      const img = cardImageUrl(p.imagenUrl)
      const depto = p.Categoria?.Departamento?.nombre || ''
      const cat = p.Categoria?.nombre || 'Sin categoría'
      const sinPrecio = !p.precioVenta || Number(p.precioVenta) <= 0
      const mostrarAtajoOk = !p.conteo && (ES_ADMIN || !sesionActiva.conteoCiego) && p.stockActual !== null

      const stockLine = p.stockActual !== null
        ? `<strong>${fmtStock(p.stockActual)} ${esc(p.unidadVenta)}</strong><span>Mín. ${fmtStock(p.stockMinimoAlerta)}</span>`
        : `<strong>Oculto</strong><span>Mín. ${fmtStock(p.stockMinimoAlerta)}</span>`

      const contadoLine = p.conteo
        ? `<div class="conteo-card-contado-line">Contado: ${fmtStock(p.conteo.stockContado)} ${esc(p.unidadVenta)}${p.conteo.contadoPorNombre ? ' · ' + esc(p.conteo.contadoPorNombre) : ''}</div>`
        : ''
      const empaqueTag = (p.unidadCompra && Number(p.factorConversion) > 1)
        ? `<span class="conteo-card-empaque-tag">1 ${esc(p.unidadCompra)} = ${fmtStock(p.factorConversion)} ${esc(p.unidadVenta)}</span>`
        : ''

      return `
        <article class="conteo-card ${est.cardClass}" data-idx="${idx}">
          <div class="conteo-card-image-wrap ${img ? '' : 'no-image'}" data-accion="contar" data-idx="${idx}" role="button" tabindex="0" title="Clic para contar o corregir producto">
            ${img
              ? `<img class="conteo-card-image" src="${esc(img)}" alt="${esc(p.nombre)}" loading="lazy" decoding="async" onerror="this.parentElement.classList.add('no-image');this.outerHTML=${esc(JSON.stringify(placeholderImgHtml('Sin imagen')))}">`
              : placeholderImgHtml('Sin imagen')}
            <div class="conteo-card-badges">
              <span class="stock-pill ${est.pillClass}">${est.label}</span>
              ${p.esGranel ? '<span class="stock-pill granel">Granel</span>' : ''}
            </div>
          </div>

          <div class="conteo-card-body">
            <div class="conteo-card-category">
              ${depto ? `<span>${esc(depto)} ·</span>` : ''}
              <strong>${esc(cat)}</strong>
            </div>
            <h4 class="conteo-card-name" title="${esc(p.nombre)}">${esc(p.nombre)}</h4>
            <div class="conteo-card-codes">
              <span>${esc(p.codigoInterno || '—')}</span>
              ${p.codigoBarras ? `<small>${esc(p.codigoBarras)}</small>` : ''}
            </div>
            ${empaqueTag}
            ${contadoLine}
            <div class="conteo-card-bottom">
              <div>
                <span class="conteo-card-price-label">Precio venta</span>
                <span class="conteo-card-price-val ${sinPrecio ? 'sin-precio' : ''}">${fmtPrecio(p.precioVenta)}</span>
              </div>
              <div class="conteo-card-stock">${stockLine}</div>
            </div>
          </div>

          <div class="conteo-card-actions">
            <button type="button" class="btn-primary" data-accion="contar" data-idx="${idx}">${p.conteo ? 'Recontar' : 'Contar'}</button>
            ${mostrarAtajoOk ? `<button type="button" class="conteo-btn-ok" data-accion="ok" data-idx="${idx}" title="Confirmar stock del sistema">✓ Correcto</button>` : ''}
          </div>
        </article>
      `
    }).join('')

    cont.querySelectorAll('[data-accion="contar"]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation()
        abrirModalCaptura(items[Number(btn.dataset.idx)])
      })
      if (btn.getAttribute('role') === 'button') {
        btn.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            abrirModalCaptura(items[Number(btn.dataset.idx)])
          }
        })
      }
    })
    cont.querySelectorAll('[data-accion="ok"]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation()
        confirmarCorrectoRapido(items[Number(btn.dataset.idx)])
      })
    })
  }

  function renderPaginacion() {
    const wrap = document.getElementById('conteo-paginacion')
    if (totalPaginas <= 1) { wrap.style.display = 'none'; return }
    wrap.style.display = 'flex'
    document.getElementById('conteo-pag-info').textContent = `Página ${paginaActual} de ${totalPaginas}`
    document.getElementById('btn-conteo-prev').disabled = paginaActual <= 1
    document.getElementById('btn-conteo-next').disabled = paginaActual >= totalPaginas
  }

  async function confirmarCorrectoRapido(p) {
    if (!sesionActiva || p.stockActual === null) return
    try {
      const resp = await apiJson(`/inventario/conteos/${sesionActiva.id}/capturar`, {
        method: 'POST',
        body: JSON.stringify({ productoId: p.id, cantidad: p.stockActual, modo: 'REEMPLAZAR' })
      })
      window.Sonidos?.play('success')
      navigator.vibrate?.(40)
      window.jeshaToast?.(`${p.nombre}: confirmado (${fmtStock(p.stockActual)} ${p.unidadVenta})`, 'success', 1800)
      pintarResumen(resp.resumen)
      await cargarUltimosYLista()
    } catch (err) {
      window.Sonidos?.play('error')
      window.jeshaToast?.(window.jeshaMensajeSeguro?.(err.message, 'Error al confirmar.'), 'error')
    }
  }

  async function abrirModalCaptura(p) {
    productoSeleccionado = p
    modoCaptura = p.conteo ? 'SUMAR' : 'REEMPLAZAR'
    usoCalcEmpaque = false
    if (p.conteo) window.Sonidos?.play('chime')

    const overlay = document.getElementById('modal-captura')
    const card = document.getElementById('modal-captura-card')
    const img = cardImageUrl(p.imagenUrl)

    const mostrarOpcionalesTodos = puedeEditarOpcionalesCompletos()
    const mostrarPrecio = puedeEditarPrecioVenta()
    const mostrarBloqueOpcionales = mostrarOpcionalesTodos || mostrarPrecio
    const catUnidades = getCatalogosUnidades()

    if (mostrarOpcionalesTodos && (!departamentosCache || !categoriasCache)) {
      try {
        const [deps, cats] = await Promise.all([
          apiJson('/productos/departamentos'),
          apiJson('/productos/categorias')
        ])
        departamentosCache = deps.data || []
        categoriasCache = cats.data || []
      } catch {
        departamentosCache = []
        categoriasCache = []
      }
    }

    const inputAttrs = p.esGranel
      ? 'inputmode="decimal" step="0.001" min="0"'
      : 'inputmode="numeric" step="1" min="0"'

    const yaContadoHtml = p.conteo
      ? `<div class="conteo-ya-contado-aviso">Ya contado por <strong>${esc(p.conteo.contadoPorNombre || 'Usuario')}</strong>: <strong>${fmtStock(p.conteo.stockContado)} ${esc(p.unidadVenta)}</strong></div>`
      : ''

    const deptoActual = p.Categoria?.departamentoId || ''
    const tieneEmpaqueInicial = Boolean(p.unidadCompra && Number(p.factorConversion) > 1)
    const factorInicial = tieneEmpaqueInicial ? Number(p.factorConversion) : ''

    card.innerHTML = `
      <div class="conteo-modal-head">
        <h3 id="modal-captura-titulo">${p.conteo ? 'Recontar producto' : 'Contar producto'}</h3>
        <button type="button" id="btn-cerrar-modal-captura" class="conteo-modal-close">&times;</button>
      </div>

      <div class="conteo-modal-prod-head">
        ${img
          ? `<img class="conteo-modal-thumb" src="${esc(img)}" alt="${esc(p.nombre)}" loading="lazy" decoding="async" onerror="this.style.display='none'">`
          : ''}
        <div>
          <strong>${esc(p.nombre)}</strong>
          <div class="conteo-muted">${esc(p.Categoria?.Departamento?.nombre || '')}${p.Categoria?.Departamento?.nombre ? ' · ' : ''}${esc(p.Categoria?.nombre || 'Sin categoría')}</div>
        </div>
      </div>

      <div class="conteo-quick-pills">
        <span class="conteo-quick-pill">Clave: <strong>${esc(p.codigoInterno || '—')}</strong></span>
        ${p.codigoBarras ? `<span class="conteo-quick-pill">Barras: <strong>${esc(p.codigoBarras)}</strong></span>` : ''}
        <span class="conteo-quick-pill">Mín: <strong>${fmtStock(p.stockMinimoAlerta)}</strong></span>
        <span class="conteo-quick-pill">Precio: <strong>${fmtPrecio(p.precioVenta)}</strong></span>
      </div>

      <div id="captura-unidad-banner" class="conteo-unidad-banner">
        Contar en: ${esc(p.unidadVenta)} ${p.esGranel ? '· Granel (decimales)' : '· Enteros'}
      </div>

      ${yaContadoHtml}

      ${p.conteo ? `
        <div class="conteo-modo-toggle">
          <button type="button" class="conteo-modo-btn ${modoCaptura === 'SUMAR' ? 'active' : ''}" data-modo="SUMAR">+ Sumar</button>
          <button type="button" class="conteo-modo-btn ${modoCaptura === 'REEMPLAZAR' ? 'active' : ''}" data-modo="REEMPLAZAR">= Reemplazar</button>
        </div>
      ` : ''}

      <div id="captura-calc-empaque" class="conteo-calc-empaque" style="display:${tieneEmpaqueInicial ? 'block' : 'none'};">
        <div class="conteo-calc-title">Calculadora rápida por empaque (opcional)</div>
        <div class="conteo-calc-row">
          <div class="conteo-calc-group">
            <label for="calc-empaques" id="calc-empaques-label">${esc(p.unidadCompra || 'EMPAQUE')} (× ${fmtStock(p.factorConversion || 1)})</label>
            <input type="number" id="calc-empaques" class="conteo-input" inputmode="numeric" step="1" min="0" placeholder="0" />
          </div>
          <span class="conteo-calc-op">+</span>
          <div class="conteo-calc-group">
            <label for="calc-sueltas" id="calc-sueltas-label">Sueltas (${esc(p.unidadVenta)})</label>
            <input type="number" id="calc-sueltas" class="conteo-input" ${inputAttrs} placeholder="0" />
          </div>
          <span class="conteo-calc-op">=</span>
          <div id="calc-total-preview" class="conteo-calc-total">0 ${esc(p.unidadVenta)}</div>
        </div>
      </div>

      <div class="conteo-field">
        <label for="captura-cantidad-input" id="captura-cantidad-label">Cantidad contada (${esc(p.unidadVenta)}) *</label>
        <input type="number" id="captura-cantidad-input" class="conteo-input conteo-cantidad-big" ${inputAttrs} placeholder="0" required />
      </div>

      ${ES_ADMIN ? `
        <label class="conteo-switch-label" style="margin-top:10px;">
          <input type="checkbox" id="chk-aplicar-directo" />
          <span>Aplicar ajuste directo al guardar</span>
        </label>
      ` : ''}

      ${mostrarBloqueOpcionales ? `
        <details id="captura-opcionales-details" class="conteo-opcionales-details">
          <summary>Corregir claves, mínimo, precio, unidades o categoría (opcional)</summary>
          <div class="conteo-opcionales-grid">
            ${mostrarOpcionalesTodos ? `
              <div class="conteo-field">
                <label for="opt-codigo-interno">Clave principal (Código interno)</label>
                <input type="text" id="opt-codigo-interno" class="conteo-input" value="${esc(p.codigoInterno || '')}" />
              </div>
              <div class="conteo-field">
                <label for="opt-codigo-barras">Clave secundaria (Código de barras)</label>
                <input type="text" id="opt-codigo-barras" class="conteo-input" value="${esc(p.codigoBarras || '')}" placeholder="Vacío = sin código" />
              </div>
              <div class="conteo-field">
                <label for="opt-stock-min">Cantidad mínima</label>
                <input type="number" id="opt-stock-min" class="conteo-input" ${inputAttrs} value="${fmtStock(p.stockMinimoAlerta)}" />
              </div>
            ` : ''}
            ${mostrarPrecio ? `
              <div class="conteo-field">
                <label for="opt-precio-venta">Precio venta al público ($) · Con IVA</label>
                <input type="number" id="opt-precio-venta" class="conteo-input" inputmode="decimal" step="0.01" min="0" value="${Number(p.precioVenta || 0).toFixed(2)}" />
              </div>
            ` : ''}
            ${mostrarOpcionalesTodos ? `
              <div class="conteo-field">
                <label for="opt-depto">Departamento</label>
                <select id="opt-depto" class="conteo-select">
                  <option value="">Todos</option>
                  ${(departamentosCache || []).map(d => `<option value="${d.id}" ${d.id === deptoActual ? 'selected' : ''}>${esc(d.nombre)}</option>`).join('')}
                </select>
              </div>
              <div class="conteo-field">
                <label for="opt-categoria">Categoría</label>
                <select id="opt-categoria" class="conteo-select"></select>
              </div>
              <div class="conteo-field">
                <label for="opt-unidad-venta">Unidad de venta</label>
                <select id="opt-unidad-venta" class="conteo-select">
                  ${catUnidades.venta.map(u => `<option value="${esc(u.valor)}" ${u.valor === p.unidadVenta ? 'selected' : ''}>${esc(u.valor)} (${esc(u.label)})</option>`).join('')}
                </select>
              </div>
              <div class="conteo-field">
                <label for="opt-es-granel">Producto a granel</label>
                <label class="conteo-switch-label" style="min-height:42px;">
                  <input type="checkbox" id="opt-es-granel" ${p.esGranel ? 'checked' : ''} />
                  <span>Admite decimales (0.001)</span>
                </label>
              </div>
              <div class="conteo-field">
                <label for="opt-unidad-compra">Unidad de empaque / compra (opcional)</label>
                <select id="opt-unidad-compra" class="conteo-select">
                  <option value="">— Sin empaque —</option>
                  ${catUnidades.compra.map(u => `<option value="${esc(u.valor)}" ${u.valor === p.unidadCompra ? 'selected' : ''}>${esc(u.valor)} (${esc(u.label)})</option>`).join('')}
                </select>
              </div>
              <div class="conteo-field">
                <label for="opt-factor-conversion">Unidades por empaque / Factor (opcional)</label>
                <input type="number" id="opt-factor-conversion" class="conteo-input" inputmode="decimal" step="0.0001" min="0" value="${factorInicial}" placeholder="Ej. 100 si 1 BOLSA = 100 PZA" />
              </div>
            ` : ''}
          </div>
        </details>
      ` : ''}

      <div id="captura-modal-error" class="conteo-modal-error" style="display:none;"></div>

      <div class="conteo-modal-actions">
        <button type="button" id="btn-cancelar-captura" class="btn-secondary">Cancelar</button>
        <button type="button" id="btn-guardar-captura" class="btn-primary">Guardar Conteo</button>
      </div>
    `

    overlay.style.display = 'flex'

    document.getElementById('btn-cerrar-modal-captura')?.addEventListener('click', cerrarModalCaptura)
    document.getElementById('btn-cancelar-captura')?.addEventListener('click', cerrarModalCaptura)
    document.getElementById('btn-guardar-captura')?.addEventListener('click', () => guardarCapturaModal())

    card.querySelectorAll('[data-modo]').forEach(btn => {
      btn.addEventListener('click', () => {
        modoCaptura = btn.dataset.modo
        card.querySelectorAll('[data-modo]').forEach(b => b.classList.toggle('active', b.dataset.modo === modoCaptura))
      })
    })

    const cantInput = document.getElementById('captura-cantidad-input')
    const calcEmpInput = document.getElementById('calc-empaques')
    const calcSueltasInput = document.getElementById('calc-sueltas')

    function getEstadoUnidadesModal() {
      const uv = document.getElementById('opt-unidad-venta')?.value || p.unidadVenta || 'PZA'
      const ucEl = document.getElementById('opt-unidad-compra')
      const uc = ucEl ? (ucEl.value || null) : (p.unidadCompra || null)
      const fcEl = document.getElementById('opt-factor-conversion')
      const fc = fcEl ? (fcEl.value !== '' ? Number(fcEl.value) : null) : (p.factorConversion ? Number(p.factorConversion) : null)
      const grEl = document.getElementById('opt-es-granel')
      const granel = grEl ? grEl.checked : Boolean(p.esGranel)
      return { uv, uc, fc, granel }
    }

    function recalcularDesdeEmpaque() {
      const { uv, uc, fc, granel } = getEstadoUnidadesModal()
      if (!uc || !Number.isFinite(fc) || fc <= 1) return
      const emp = Number(calcEmpInput?.value || 0)
      const sueltas = Number(calcSueltasInput?.value || 0)
      if (!Number.isFinite(emp) || !Number.isFinite(sueltas)) return
      const rawTotal = emp * fc + sueltas
      const total = granel ? parseFloat(rawTotal.toFixed(3)) : Math.round(rawTotal)
      const preview = document.getElementById('calc-total-preview')
      if (preview) preview.textContent = `${fmtStock(total)} ${uv}`
      if (cantInput && (calcEmpInput?.value !== '' || calcSueltasInput?.value !== '')) {
        cantInput.value = String(total)
        usoCalcEmpaque = true
      }
    }

    function sincronizarUnidadesEnModal() {
      const { uv, uc, fc, granel } = getEstadoUnidadesModal()
      const banner = document.getElementById('captura-unidad-banner')
      if (banner) banner.textContent = `Contar en: ${uv} ${granel ? '· Granel (decimales)' : '· Enteros'}`
      const cantLabel = document.getElementById('captura-cantidad-label')
      if (cantLabel) cantLabel.textContent = `Cantidad contada (${uv}) *`
      const stepVal = granel ? '0.001' : '1'
      const modeVal = granel ? 'decimal' : 'numeric'
      ;[cantInput, calcSueltasInput, document.getElementById('opt-stock-min')].forEach(el => {
        if (!el) return
        el.setAttribute('step', stepVal)
        el.setAttribute('inputmode', modeVal)
      })
      const calcBox = document.getElementById('captura-calc-empaque')
      const mostrarCalc = Boolean(uc && Number.isFinite(fc) && fc > 1)
      if (calcBox) calcBox.style.display = mostrarCalc ? 'block' : 'none'
      if (mostrarCalc) {
        const lEmp = document.getElementById('calc-empaques-label')
        const lSuel = document.getElementById('calc-sueltas-label')
        if (lEmp) lEmp.textContent = `${uc} (× ${fmtStock(fc)})`
        if (lSuel) lSuel.textContent = `Sueltas (${uv})`
        recalcularDesdeEmpaque()
      } else {
        usoCalcEmpaque = false
      }
    }

    calcEmpInput?.addEventListener('input', recalcularDesdeEmpaque)
    calcSueltasInput?.addEventListener('input', recalcularDesdeEmpaque)
    cantInput?.addEventListener('input', () => { usoCalcEmpaque = false })

    if (mostrarOpcionalesTodos) {
      const selDepto = document.getElementById('opt-depto')
      const selCat = document.getElementById('opt-categoria')
      const llenarCats = () => {
        const dId = selDepto?.value ? parseInt(selDepto.value, 10) : null
        const filtradas = dId ? (categoriasCache || []).filter(c => c.departamentoId === dId) : (categoriasCache || [])
        if (selCat) {
          selCat.innerHTML = filtradas.map(c => `<option value="${c.id}" ${c.id === p.categoriaId ? 'selected' : ''}>${esc(c.nombre)}</option>`).join('')
        }
      }
      llenarCats()
      selDepto?.addEventListener('change', llenarCats)

      document.getElementById('opt-unidad-venta')?.addEventListener('change', sincronizarUnidadesEnModal)
      document.getElementById('opt-es-granel')?.addEventListener('change', sincronizarUnidadesEnModal)
      document.getElementById('opt-unidad-compra')?.addEventListener('change', sincronizarUnidadesEnModal)
      document.getElementById('opt-factor-conversion')?.addEventListener('input', sincronizarUnidadesEnModal)
    }

    cantInput?.addEventListener('keydown', (e) => {
      const { granel } = getEstadoUnidadesModal()
      if (!granel && (e.key === '.' || e.key === ',')) e.preventDefault()
      if (e.key === 'Enter') { e.preventDefault(); guardarCapturaModal() }
    })
    cantInput?.focus()
  }

  function cerrarModalCaptura() {
    const overlay = document.getElementById('modal-captura')
    if (overlay) overlay.style.display = 'none'
    productoSeleccionado = null
  }

  function mostrarErrorEnModal(mensaje, campo) {
    const errDiv = document.getElementById('captura-modal-error')
    if (errDiv) {
      errDiv.textContent = mensaje
      errDiv.style.display = 'block'
    }
    document.querySelectorAll('#modal-captura-card .is-error').forEach(el => el.classList.remove('is-error'))
    const mapIds = {
      codigoInterno: 'opt-codigo-interno',
      codigoBarras: 'opt-codigo-barras',
      stockMinimoAlerta: 'opt-stock-min',
      precioVenta: 'opt-precio-venta',
      categoriaId: 'opt-categoria',
      unidadVenta: 'opt-unidad-venta',
      unidadCompra: 'opt-unidad-compra',
      factorConversion: 'opt-factor-conversion',
      esGranel: 'opt-es-granel'
    }
    if (campo && mapIds[campo]) {
      const details = document.getElementById('captura-opcionales-details')
      if (details) details.open = true
      const el = document.getElementById(mapIds[campo])
      el?.classList.add('is-error')
      el?.focus()
    }
  }

  async function guardarCapturaModal() {
    if (!productoSeleccionado || !sesionActiva) return
    const p = productoSeleccionado
    const errDiv = document.getElementById('captura-modal-error')
    if (errDiv) errDiv.style.display = 'none'

    const raw = document.getElementById('captura-cantidad-input')?.value
    const cantidad = Number(raw)
    if (raw === '' || raw === undefined || !Number.isFinite(cantidad) || cantidad < 0) {
      window.Sonidos?.play('error')
      mostrarErrorEnModal('Ingresa una cantidad contada válida (>= 0).')
      return
    }
    if (cantidad >= 100000) {
      window.Sonidos?.play('error')
      navigator.vibrate?.(40)
      mostrarErrorEnModal('Cantidad >= 100,000 rechazada: parece un código de barras escaneado en cantidad.')
      return
    }
    const elGranelCheck = document.getElementById('opt-es-granel')
    const esGranelEfectivo = elGranelCheck ? elGranelCheck.checked : Boolean(p.esGranel)
    if (!esGranelEfectivo && !Number.isInteger(cantidad)) {
      window.Sonidos?.play('error')
      mostrarErrorEnModal('Este producto no es a granel; captura solo enteros.', elGranelCheck && p.esGranel ? 'esGranel' : null)
      return
    }

    if (p.stockActual !== null && Math.abs(cantidad - p.stockActual) > 100) {
      const ok = await window.jeshaConfirm?.({
        title: 'Diferencia mayor a 100 unidades',
        message: `Capturaste <strong>${fmtStock(cantidad)}</strong> vs sistema <strong>${fmtStock(p.stockActual)}</strong>. ¿Confirmar?`,
        confirmText: 'Sí, guardar',
        type: 'warning'
      })
      if (!ok) return
    }

    const body = {
      productoId: p.id,
      cantidad,
      modo: modoCaptura,
      aplicarDirecto: Boolean(document.getElementById('chk-aplicar-directo')?.checked)
    }

    // Enviar ÚNICAMENTE campos opcionales modificados realmente
    const elCodInt = document.getElementById('opt-codigo-interno')
    if (elCodInt && elCodInt.value.trim() !== (p.codigoInterno || '')) {
      body.codigoInterno = elCodInt.value.trim()
    }
    const elCodBar = document.getElementById('opt-codigo-barras')
    if (elCodBar && elCodBar.value.trim() !== (p.codigoBarras || '')) {
      body.codigoBarras = elCodBar.value.trim()
    }
    const elMin = document.getElementById('opt-stock-min')
    if (elMin && elMin.value !== '' && Number(elMin.value) !== Number(p.stockMinimoAlerta)) {
      body.stockMinimoAlerta = Number(elMin.value)
    }
    const elPv = document.getElementById('opt-precio-venta')
    if (elPv && elPv.value !== '' && Number(elPv.value) !== Number(p.precioVenta || 0)) {
      body.precioVenta = Number(elPv.value)
    }
    const elCat = document.getElementById('opt-categoria')
    if (elCat && elCat.value && parseInt(elCat.value, 10) !== p.categoriaId) {
      body.categoriaId = parseInt(elCat.value, 10)
    }
    const elUv = document.getElementById('opt-unidad-venta')
    if (elUv && elUv.value && elUv.value !== p.unidadVenta) {
      body.unidadVenta = elUv.value
    }
    if (elGranelCheck && elGranelCheck.checked !== Boolean(p.esGranel)) {
      body.esGranel = elGranelCheck.checked
    }
    const elUc = document.getElementById('opt-unidad-compra')
    if (elUc) {
      const ucVal = elUc.value || null
      if (ucVal !== (p.unidadCompra || null)) {
        body.unidadCompra = ucVal ?? ''
      }
    }
    const elFc = document.getElementById('opt-factor-conversion')
    if (elFc) {
      const fcActual = p.factorConversion !== null && p.factorConversion !== undefined ? Number(p.factorConversion) : null
      const fcNuevo = elFc.value !== '' ? Number(elFc.value) : null
      if (fcNuevo !== fcActual) {
        body.factorConversion = fcNuevo ?? ''
      }
    }
    if (usoCalcEmpaque) {
      const ucEff = elUc ? (elUc.value || null) : (p.unidadCompra || null)
      const fcEff = elFc ? (elFc.value !== '' ? Number(elFc.value) : null) : (p.factorConversion ? Number(p.factorConversion) : null)
      if (ucEff && Number.isFinite(fcEff) && fcEff > 1) {
        body.desgloseEmpaque = {
          unidadCompra: ucEff,
          cantidadEmpaques: Number(document.getElementById('calc-empaques')?.value || 0),
          factorConversion: fcEff,
          sueltas: Number(document.getElementById('calc-sueltas')?.value || 0)
        }
      }
    }

    const btnGuardar = document.getElementById('btn-guardar-captura')
    if (btnGuardar) { btnGuardar.disabled = true; btnGuardar.textContent = 'Guardando...' }

    try {
      const resp = await apiJson(`/inventario/conteos/${sesionActiva.id}/capturar`, {
        method: 'POST',
        body: JSON.stringify(body)
      })
      window.Sonidos?.play('success')
      navigator.vibrate?.(40)
      window.jeshaToast?.('Conteo guardado', 'success', 1800)
      pintarResumen(resp.resumen)
      cerrarModalCaptura()
      const search = document.getElementById('conteo-search-input')
      if (search) { search.value = ''; search.focus() }
      await cargarUltimosYLista()
    } catch (err) {
      window.Sonidos?.play('error')
      mostrarErrorEnModal(window.jeshaMensajeSeguro?.(err.message, 'Error al guardar el conteo.'), err.campo)
    } finally {
      if (btnGuardar) { btnGuardar.disabled = false; btnGuardar.textContent = 'Guardar Conteo' }
    }
  }

  async function cargarUltimosYLista() {
    try {
      const resp = await apiJson('/inventario/conteos/activo')
      if (resp.data) {
        sesionActiva = resp.data
        pintarResumen(resp.data.resumen)
        pintarUltimosContados(resp.data.ultimosContados || [])
      }
    } catch {}
    await buscarProductos(false)
  }

  function cambiarTab(tab) {
    document.querySelectorAll('.conteo-tab').forEach(b => b.classList.toggle('active', b.dataset.tab === tab))
    document.getElementById('panel-tab-contar').style.display = tab === 'contar' ? 'block' : 'none'
    document.getElementById('panel-tab-diferencias').style.display = tab === 'diferencias' ? 'block' : 'none'
    document.getElementById('panel-tab-no-encontrados').style.display = tab === 'no-encontrados' ? 'block' : 'none'
    if (tab === 'diferencias') cargarDiferencias()
  }

  function renderResumenEconomico(elId, econ) {
    const el = document.getElementById(elId)
    if (!el) return
    if (!ES_ADMIN || !econ) {
      el.style.display = 'none'
      el.innerHTML = ''
      return
    }
    const enc = Number(econ.totalEncontrado || 0)
    const per = Number(econ.totalPerdido || 0)
    const neto = Number(econ.balanceNeto || 0)
    const claseNeto = neto > 0 ? 'positivo' : (neto < 0 ? 'negativo' : '')
    const etiquetaNeto = neto >= 0 ? 'Ahorro / Sobrante neto' : 'Pérdida / Faltante neto'
    const signoNeto = neto > 0 ? '+' : (neto < 0 ? '-' : '')

    el.innerHTML = `
      <div class="conteo-econ-card positivo">
        <span>Ahorrado / Encontrado</span>
        <strong>+${fmtPrecio(enc)}</strong>
        <small>${Number(econ.productosEncontrados || 0)} prod. sobrantes</small>
      </div>
      <div class="conteo-econ-card negativo">
        <span>Perdido / Faltante</span>
        <strong>-${fmtPrecio(per)}</strong>
        <small>${Number(econ.productosPerdidos || 0)} prod. faltantes</small>
      </div>
      <div class="conteo-econ-card ${claseNeto}">
        <span>${etiquetaNeto}</span>
        <strong>${signoNeto}${fmtPrecio(Math.abs(neto))}</strong>
        <small>Balance final al costo</small>
      </div>
    `
    el.style.display = 'grid'
  }

  async function cargarDiferencias() {
    if (!ES_ADMIN || !sesionActiva) return
    try {
      const resp = await apiJson(`/inventario/conteos/${sesionActiva.id}/diferencias`)
      const filas = resp.data || []
      if (resp.resumenEconomico) {
        sesionActiva.resumenEconomico = resp.resumenEconomico
      }
      renderResumenEconomico('diferencias-resumen-economico', resp.resumenEconomico)
      const cont = document.getElementById('diferencias-lista')
      if (filas.length === 0) {
        cont.innerHTML = '<div class="conteo-surface conteo-empty-state"><p class="conteo-muted">Aún no hay productos contados.</p></div>'
        return
      }
      cont.innerHTML = filas.map(f => `
        <div class="conteo-surface conteo-row-card">
          <div>
            <strong>${esc(f.nombre)}</strong> (${esc(f.codigoInterno)})
            <div class="conteo-muted">Sistema: ${fmtStock(f.stockSistemaAlContar)} · Contado: ${fmtStock(f.stockContado)} · Dif: <strong>${fmtStock(f.diferencia)}</strong> · Impacto: $${f.impactoEconomico.toFixed(2)}</div>
            <div class="conteo-muted">Por ${esc(f.contadoPorNombre)} · ${f.estado} ${f.huboMovimientosPosteriores ? '· ⚠️ Movimientos posteriores' : ''}</div>
          </div>
          ${f.estado === 'CONTADO' ? `<button type="button" class="btn-primary" data-aplicar-id="${f.id}">Aplicar</button>` : '<span class="stock-pill aplicado">Aplicado</span>'}
        </div>
      `).join('')
      cont.querySelectorAll('[data-aplicar-id]').forEach(btn => {
        btn.addEventListener('click', () => aplicarDetalle(btn.dataset.aplicarId))
      })
    } catch (err) {
      window.jeshaToast?.(window.jeshaMensajeSeguro?.(err.message, 'No fue posible cargar diferencias.'), 'error')
    }
  }

  async function aplicarDetalle(detalleId) {
    try {
      await apiJson(`/inventario/conteos/${sesionActiva.id}/aplicar`, {
        method: 'POST',
        body: JSON.stringify({ detalleId: parseInt(detalleId, 10) })
      })
      window.Sonidos?.play('chime')
      window.jeshaToast?.('Ajuste aplicado', 'success')
      await cargarDiferencias()
    } catch (err) {
      window.jeshaToast?.(window.jeshaMensajeSeguro?.(err.message, 'Error al aplicar ajuste.'), 'error')
    }
  }

  async function onAplicarTodos() {
    const ok = await window.jeshaConfirm?.({
      title: 'Aplicar todos los ajustes pendientes',
      message: 'Se aplicarán las diferencias de todos los productos contados pendientes. Lo no contado NO se modifica.',
      confirmText: 'Aplicar todos',
      type: 'warning'
    })
    if (!ok) return
    try {
      const resp = await apiJson(`/inventario/conteos/${sesionActiva.id}/aplicar`, {
        method: 'POST',
        body: JSON.stringify({ todos: true })
      })
      window.Sonidos?.play('chime')
      window.jeshaToast?.(`${resp.aplicados} ajustes aplicados`, 'success')
      await cargarDiferencias()
    } catch (err) {
      window.jeshaToast?.(window.jeshaMensajeSeguro?.(err.message, 'Error al aplicar ajustes.'), 'error')
    }
  }

  function abrirModalGuardarConteo() {
    if (!ES_ADMIN || !sesionActiva) return
    const r = sesionActiva.resumen || {}
    const contados = Number(r.contados ?? 0)
    const pendientes = Number(r.pendientes ?? 0)
    const conDiferencia = Number(r.conDiferencia ?? 0)

    document.getElementById('guardar-kpi-contados').textContent = contados
    document.getElementById('guardar-kpi-pendientes').textContent = pendientes
    document.getElementById('guardar-kpi-diferencias').textContent = conDiferencia
    renderResumenEconomico('guardar-resumen-economico', sesionActiva.resumenEconomico)

    const chkAplicar = document.getElementById('guardar-aplicar-pendientes')
    if (chkAplicar) chkAplicar.checked = true

    const errDiv = document.getElementById('guardar-modal-error')
    if (errDiv) { errDiv.style.display = 'none'; errDiv.textContent = '' }

    const passWrap = document.getElementById('guardar-password-wrap')
    const passInput = document.getElementById('guardar-password-input')
    const alertaIncompleto = document.getElementById('guardar-alerta-incompleto')

    if (passInput) {
      passInput.value = ''
      passInput.classList.remove('is-error')
      passInput.required = pendientes > 0
    }

    if (pendientes > 0) {
      if (alertaIncompleto) {
        alertaIncompleto.textContent = `No se ha terminado de contar todo el inventario (faltan ${pendientes} productos). Ingresa tu contraseña para finalizar.`
      }
      if (passWrap) passWrap.style.display = 'flex'
    } else {
      if (passWrap) passWrap.style.display = 'none'
    }

    document.getElementById('modal-guardar-conteo').style.display = 'flex'
    if (pendientes > 0) {
      passInput?.focus()
    }
  }

  function cerrarModalGuardarConteo() {
    const overlay = document.getElementById('modal-guardar-conteo')
    if (overlay) overlay.style.display = 'none'
    const passInput = document.getElementById('guardar-password-input')
    if (passInput) { passInput.value = ''; passInput.classList.remove('is-error') }
    const errDiv = document.getElementById('guardar-modal-error')
    if (errDiv) { errDiv.style.display = 'none'; errDiv.textContent = '' }
  }

  async function onConfirmarGuardarConteo(e) {
    e.preventDefault()
    if (!ES_ADMIN || !sesionActiva) return

    const r = sesionActiva.resumen || {}
    const pendientes = Number(r.pendientes ?? 0)
    const aplicarPendientes = Boolean(document.getElementById('guardar-aplicar-pendientes')?.checked)
    const passInput = document.getElementById('guardar-password-input')
    const errDiv = document.getElementById('guardar-modal-error')
    const btnConfirmar = document.getElementById('btn-confirmar-guardar-conteo')

    if (errDiv) { errDiv.style.display = 'none'; errDiv.textContent = '' }
    passInput?.classList.remove('is-error')

    const body = { aplicarPendientes }
    if (pendientes > 0) {
      const password = passInput?.value || ''
      if (!password.trim()) {
        window.Sonidos?.play('error')
        if (errDiv) {
          errDiv.textContent = 'Ingresa tu contraseña para finalizar un conteo incompleto.'
          errDiv.style.display = 'block'
        }
        passInput?.classList.add('is-error')
        passInput?.focus()
        return
      }
      body.password = password
    }

    if (btnConfirmar) { btnConfirmar.disabled = true; btnConfirmar.textContent = 'Guardando...' }

    try {
      const resp = await apiJson(`/inventario/conteos/${sesionActiva.id}/cerrar`, {
        method: 'POST',
        body: JSON.stringify(body)
      })
      window.Sonidos?.play('chime')
      cerrarModalGuardarConteo()
      const msg = resp.aplicadosEnCierre > 0
        ? `Conteo guardado (${resp.aplicadosEnCierre} ajustes aplicados)`
        : 'Conteo de inventario guardado correctamente'
      window.jeshaToast?.(msg, 'success')
      await cargarEstadoInicial()
    } catch (err) {
      window.Sonidos?.play('error')
      if (err.status === 401 || err.codigo === 'PASSWORD_INCORRECTA' || err.codigo === 'PASSWORD_REQUERIDA_CONTEO_INCOMPLETO') {
        const passWrap = document.getElementById('guardar-password-wrap')
        if (passWrap) passWrap.style.display = 'flex'
        if (errDiv) {
          errDiv.textContent = window.jeshaMensajeSeguro?.(err.message, 'Contraseña incorrecta. No se finalizó el conteo.')
          errDiv.style.display = 'block'
        }
        if (passInput) {
          passInput.value = ''
          passInput.required = true
          passInput.classList.add('is-error')
          passInput.focus()
        }
      } else {
        if (errDiv) {
          errDiv.textContent = window.jeshaMensajeSeguro?.(err.message, 'No fue posible guardar el conteo.')
          errDiv.style.display = 'block'
        }
      }
    } finally {
      if (btnConfirmar) { btnConfirmar.disabled = false; btnConfirmar.textContent = 'Confirmar y guardar conteo' }
    }
  }

  async function onCancelarConteo() {
    const ok = await window.jeshaConfirm?.({
      title: 'Cancelar sesión de conteo',
      message: 'Se cancelará la sesión en curso.',
      confirmText: 'Cancelar conteo',
      type: 'danger'
    })
    if (!ok) return
    try {
      await apiJson(`/inventario/conteos/${sesionActiva.id}/cancelar`, { method: 'POST', body: '{}' })
      window.jeshaToast?.('Conteo cancelado', 'info')
      await cargarEstadoInicial()
    } catch (err) {
      window.jeshaToast?.(window.jeshaMensajeSeguro?.(err.message, 'No fue posible cancelar.'), 'error')
    }
  }

  function onExportarExcel() {
    if (sesionActiva) descargarExcelPorId(sesionActiva.id, sesionActiva.folio)
  }

  async function descargarExcelPorId(id, folio) {
    try {
      const res = await fetch(`${API_URL}/inventario/conteos/${id}/exportar-excel`)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const blob = await res.blob()
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `conteo-${folio || id}.xlsx`
      document.body.appendChild(a)
      a.click()
      a.remove()
      URL.revokeObjectURL(url)
    } catch {
      window.jeshaToast?.('No fue posible exportar el Excel', 'error')
    }
  }

  function abrirModalNoEncontrado() {
    document.getElementById('modal-no-encontrado').style.display = 'flex'
    const q = document.getElementById('conteo-search-input')?.value?.trim() || ''
    const pareceCodigo = q.length >= 2 && !/\s/.test(q) && /\d/.test(q) && /^[A-Za-z0-9\-_./]{2,80}$/.test(q)
    const elCodigo = document.getElementById('ne-codigo')
    const elDesc = document.getElementById('ne-descripcion')
    if (elCodigo) elCodigo.value = pareceCodigo ? q : ''
    if (elDesc) elDesc.value = (!pareceCodigo && q) ? q : ''
    elDesc?.focus()
  }

  function cerrarModalNoEncontrado() {
    document.getElementById('modal-no-encontrado').style.display = 'none'
    document.getElementById('form-no-encontrado')?.reset()
  }

  async function onGuardarNoEncontrado(e) {
    e.preventDefault()
    try {
      const resp = await apiJson(`/inventario/conteos/${sesionActiva.id}/no-encontrado`, {
        method: 'POST',
        body: JSON.stringify({
          codigo: document.getElementById('ne-codigo').value.trim(),
          descripcion: document.getElementById('ne-descripcion').value.trim(),
          cantidad: document.getElementById('ne-cantidad').value
        })
      })
      if (!Array.isArray(sesionActiva.noEncontradosJson)) sesionActiva.noEncontradosJson = []
      sesionActiva.noEncontradosJson.push(resp.data)
      pintarNoEncontrados()
      cerrarModalNoEncontrado()
      window.jeshaToast?.('Reporte guardado', 'success')
    } catch (err) {
      window.jeshaToast?.(window.jeshaMensajeSeguro?.(err.message, 'Error al guardar reporte.'), 'error')
    }
  }

  function pintarNoEncontrados() {
    const lista = Array.isArray(sesionActiva?.noEncontradosJson) ? sesionActiva.noEncontradosJson : []
    document.getElementById('badge-no-encontrados').textContent = lista.length
    const cont = document.getElementById('no-encontrados-lista')
    if (lista.length === 0) {
      cont.innerHTML = '<p class="conteo-muted">No hay productos no encontrados reportados en esta sesión.</p>'
      return
    }
    cont.innerHTML = lista.map(n => `
      <div class="conteo-surface conteo-row-card">
        <div>
          <strong>${esc(n.descripcion)}</strong> ${n.codigo ? `(${esc(n.codigo)})` : ''}
          <div class="conteo-muted">Por ${esc(n.usuarioNombre)} · ${new Date(n.fecha).toLocaleString('es-MX')}</div>
        </div>
        ${n.cantidad != null ? `<strong>${fmtStock(n.cantidad)}</strong>` : ''}
      </div>
    `).join('')
  }
})()
