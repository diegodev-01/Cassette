---
inclusion: always
---

# Gobernanza de Specs, Steering, Planning y Diagramas

## Fuentes de Verdad y Comparación Obligatoria

- Antes de analizar, diseñar o implementar una tarea, compara `.kiro/specs/**` y `.kiro/steering/**` contra `PLANNING.es.md` y los diagramas PlantUML del proyecto.
- Busca **drift** (desalineación): endpoints o modelos distintos (`Track`, `source_badge`), timeouts distintos (`1.5s–2s`), formatos de cinta (`C-60`/`C-90`), modos del Side B, reglas de reproducción o flujos de QR/NFC/LZ-String que difieran entre código, specs, diagramas y planning.

## Potestad para Modificar Specs y Steering

- **`analyzer`:** Tiene potestad de **detectar** discrepancias y **redactar propuestas de cambio** exactas para `requirements.md`, `design.md`, `tasks.md` o archivos en `.kiro/steering/`, explicando qué cambia en `PLANNING.es.md` o en los diagramas y por qué. No debe alterar código de aplicación.
- **`orchestrator`:** Tiene potestad para **actualizar** `.kiro/specs/**` y `.kiro/steering/**` cuando el cambio sea coherente con `PLANNING.es.md` y los diagramas (o cuando el usuario lo apruebe tras detectar un hueco en el planning/diagramas), dejando trazabilidad de qué se ajustó.
- **`implementer`:** Trabaja sobre la spec y el steering vigentes. Si descubre durante la implementación que la spec o el steering contradicen el planning/diagramas o un detalle técnico real, debe **reportarlo a `orchestrator`** en lugar de inventar una regla paralela.
