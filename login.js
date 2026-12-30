'use strict'

const API_URL = (typeof CONFIG !== 'undefined' ? CONFIG.API_URL : null) || window.__JESHA_API_URL__ || 'http://localhost:3000'
const DASHBOARD_PAGE = 'dashboard.html'
const LAST_EMPRESA_KEY = 'jesha_last_empresa_slug'

if (window.jeshaSession?.isValid()) {
  window.location.href = DASHBOARD_PAGE
} else if (localStorage.getItem('jesha_token') || localStorage.getItem('jesha_usuario')) {
  window.jeshaSession?.clear()
}

const form = document.getElementById('login-form')
const empresaSlugInput = document.getElementById('empresa-slug')
const usernameInput = document.getElementById('username')
const passwordInput = document.getElementById('password')
const errorBox = document.getElementById('login-error')
const sucursalError = document.getElementById('sucursal-error')
const btnLogin = document.querySelector('.btn-login')
const btnTogglePass = document.getElementById('btn-toggle-pass')
const recordarCheck = document.getElementById('recordar-empresa')

const loginStep = document.getElementById('login-step')
const sucursalStep = document.getElementById('sucursal-step')
const sucursalSelect = document.getElementById('sucursal-select')
const btnContinuar = document.getElementById('btn-continuar-sucursal')
const bienvenida = document.getElementById('sucursal-bienvenida')

let pendingToken = null
let pendingUsuario = null
let pendingEmpresaSlug = null

function mensajeLoginSeguro(error, fallback = 'No fue posible completar el acceso. Intenta nuevamente.') {
  const status = error?.status
  if (status === 400) return 'Revisa los datos de acceso.'
  if (status === 401 || status === 403) return 'Usuario o contraseña incorrectos.'
  if (status >= 500) return 'No fue posible iniciar sesión. Intenta nuevamente.'
  return fallback
}

const loginBrandName = document.getElementById('login-brand-name')
const loginBrandLogo = document.getElementById('login-brand-logo')
const BRANDING_DEFAULTS = Object.freeze({
  colorPrimario: '#1e3a5f',
  colorSecundario: '#3b82f6',
  colorAcento: '#10b981'
})
const COLOR_RE = /^#[0-9a-f]{6}$/i
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
let brandingDebounce = null
let brandingRequestId = 0
let brandingAbortController = null

function slugValido(slug) {
  return typeof slug === 'string' && slug.length >= 1 && slug.length <= 80 && SLUG_RE.test(slug)
}

function colorSeguro(value, fallback) {
  return typeof value === 'string' && COLOR_RE.test(value.trim()) ? value.trim() : fallback
}

function logoUrlSegura(value) {
  if (typeof value !== 'string' || !value.trim()) return null
  try {
    const url = new URL(value.trim(), window.location.origin)
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null
  } catch {
    return null
  }
}

function aplicarBrandingNeutral() {
  loginBrandLogo.onload = null
  loginBrandLogo.onerror = null
  loginBrandName.textContent = 'POS'
  loginBrandName.className = 'brand-name-neutral'
  loginBrandLogo.hidden = true
  loginBrandLogo.removeAttribute('src')
  loginBrandLogo.alt = ''
  document.documentElement.style.setProperty('--brand-primary', BRANDING_DEFAULTS.colorPrimario)
  document.documentElement.style.setProperty('--brand-secondary', BRANDING_DEFAULTS.colorSecundario)
  document.documentElement.style.setProperty('--brand-accent', BRANDING_DEFAULTS.colorAcento)
}

function aplicarBranding(branding, requestId) {
  const data = branding && typeof branding === 'object' ? branding : {}
  const nombre = typeof data.nombreComercial === 'string' ? data.nombreComercial.trim() : ''
  const logoUrl = logoUrlSegura(data.logoUrl)

  loginBrandName.textContent = nombre || 'POS'
  loginBrandName.className = nombre ? 'brand-name-tenant' : 'brand-name-neutral'
  document.documentElement.style.setProperty('--brand-primary', colorSeguro(data.colorPrimario, BRANDING_DEFAULTS.colorPrimario))
  document.documentElement.style.setProperty('--brand-secondary', colorSeguro(data.colorSecundario, BRANDING_DEFAULTS.colorSecundario))
  document.documentElement.style.setProperty('--brand-accent', colorSeguro(data.colorAcento, BRANDING_DEFAULTS.colorAcento))

  loginBrandLogo.hidden = true
  loginBrandLogo.removeAttribute('src')
  loginBrandLogo.alt = ''
  if (!logoUrl) return

  loginBrandLogo.onload = () => {
    if (requestId === brandingRequestId) loginBrandLogo.hidden = false
  }
  loginBrandLogo.onerror = () => {
    if (requestId === brandingRequestId) aplicarBrandingNeutral()
  }
  loginBrandLogo.alt = nombre ? `Logo de ${nombre}` : ''
  loginBrandLogo.src = logoUrl
}

function cancelarBranding() {
  brandingRequestId += 1
  if (brandingAbortController) brandingAbortController.abort()
  brandingAbortController = null
  aplicarBrandingNeutral()
}

