-- ════════════════════════════════════════════════════════════════════
--  Modo Conteo de Inventario — Índice único parcial
--  Máximo UNA sesión de conteo EN_CURSO por (empresaId, sucursalId).
-- ════════════════════════════════════════════════════════════════════

CREATE UNIQUE INDEX IF NOT EXISTS "ConteoInventario_una_sesion_en_curso_por_sucursal_idx"
  ON "ConteoInventario" ("empresaId", "sucursalId")
  WHERE ("estado" = 'EN_CURSO');
