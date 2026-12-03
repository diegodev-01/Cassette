# Requisitos — MVP Mixtape Resurrection

## 1. Propósito y Alcance

Definir los requisitos funcionales y no funcionales del Producto Mínimo Viable (**MVP**) de **Mixtape Resurrection**, permitiendo crear cintas digitales con un **Side A** curado manualmente, un **Side B** generado por Machine Learning, estética de casete personalizable, reproducción táctil en PWA y compartición vía QR, URL comprimida o Web NFC.

## 2. Requisitos Funcionales

### RF-01: Creación del Side A y Límites de Cinta

- El usuario debe poder buscar canciones y añadirlas al **Side A**.
- El sistema debe soportar formatos de cinta con límite de tiempo por lado (por ejemplo, **C-60** = 30 min por lado; **C-90** = 45 min por lado) y mostrar la capacidad restante de la cinta.
- El usuario debe poder reordenar las pistas del **Side A** mediante *Drag & Drop*.

### RF-02: Agregador Multi-Fuente y Modelo Normalizado (`Track`)

- El sistema debe consultar fuentes en paralelo con un *timeout* corto de **1.5s a 2s** por fuente (SoundCloud, Spotify cuando aplique/cuota lo permita, Deezer, iTunes Search API, Jamendo, Audius y dataset local en S3).
- Si una fuente falla (`401`, `403`, `429`), excede el *timeout* o no devuelve reproducción válida, el sistema debe omitirla silenciosamente sin mostrar errores bloqueantes ni frenar la respuesta.
- Cada pista debe normalizarse al modelo `Track` e incluir `source_badge` visible (por ejemplo: `via SoundCloud`, `via Deezer`, `via Dataset`).

### RF-03: Generación de Side B con Machine Learning

- El usuario debe poder generar el **Side B** desde el **Side A** eligiendo la intención: **Same Vibe**, **Deep Cut Discovery** o **Plot Twist**.
- El motor de recomendación debe extraer el perfil acústico y de etiquetas del **Side A**, calcular similitud vectorial/KNN sobre el dataset base y ordenar las pistas suavizando transiciones de BPM.
- Cada pista del **Side B** debe incluir una nota breve de explicabilidad que justifique su selección frente al **Side A**.

### RF-04: Personalización Física del Casete

- El usuario debe poder elegir el estilo de carcasa (ej. *Clear plastic 90s*, *Matte black*, *Bone white*, *Neon Edition*, *Gold Edition*).
- El usuario debe poder editar etiquetas (*J-Card* y pegatina central) con estilos tipográficos tipo marcador Sharpie, máquina de escribir o lápiz, además de escribir una dedicatoria trasera.

### RF-05: Reproductor Retro-Táctil y Compartición

- El receptor debe ver la animación de abrir la caja, extraer la cinta e insertarla en la deck, con controles de *Play*, *Pausa*, *Rebobinar*, *Adelantar rápido* y *Voltear Lado (A/B)*.
- El reproductor debe integrar Web Audio API (clics mecánicos, *hiss* analógico opcional y ecualizador visual) y animaciones sincronizadas de giro de carretes.
- La cinta debe poder compartirse mediante enlace, código QR (incluyendo opción de payload comprimido con LZ-String y datos `.vcf` cuando aplique) o intercambio por **Web NFC** en dispositivos compatibles.

## 3. Requisitos No Funcionales

### RNF-01: Offline-First y Resiliencia

- La PWA debe usar Service Workers e IndexedDB para conservar cintas creadas o recibidas y permitir abrir metadatos y payloads comprimidos (LZ-String) aun con conectividad limitada.

### RNF-02: Latencia y Degradación Elegante

- Las búsquedas y resoluciones multi-fuente no deben quedar colgadas por fuentes lentas o caídas gracias al *timeout* de 1.5s–2s y al ocultamiento silencioso de errores.

### RNF-03: Consistencia de Contratos

- El frontend, el backend FastAPI y el motor ML deben respetar el esquema `Track`, las reglas de `.kiro/steering/` y la alineación con `PLANNING.es.md` y los diagramas PlantUML.

## 4. Criterios de Aceptación del MVP

- Un usuario crea un **Side A** dentro del límite de minutos del formato elegido y reordena sus pistas.
- Al pulsar *"Generar Lado B Mágico"* con una intención seleccionada, se obtiene una lista de pistas con `source_badge`, transiciones ordenadas y nota de explicabilidad.
- El usuario personaliza la carcasa, etiquetas y dedicatoria, genera el enlace/QR/NFC y el receptor puede cargar y reproducir ambos lados en el reproductor retro.