async function fetchBranding(slug) {
  if (!slugValido(slug)) {
    cancelarBranding()
    return
  }

  const requestId = ++brandingRequestId
  if (brandingAbortController) brandingAbortController.abort()
  brandingAbortController = new AbortController()

  try {
    const res = await fetch(`${API_URL}/branding?slug=${encodeURIComponent(slug)}`, { signal: brandingAbortController.signal })
    const data = await res.json().catch(() => null)
    if (requestId !== brandingRequestId) return
    aplicarBranding(data?.branding, requestId)
  } catch (error) {
    if (error?.name !== 'AbortError' && requestId === brandingRequestId) aplicarBrandingNeutral()
  } finally {
    if (requestId === brandingRequestId) brandingAbortController = null
  }
}

empresaSlugInput.addEventListener('input', () => {
  clearTimeout(brandingDebounce)
  cancelarBranding()
  const slug = empresaSlugInput.value.trim().toLowerCase()
  if (slugValido(slug)) {
    brandingDebounce = setTimeout(() => fetchBranding(slug), 300)
  }
})

const lastEmpresaSlug = localStorage.getItem(LAST_EMPRESA_KEY)
if (slugValido(lastEmpresaSlug)) {
  empresaSlugInput.value = lastEmpresaSlug
  recordarCheck.checked = true
  fetchBranding(lastEmpresaSlug).catch(() => {})
} else if (lastEmpresaSlug) {
  localStorage.removeItem(LAST_EMPRESA_KEY)
}

btnTogglePass.addEventListener('click', () => {
  const visible = passwordInput.type === 'text'
  passwordInput.type = visible ? 'password' : 'text'
  btnTogglePass.innerHTML = visible
    ? '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>'
    : '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><line x1="1" y1="1" x2="23" y2="23"/></svg>'
})

function tieneSucursalFija(usuario) {
  return usuario.sucursalId != null && Number.isFinite(Number(usuario.sucursalId))
}

function necesitaSelectorSucursal(usuario) {
  if (!usuario || typeof usuario !== 'object') return false
  const rol = usuario.rol
  if (rol !== 'SUPERADMIN' && rol !== 'PRECIOS') return false
  return !tieneSucursalFija(usuario)
}

async function validarContextYSesion(token, usuario, empresaSlug, selectedSucursalId) {
  const apiBase = window.__JESHA_API_URL__ || API_URL
  const headers = { Authorization: `Bearer ${token}` }
  if (selectedSucursalId !== null && selectedSucursalId !== undefined) {
    headers['X-Sucursal-Id'] = String(selectedSucursalId)
  }

  const res = await fetch(`${apiBase}/auth/context`, { headers })
  if (!res.ok) {
    const error = new Error('No fue posible validar la sucursal seleccionada.')
    error.status = res.status
    throw error
  }

  const context = await res.json()

  if (typeof window.jeshaSession?.validarContexto === 'function') {
    window.jeshaSession.validarContexto(context, usuario, selectedSucursalId)
  } else {
    throw new Error('No fue posible validar la sesión.')
  }

  window.jeshaSession.start({ token, usuario, empresaSlug })
  if (context.branch.sucursalId !== null) {
    window.jeshaSession.setSelectedSucursalId(context.branch.sucursalId)
  }
  if (recordarCheck.checked) {
    localStorage.setItem(LAST_EMPRESA_KEY, empresaSlug)
  } else {
    localStorage.removeItem(LAST_EMPRESA_KEY)
  }
  localStorage.setItem('jesha_theme', usuario?.tema || 'dark')
  window.location.href = DASHBOARD_PAGE
}

async function completarParaFijo() {
  try {
    await validarContextYSesion(pendingToken, pendingUsuario, pendingEmpresaSlug, null)
  } catch (err) {
    errorBox.textContent = mensajeLoginSeguro(err, 'No fue posible validar tu acceso. Intenta nuevamente.')
    pendingToken = null
    pendingUsuario = null
    pendingEmpresaSlug = null
    btnLogin.disabled = false
    btnLogin.textContent = 'Ingresar'
  }
}

async function mostrarSelectorSucursal() {
  loginStep.classList.remove('step-active')
  loginStep.classList.add('step-hidden')
  sucursalStep.classList.remove('step-hidden')
  sucursalStep.classList.add('step-active')

  bienvenida.textContent = `Bienvenido, ${pendingUsuario?.nombre || 'usuario'}`

  const apiBase = window.__JESHA_API_URL__ || API_URL
  try {
    const res = await fetch(`${apiBase}/sucursales/disponibles`, {
      headers: { Authorization: `Bearer ${pendingToken}` }
    })
    if (!res.ok) throw new Error('No se pudieron cargar sucursales')
    const data = await res.json()
    const lista = data.sucursales || []

    if (lista.length === 0) {
      sucursalStep.classList.remove('step-active')
      sucursalStep.classList.add('step-hidden')

      document.querySelector('.card .left').insertAdjacentHTML(
        'beforeend',
        '<div class="onboarding-msg" style="text-align:center;padding:1rem;color:var(--text-muted,#9ca3af);font-size:0.9rem">Esta empresa todavía no tiene sucursales configuradas.</div>'
      )
      await validarContextYSesion(pendingToken, pendingUsuario, pendingEmpresaSlug, null)
      return
    }

    if (lista.length === 1) {
      const autoId = lista[0].id
      await validarContextYSesion(pendingToken, pendingUsuario, pendingEmpresaSlug, autoId)
      return
    }

    sucursalSelect.innerHTML = '<option value="">— Selecciona una sucursal —</option>'
    lista.forEach((s) => {
      const opt = document.createElement('option')
      opt.value = s.id
      opt.textContent = s.nombre
      sucursalSelect.appendChild(opt)
    })
  } catch (err) {
    console.error('Error cargando sucursales:', err)
    sucursalError.textContent = mensajeLoginSeguro(err, 'No fue posible cargar las sucursales. Intenta nuevamente.')
    pendingToken = null
    pendingUsuario = null
    pendingEmpresaSlug = null
  }
}

btnContinuar.addEventListener('click', async () => {
  const val = sucursalSelect.value
  if (!val) {
    sucursalError.textContent = 'Debes seleccionar una sucursal'
    return
  }
  sucursalError.textContent = ''
  btnContinuar.disabled = true
  btnContinuar.textContent = 'Validando...'

  try {
    await validarContextYSesion(pendingToken, pendingUsuario, pendingEmpresaSlug, Number(val))
  } catch (err) {
    sucursalError.textContent = mensajeLoginSeguro(err, 'No fue posible validar la sucursal seleccionada.')
    btnContinuar.disabled = false
    btnContinuar.textContent = 'Continuar'
  }
})

form.addEventListener('submit', async (event) => {
  event.preventDefault()

  const empresaSlug = empresaSlugInput.value.trim().toLowerCase()
  const username = usernameInput.value.trim()
  const password = passwordInput.value

  btnLogin.disabled = true
  btnLogin.textContent = 'Ingresando...'
  errorBox.textContent = ''

  try {
    const response = await fetch(`${API_URL}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ empresaSlug, username, password })
    })

    const data = await response.json().catch(() => null)

    if (!response.ok) {
      errorBox.textContent = response.status === 400
        ? 'Revisa los datos de acceso.'
        : response.status === 401
          ? 'Usuario o contraseña incorrectos.'
          : 'No fue posible iniciar sesión. Intenta nuevamente.'
      btnLogin.disabled = false
      btnLogin.textContent = 'Ingresar'
      return
    }

    pendingToken = data.token
    pendingUsuario = data.usuario
    pendingEmpresaSlug = empresaSlug

    if (tieneSucursalFija(data.usuario)) {
      await completarParaFijo()
    } else if (necesitaSelectorSucursal(data.usuario)) {
      await mostrarSelectorSucursal()
    } else {
      errorBox.textContent = 'Error de configuración de cuenta'
      btnLogin.disabled = false
      btnLogin.textContent = 'Ingresar'
    }
  } catch (err) {
    console.error('Error de login tenant:', err)
    errorBox.textContent = mensajeLoginSeguro(err, 'No se pudo conectar con el servidor.')
    btnLogin.disabled = false
    btnLogin.textContent = 'Ingresar'
  }
})

// ════════════════════════════════════════════════════════════════════
//  MUÑECO DE NIEVE INTERACTIVO CON FÍSICA 2D + NIEVE REACTIVA
//  • Activo únicamente en diciembre (mes local = 11)
//  • Las 3 bolas de nieve y el sombrero tienen gravedad, rebote,
//    colisiones y se pueden arrastrar, lanzar y apilar por toda la pantalla
//  • Los copos de nieve reaccionan al cursor y al paso de las bolas
// ════════════════════════════════════════════════════════════════════
;(function initMunecoNavidenoFisica() {
  const snowmanWrap = document.getElementById('login-christmas-snowman')
  const anchorEl = document.getElementById('snowman-anchor')
  const btnReset = document.getElementById('btn-snowman-reset')
  if (!snowmanWrap || !anchorEl) return

  const CANVAS_ID = 'jesha-login-snowman-canvas'
  const MAX_CHECK_MS = 15 * 60 * 1000
  const GRAVITY = 1280
  const BOUNCE = 0.52
  const FLOOR_FRICTION = 0.92
  const AIR_DRAG = 0.996
  const MAX_DT = 0.04
  const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)')

  let seasonTimer = null
  let simulatedDate = null
  let activo = false
  let canvas = null
  let ctx = null
  let width = 0
  let height = 0
  let dpr = 1
  let rafId = null
  let lastTs = 0

  let pieces = []
  let flakes = []
  let bursts = []
  let dragged = null
  let dragOffsetX = 0
  let dragOffsetY = 0
  let dragStartX = 0
  let dragStartY = 0
  let dragMoved = false
  let pointerX = -9999
  let pointerY = -9999
  let pointerVx = 0
  let pointerVy = 0
  let lastPointerX = 0
  let lastPointerY = 0
  let passwordFocused = false

  function esDiciembre(fecha) {
    const f = fecha || new Date()
    return f.getMonth() === 11
  }

  function calcularProximaFrontera(ahora) {
    const anio = ahora.getFullYear()
    const inicioDic = new Date(anio, 11, 1, 0, 0, 0, 0)
    if (ahora < inicioDic) return inicioDic
    return new Date(anio + 1, 0, 1, 0, 0, 0, 0)
  }

  function getAnchorBasePos() {
    const rect = anchorEl.getBoundingClientRect()
    if (rect.width > 0 && rect.height > 0) {
      return {
        x: rect.left + rect.width / 2,
        y: rect.bottom - 44
      }
    }
    return {
      x: Math.max(80, width - 160),
      y: Math.max(220, height - 120)
    }
  }

  function crearPiezasArmadas() {
    const basePos = getAnchorBasePos()
    const baseR = 40
    const torsoR = 29
    const headR = 22
    const hatR = 17

    const base = {
      id: 'base',
      r: baseR,
      mass: 3.0,
      x: basePos.x,
      y: basePos.y,
      vx: 0,
      vy: 0,
      angle: 0,
      av: 0,
      stackedOn: null,
      anchored: true
    }
    const torso = {
      id: 'torso',
      r: torsoR,
      mass: 2.0,
      x: base.x,
      y: base.y - baseR - torsoR + 9,
      vx: 0,
      vy: 0,
      angle: 0,
      av: 0,
      stackedOn: 'base',
      anchored: false
    }
    const head = {
      id: 'head',
      r: headR,
      mass: 1.3,
      x: torso.x,
      y: torso.y - torsoR - headR + 7,
      vx: 0,
      vy: 0,
      angle: 0,
      av: 0,
      stackedOn: 'torso',
      anchored: false
    }
    const hat = {
      id: 'hat',
      r: hatR,
      mass: 0.7,
      x: head.x,
      y: head.y - headR - 10,
      vx: 0,
      vy: 0,
      angle: -0.11,
      av: 0,
      stackedOn: 'head',
      anchored: false
    }
    pieces = [base, torso, head, hat]
    spawnearChispas(head.x, head.y, 12)
  }

  function getPieceById(id) {
    return pieces.find(p => p.id === id) || null
  }

  function soltarEncimaDe(id) {
    const children = pieces.filter(p => p.stackedOn === id)
    for (const child of children) {
      child.stackedOn = null
      child.vx += (Math.random() - 0.5) * 140
      child.vy -= 80 + Math.random() * 90
      child.av += (Math.random() - 0.5) * 5
      soltarEncimaDe(child.id)
    }
  }

  function derribarMuneco(origenX, origenY) {
    for (const p of pieces) {
      p.anchored = false
      p.stackedOn = null
      const dx = p.x - origenX
      const dir = dx === 0 ? (Math.random() > 0.5 ? 1 : -1) : Math.sign(dx)
      p.vx = dir * (110 + Math.random() * 180) + (Math.random() - 0.5) * 90
      p.vy = -(180 + Math.random() * 220)
      p.av = (Math.random() - 0.5) * 8
    }
    spawnearChispas(origenX, origenY, 18)
  }

  function spawnearChispas(x, y, cantidad = 10) {
    const colores = ['#ffffff', '#bae6fd', '#fde68a', '#d97757']
    for (let i = 0; i < cantidad; i++) {
      const ang = Math.random() * Math.PI * 2
      const spd = 45 + Math.random() * 165
      bursts.push({
        x,
        y,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd - 40,
        r: 1.8 + Math.random() * 2.8,
        life: 0.45 + Math.random() * 0.4,
        maxLife: 0.85,
        color: colores[i % colores.length]
      })
    }
  }

  function crearCoposInteractivos() {
    const total = width >= 768 ? 46 : 22
    flakes = []
    for (let i = 0; i < total; i++) {
      flakes.push({
        x: Math.random() * width,
        y: Math.random() * height,
        vx: (Math.random() - 0.5) * 14,
        vy: 22 + Math.random() * 34,
        r: 2.2 + Math.random() * 4.2,
        opacity: 0.28 + Math.random() * 0.45,
        angle: Math.random() * Math.PI * 2,
        spin: (Math.random() - 0.5) * 1.1,
        crystal: i % 3 !== 0
      })
    }
  }

  function resizeCanvas() {
    if (!canvas) return
    width = window.innerWidth
    height = window.innerHeight
    dpr = Math.min(window.devicePixelRatio || 1, 2)
    canvas.width = Math.round(width * dpr)
    canvas.height = Math.round(height * dpr)
    if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0)

    const base = getPieceById('base')
    if (base && base.anchored) {
      const pos = getAnchorBasePos()
      base.x = pos.x
      base.y = pos.y
    } else {
      for (const p of pieces) {
        p.x = Math.max(p.r, Math.min(width - p.r, p.x))
        p.y = Math.max(p.r, Math.min(height - p.r, p.y))
      }
    }
  }

  function encontrarPiezaEn(x, y) {
    for (let i = pieces.length - 1; i >= 0; i--) {
      const p = pieces[i]
      const dx = x - p.x
      const dy = y - p.y
      const hitR = p.id === 'hat' ? p.r + 12 : p.r + 4
      if (dx * dx + dy * dy <= hitR * hitR) return p
    }
    return null
  }

  function intentarApilar(p) {
    if (p.id === 'base') return
    const targetId = p.id === 'torso' ? 'base' : (p.id === 'head' ? 'torso' : 'head')
    const target = getPieceById(targetId)
    if (!target) return

    const offsetY = p.id === 'hat'
      ? -(target.r + 10)
      : -(target.r + p.r - (p.id === 'torso' ? 9 : 7))
    const snapX = target.x
    const snapY = target.y + offsetY
    const dist = Math.hypot(p.x - snapX, p.y - snapY)

    if (dist < 48) {
      p.stackedOn = targetId
      p.x = snapX
      p.y = snapY
      p.vx = 0
      p.vy = 0
      p.av = 0
      p.angle = p.id === 'hat' ? -0.11 : 0
      spawnearChispas(snapX, snapY + p.r * 0.5, p.id === 'hat' ? 16 : 9)
    }
  }

  function stepFisica(dt) {
    // 1. Actualizar piezas libres con gravedad y rebotes
    for (const p of pieces) {
      if (p === dragged) continue

      if (p.stackedOn) {
        const parent = getPieceById(p.stackedOn)
        if (parent) {
          const offsetY = p.id === 'hat'
            ? -(parent.r + 10)
            : -(parent.r + p.r - (p.id === 'torso' ? 9 : 7))
          p.x = parent.x
          p.y = parent.y + offsetY
          p.vx = parent.vx
          p.vy = parent.vy
          continue
        } else {
          p.stackedOn = null
        }
      }

      if (p.anchored) {
        const pos = getAnchorBasePos()
        p.x = pos.x
        p.y = pos.y
        p.vx = 0
        p.vy = 0
        continue
      }

      p.vy += GRAVITY * dt
      p.vx *= AIR_DRAG
      p.x += p.vx * dt
      p.y += p.vy * dt
      p.angle += p.av * dt
      p.av *= 0.985

      // Suelo
      const floorY = height - p.r - 4
      if (p.y > floorY) {
        p.y = floorY
        if (Math.abs(p.vy) > 95) {
          p.vy = -p.vy * BOUNCE
          spawnearChispas(p.x, height - 6, 4)
        } else {
          p.vy = 0
        }
        p.vx *= FLOOR_FRICTION
        p.av = p.vx / Math.max(p.r, 12)
        if (Math.abs(p.vx) < 4) p.vx = 0
      }

      // Techo
      if (p.y < p.r + 4) {
        p.y = p.r + 4
        p.vy = Math.abs(p.vy) * BOUNCE
      }

      // Paredes laterales
      if (p.x < p.r + 4) {
        p.x = p.r + 4
        p.vx = Math.abs(p.vx) * BOUNCE
      } else if (p.x > width - p.r - 4) {
        p.x = width - p.r - 4
        p.vx = -Math.abs(p.vx) * BOUNCE
      }

      // Rastro sutil de nieve al volar rápido
      const speed = Math.hypot(p.vx, p.vy)
      if (speed > 260 && Math.random() < 0.35) {
        bursts.push({
          x: p.x + (Math.random() - 0.5) * p.r,
          y: p.y + (Math.random() - 0.5) * p.r,
          vx: -p.vx * 0.12 + (Math.random() - 0.5) * 30,
          vy: -p.vy * 0.12 + (Math.random() - 0.5) * 30,
          r: 1.5 + Math.random() * 2,
          life: 0.35,
          maxLife: 0.35,
          color: '#ffffff'
        })
      }
    }

    // 2. Colisiones elásticas entre piezas libres
    for (let i = 0; i < pieces.length; i++) {
      for (let j = i + 1; j < pieces.length; j++) {
        const a = pieces[i]
        const b = pieces[j]
        if (a.stackedOn === b.id || b.stackedOn === a.id) continue
        if (a.anchored && b.anchored) continue

        const dx = b.x - a.x
        const dy = b.y - a.y
        const dist = Math.hypot(dx, dy)
        const minDist = a.r + b.r
        if (dist > 0 && dist < minDist) {
          const nx = dx / dist
          const ny = dy / dist
          const overlap = minDist - dist

          const aMov = a !== dragged && !a.anchored && !a.stackedOn
          const bMov = b !== dragged && !b.anchored && !b.stackedOn

          if (aMov && bMov) {
            const totalMass = a.mass + b.mass
            a.x -= nx * overlap * (b.mass / totalMass)
            a.y -= ny * overlap * (b.mass / totalMass)
            b.x += nx * overlap * (a.mass / totalMass)
            b.y += ny * overlap * (a.mass / totalMass)
          } else if (aMov) {
            a.x -= nx * overlap
            a.y -= ny * overlap
          } else if (bMov) {
            b.x += nx * overlap
            b.y += ny * overlap
          }

          const rvx = b.vx - a.vx
          const rvy = b.vy - a.vy
          const velAlongNormal = rvx * nx + rvy * ny
          if (velAlongNormal < 0) {
            const imp = -(1 + 0.55) * velAlongNormal / ((aMov ? 1 / a.mass : 0) + (bMov ? 1 / b.mass : 0) || 1)
            if (aMov) {
              a.vx -= (imp / a.mass) * nx
              a.vy -= (imp / a.mass) * ny
            }
            if (bMov) {
              b.vx += (imp / b.mass) * nx
              b.vy += (imp / b.mass) * ny
            }
            // Si golpean fuerte una pieza apilada/anclada, se desarma!
            if (Math.abs(velAlongNormal) > 260) {
              if (a.anchored || a.stackedOn) { a.anchored = false; soltarEncimaDe(a.id) }
              if (b.anchored || b.stackedOn) { b.anchored = false; soltarEncimaDe(b.id) }
              spawnearChispas((a.x + b.x) / 2, (a.y + b.y) / 2, 7)
            }
          }
        }
      }
    }

    // 3. Copos de nieve interactivos (reaccionan al cursor y a las bolas de nieve)
    for (const f of flakes) {
      // Viento del cursor
      const mdx = f.x - pointerX
      const mdy = f.y - pointerY
      const mdist = Math.hypot(mdx, mdy)
      if (mdist > 1 && mdist < 110) {
        const fuerza = (1 - mdist / 110) * 180
        f.vx += ((mdx / mdist) * fuerza + pointerVx * 0.28) * dt
        f.vy += ((mdy / mdist) * fuerza + pointerVy * 0.28) * dt
      }

      // Empuje por bolas de nieve en movimiento
      for (const p of pieces) {
        const pdx = f.x - p.x
        const pdy = f.y - p.y
        const pdist = Math.hypot(pdx, pdy)
        const zona = p.r + 36
        if (pdist > 1 && pdist < zona) {
          const push = (1 - pdist / zona) * 260
          f.vx += ((pdx / pdist) * push + p.vx * 0.2) * dt
          f.vy += ((pdy / pdist) * push + p.vy * 0.2) * dt
        }
      }

      // Retorno suave a caída natural
      f.vx *= 0.96
      f.vy += (28 - f.vy) * 0.04
      f.x += f.vx * dt + Math.sin(f.angle) * 6 * dt
      f.y += f.vy * dt
      f.angle += f.spin * dt

      if (f.y > height + 14) {
        f.y = -12
        f.x = Math.random() * width
        f.vx = (Math.random() - 0.5) * 14
      }
      if (f.x < -16) f.x = width + 14
      if (f.x > width + 16) f.x = -14
    }

    // 4. Chispas temporales
    for (let i = bursts.length - 1; i >= 0; i--) {
      const b = bursts[i]
      b.life -= dt
      if (b.life <= 0) {
        bursts.splice(i, 1)
        continue
      }
      b.vy += 320 * dt
      b.x += b.vx * dt
      b.y += b.vy * dt
    }
  }

  function dibujarCopoCristal(x, y, r, angle, alpha) {
    ctx.save()
    ctx.translate(x, y)
    ctx.rotate(angle)
    ctx.globalAlpha = alpha
    ctx.strokeStyle = '#e0f2fe'
    ctx.lineWidth = Math.max(0.9, r * 0.22)
    ctx.lineCap = 'round'
    for (let i = 0; i < 6; i++) {
      ctx.rotate(Math.PI / 3)
      ctx.beginPath()
      ctx.moveTo(0, 0)
      ctx.lineTo(0, -r)
      ctx.stroke()
    }
    ctx.restore()
  }

  function dibujarBolaNieve(p) {
    const grad = ctx.createRadialGradient(-p.r * 0.3, -p.r * 0.35, p.r * 0.12, 0, 0, p.r)
    grad.addColorStop(0, '#ffffff')
    grad.addColorStop(0.7, '#f1f5f9')
    grad.addColorStop(1, '#cbd5e1')

    ctx.beginPath()
    ctx.arc(0, 0, p.r, 0, Math.PI * 2)
    ctx.fillStyle = grad
    ctx.shadowColor = 'rgba(2, 6, 23, 0.38)'
    ctx.shadowBlur = 14
    ctx.shadowOffsetY = 6
    ctx.fill()
    ctx.shadowColor = 'transparent'
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.35)'
    ctx.lineWidth = 1.2
    ctx.stroke()
  }

  function dibujarPieza(p, nowSec) {
    ctx.save()
    ctx.translate(p.x, p.y)
    ctx.rotate(p.angle)

    if (p.id === 'base') {
      dibujarBolaNieve(p)
      // Botones inferiores
      ctx.fillStyle = '#1e293b'
      ctx.beginPath(); ctx.arc(0, -8, 3.6, 0, Math.PI * 2); ctx.fill()
      ctx.beginPath(); ctx.arc(0, 10, 3.8, 0, Math.PI * 2); ctx.fill()
    } else if (p.id === 'torso') {
      // Bracitos de ramita
      const wave = p.stackedOn ? Math.sin(nowSec * 3.2) * 0.18 : 0
      ctx.strokeStyle = '#8b5e3c'
      ctx.lineWidth = 4
      ctx.lineCap = 'round'
      // Brazo izq
      ctx.beginPath()
      ctx.moveTo(-p.r + 3, -2)
      ctx.lineTo(-p.r - 24, -18)
      ctx.moveTo(-p.r - 15, -12)
      ctx.lineTo(-p.r - 22, -6)
      ctx.stroke()
      // Brazo der
      ctx.save()
      ctx.translate(p.r - 3, -2)
      ctx.rotate(wave)
      ctx.beginPath()
      ctx.moveTo(0, 0)
      ctx.lineTo(26, -20)
      ctx.moveTo(16, -12)
      ctx.lineTo(25, -10)
      ctx.stroke()
      ctx.restore()

      dibujarBolaNieve(p)

      // Botones superiores
      ctx.fillStyle = '#1e293b'
      ctx.beginPath(); ctx.arc(0, -2, 3.3, 0, Math.PI * 2); ctx.fill()
      ctx.beginPath(); ctx.arc(0, 12, 3.5, 0, Math.PI * 2); ctx.fill()

      // Bufanda terracota
      ctx.fillStyle = '#c85a3a'
      ctx.beginPath()
      ctx.roundRect(10, -p.r + 2, 11, 28, 5)
      ctx.fill()
      ctx.fillStyle = '#d97757'
      ctx.beginPath()
      ctx.roundRect(-p.r + 3, -p.r - 2, (p.r - 3) * 2, 11, 5.5)
      ctx.fill()
    } else if (p.id === 'head') {
      dibujarBolaNieve(p)

      // Mejillas
      ctx.fillStyle = 'rgba(248, 113, 113, 0.34)'
      ctx.beginPath(); ctx.ellipse(-12, 5, 4.5, 2.5, 0, 0, Math.PI * 2); ctx.fill()
      ctx.beginPath(); ctx.ellipse(12, 5, 4.5, 2.5, 0, 0, Math.PI * 2); ctx.fill()

      // Ojos (siguen el cursor o se cierran al escribir contraseña)
      if (passwordFocused) {
        ctx.strokeStyle = '#0f172a'
        ctx.lineWidth = 2.1
        ctx.lineCap = 'round'
        ctx.beginPath(); ctx.arc(-7.5, -2, 3.5, Math.PI * 1.15, Math.PI * 1.85); ctx.stroke()
        ctx.beginPath(); ctx.arc(7.5, -2, 3.5, Math.PI * 1.15, Math.PI * 1.85); ctx.stroke()
      } else {
        const ang = Math.atan2(pointerY - p.y, pointerX - p.x) - p.angle
        const lookDist = pointerX > -500 ? 1.8 : 0
        const lx = Math.cos(ang) * lookDist
        const ly = Math.sin(ang) * lookDist
        ctx.fillStyle = '#0f172a'
        ctx.beginPath(); ctx.arc(-7.5 + lx, -3 + ly, 2.9, 0, Math.PI * 2); ctx.fill()
        ctx.beginPath(); ctx.arc(7.5 + lx, -3 + ly, 2.9, 0, Math.PI * 2); ctx.fill()
        ctx.fillStyle = '#ffffff'
        ctx.beginPath(); ctx.arc(-6.6 + lx, -3.9 + ly, 0.9, 0, Math.PI * 2); ctx.fill()
        ctx.beginPath(); ctx.arc(8.4 + lx, -3.9 + ly, 0.9, 0, Math.PI * 2); ctx.fill()
      }

      // Nariz de zanahoria
      ctx.fillStyle = '#f97316'
      ctx.beginPath()
      ctx.moveTo(0, 0)
      ctx.lineTo(18, 3.5)
      ctx.lineTo(0, 6.2)
      ctx.closePath()
      ctx.fill()

      // Sonrisa
      ctx.fillStyle = '#1e293b'
      for (const [sx, sy] of [[-8, 9], [-4, 11.2], [0, 12], [4, 11.2], [8, 9]]) {
        ctx.beginPath(); ctx.arc(sx, sy, 1.4, 0, Math.PI * 2); ctx.fill()
      }
    } else if (p.id === 'hat') {
      ctx.shadowColor = 'rgba(2, 6, 23, 0.4)'
      ctx.shadowBlur = 10
      ctx.shadowOffsetY = 4
      // Ala del sombrero
      ctx.fillStyle = '#1e293b'
      ctx.beginPath()
      ctx.roundRect(-26, 4, 52, 7, 3.5)
      ctx.fill()
      // Copa
      ctx.beginPath()
      ctx.moveTo(-17, 5)
      ctx.lineTo(-14, -22)
      ctx.lineTo(14, -22)
      ctx.lineTo(17, 5)
      ctx.closePath()
      ctx.fill()
      ctx.shadowColor = 'transparent'
      // Listón terracota y muérdago
      ctx.fillStyle = '#d97757'
      ctx.fillRect(-15.5, -4, 31, 6.5)
      ctx.fillStyle = '#16a34a'
      ctx.beginPath(); ctx.arc(10, -1, 2.5, 0, Math.PI * 2); ctx.fill()
      ctx.fillStyle = '#dc2626'
      ctx.beginPath(); ctx.arc(13, -2.5, 2, 0, Math.PI * 2); ctx.fill()
    }

    ctx.restore()
  }

  function renderFrame(ts) {
    if (!activo || !ctx) {
      rafId = null
      return
    }
    const dt = lastTs ? Math.min((ts - lastTs) / 1000, MAX_DT) : 0.016
    lastTs = ts

    stepFisica(dt)

    ctx.clearRect(0, 0, width, height)

    // 1. Copos interactivos
    for (const f of flakes) {
      if (f.crystal) {
        dibujarCopoCristal(f.x, f.y, f.r, f.angle, f.opacity)
      } else {
        ctx.save()
        ctx.globalAlpha = f.opacity * 0.8
        ctx.fillStyle = '#ffffff'
        ctx.beginPath()
        ctx.arc(f.x, f.y, f.r * 0.65, 0, Math.PI * 2)
        ctx.fill()
        ctx.restore()
      }
    }

    // 2. Chispas
    for (const b of bursts) {
      ctx.save()
      ctx.globalAlpha = Math.max(0, b.life / b.maxLife)
      ctx.fillStyle = b.color
      ctx.beginPath()
      ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2)
      ctx.fill()
      ctx.restore()
    }

    // 3. Piezas del muñeco (en orden de apilado)
    const nowSec = ts / 1000
    for (const p of pieces) {
      dibujarPieza(p, nowSec)
    }

    pointerVx *= 0.82
    pointerVy *= 0.82

    rafId = requestAnimationFrame(renderFrame)
  }

  function onPointerDown(e) {
    if (!activo) return
    const p = encontrarPiezaEn(e.clientX, e.clientY)
    if (p) {
      e.preventDefault()
      dragged = p
      dragStartX = e.clientX
      dragStartY = e.clientY
      dragMoved = false
      dragOffsetX = e.clientX - p.x
      dragOffsetY = e.clientY - p.y
      p.anchored = false
      p.stackedOn = null
      p.vx = 0
      p.vy = 0
      p.av = 0
      soltarEncimaDe(p.id)
      document.body.classList.add('snowman-dragging-piece')
      return
    }

    // Clic en el fondo vacío fuera de la tarjeta: ráfaga de nieve
    if (!e.target.closest('.card')) {
      spawnearChispas(e.clientX, e.clientY, 10)
    }
  }

  function onPointerMove(e) {
    if (!activo) return
    pointerVx = (e.clientX - lastPointerX) * 28
    pointerVy = (e.clientY - lastPointerY) * 28
    lastPointerX = e.clientX
    lastPointerY = e.clientY
    pointerX = e.clientX
    pointerY = e.clientY

    if (dragged) {
      const nx = e.clientX - dragOffsetX
      const ny = e.clientY - dragOffsetY
      if (Math.hypot(e.clientX - dragStartX, e.clientY - dragStartY) > 6) {
        dragMoved = true
      }
      dragged.vx = Math.max(-1400, Math.min(1400, (nx - dragged.x) * 32))
      dragged.vy = Math.max(-1400, Math.min(1400, (ny - dragged.y) * 32))
      dragged.x = Math.max(dragged.r, Math.min(width - dragged.r, nx))
      dragged.y = Math.max(dragged.r, Math.min(height - dragged.r, ny))
      dragged.av = dragged.vx * 0.008
    } else {
      const hover = Boolean(encontrarPiezaEn(e.clientX, e.clientY))
      document.body.classList.toggle('snowman-hover-piece', hover)
    }
  }

  function onPointerUp(e) {
    if (!dragged) return
    const p = dragged
    dragged = null
    document.body.classList.remove('snowman-dragging-piece')
    if (!dragMoved) {
      // Clic rápido sin arrastrar → derriba/dispersa las bolas con rebote
      derribarMuneco(e.clientX, e.clientY)
    } else {
      intentarApilar(p)
    }
  }

  function montarCanvas() {
    if (canvas) return
    canvas = document.createElement('canvas')
    canvas.id = CANVAS_ID
    canvas.setAttribute('aria-hidden', 'true')
    document.body.appendChild(canvas)
    ctx = canvas.getContext('2d')
    resizeCanvas()
    crearCoposInteractivos()
    crearPiezasArmadas()

    window.addEventListener('resize', resizeCanvas)
    window.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('pointermove', onPointerMove, { passive: true })
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onPointerUp)

    lastTs = 0
    rafId = requestAnimationFrame(renderFrame)
  }

  function desmontarCanvas() {
    if (rafId !== null) {
      cancelAnimationFrame(rafId)
      rafId = null
    }
    window.removeEventListener('resize', resizeCanvas)
    window.removeEventListener('pointerdown', onPointerDown)
    window.removeEventListener('pointermove', onPointerMove)
    window.removeEventListener('pointerup', onPointerUp)
    window.removeEventListener('pointercancel', onPointerUp)
    document.body.classList.remove('snowman-hover-piece', 'snowman-dragging-piece')
    if (canvas) {
      canvas.remove()
      canvas = null
      ctx = null
    }
    pieces = []
    flakes = []
    bursts = []
    dragged = null
  }

  function evaluarMuneco() {
    const fecha = simulatedDate ? new Date(simulatedDate.getTime()) : new Date()
    const debeEstarActivo = esDiciembre(fecha) && !(reducedMotion && reducedMotion.matches)
    activo = debeEstarActivo
    document.body.classList.toggle('is-december-snowman', activo)
    snowmanWrap.hidden = !activo
    if (activo) montarCanvas()
    else desmontarCanvas()
  }

  function programarMuneco() {
    if (seasonTimer !== null) clearTimeout(seasonTimer)
    const ahora = new Date()
    const frontera = calcularProximaFrontera(ahora)
    const restante = Math.max(0, frontera.getTime() - ahora.getTime())
    seasonTimer = setTimeout(() => {
      evaluarMuneco()
      programarMuneco()
    }, Math.min(restante, MAX_CHECK_MS))
  }

  btnReset?.addEventListener('click', (e) => {
    e.stopPropagation()
    if (activo) crearPiezasArmadas()
  })

  passwordInput?.addEventListener('focus', () => { passwordFocused = true })
  passwordInput?.addEventListener('blur', () => { passwordFocused = false })

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      if (rafId !== null) { cancelAnimationFrame(rafId); rafId = null }
    } else if (activo && canvas && rafId === null) {
      lastTs = 0
      rafId = requestAnimationFrame(renderFrame)
    }
  })
  window.addEventListener('focus', evaluarMuneco)
  window.addEventListener('pageshow', evaluarMuneco)

  evaluarMuneco()
  programarMuneco()

  Object.defineProperty(window, '__jeshaSnowmanDebug', {
    value: Object.freeze({
      simulateDate(iso) {
        const d = new Date(iso)
        if (isNaN(d.getTime())) throw new Error('Fecha inválida')
        simulatedDate = d
        evaluarMuneco()
      },
      reset() {
        simulatedDate = null
        evaluarMuneco()
      }
    }),
    enumerable: false,
    writable: false,
    configurable: true
  })
})()
