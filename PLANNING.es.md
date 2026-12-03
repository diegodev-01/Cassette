**Idioma / Language:** [English](PLANNING.md) | [Español](PLANNING.es.md)

---

# 📼 PLANNING.md — Proyecto: *Mixtape Resurrection* (Nombre clave)

**Concepto:** *Tu Lado A, nuestro Lado B.*
**Resurrección (IrDA → QR/NFC):** Revive el intercambio directo, privado y sin fricciones de la era infrarroja (IrDA) combinado con la cultura física de regalar mixtapes. Cada cinta digital contiene un **Lado A** curado a mano, un **Lado B** descubierto mediante Machine Learning y, cuando aplica, una tarjeta de contacto `.vcf` local incrustada en el mismo código QR. El Lado B es opcional: una cinta puede contener solo el Lado A.

## 1. Resumen y Concepto ("Resurrección")

- **Tecnología clásica rescatada:** El ritual de grabar **Casetes (Mixtapes)** personalizados para regalar música, junto con la filosofía de compartir de forma directa y tangible (inspirada en el espíritu *peer-to-peer* de IrDA/NFC).
- **Enfoque moderno:** Una aplicación web/PWA que permite a los usuarios crear compilaciones musicales divididas en **Lado A** (curado manualmente por el usuario) y **Lado B** (generado dinámicamente por un algoritmo personalizado de Machine Learning que analiza la vibra/características del Lado A).
- **Experiencia de entrega:** El usuario diseña la estética física del casete (carcasa, etiquetas estilo manuscrito, stickers, notas de voz o texto) y lo comparte mediante un **código QR, enlace compacto o NFC**, permitiendo que el receptor "inserte" la cinta en una deck eskeuomórfica/retro y escuche sin fricciones.

---

## 🎵 Agregador de Música Multi-Fuente y Transparencia de Origen

Dado que Spotify restringe el acceso a endpoints clave (como *Audio Features* o *Recommendations*) para apps nuevas en modo desarrollo, utilizaremos una **arquitectura híbrida**:

Para maximizar la disponibilidad del catálogo sin depender de restricciones o caídas de una sola plataforma, **Cassete** utiliza un **agregador en paralelo con degradación elegante**:

### Fuentes conectadas (por prioridad y disponibilidad)

1. **SoundCloud (Fuente principal):** Catálogo abierto ideal para temas independientes, remixes, mixes y metadatos enriquecidos.
2. **Spotify (post-MVP, opcional / en vivo si la cuota lo permite):** Fuera del MVP por las restricciones de la API para apps nuevas y los límites de los términos de desarrollador sobre el uso de datos de Spotify para ML. Cuando se active, se consultará en vivo si las credenciales y los límites de tasa responden correctamente. El dataset del MVP no usa datos derivados de Spotify para entrenar.
3. **Deezer e iTunes Search API:** Búsqueda rápida sin OAuth complejo, ideal para portadas en alta resolución y previews de audio de 30s.
4. **Jamendo y Audius:** Catálogos abiertos e independientes con streaming directo, acordes con el espíritu de descubrimiento alternativo del Lado B.
5. **Dataset local (CSV/JSON local; S3/Parquet opcional):** No es una fuente de búsqueda, porque sus filas no tienen URL reproducible. Es una base estática con características de audio (tempo, energía, valencia, género) que enriquece `audio_features` y permite descubrir candidatas del Lado B. La recomendación del Lado B funciona sin conexión contra el dataset local, aunque la reproducción exige resolver cada recomendación a una fuente externa reproducible.

### Reglas del agregador

- **Consultas en paralelo con timeout corto (1.5s–2s):** Todas las fuentes activas se consultan de forma simultánea.
- **Ocultamiento automático de errores:** Si una fuente devuelve un error (`401`, `403`, `429`), agota el tiempo de espera o carece de un enlace/stream de audio válido (por ejemplo, restricciones de Spotify), se omite silenciosamente sin mostrar errores al usuario ni ralentizar la respuesta.
- **Insignia de origen visible (`source_badge`):** Cada pista en el tracklist del Lado A y del Lado B muestra una etiqueta clara con su procedencia real (`via SoundCloud`, `via Audius`, `via Deezer`, `via iTunes`, `via Jamendo`; `via Spotify` es post-MVP y `via Dataset` no se usa en la búsqueda, porque el dataset solo enriquece pistas y aporta candidatas del Lado B), aportando transparencia y sensación de compilación artesanal.

---

## 3. Arquitectura Técnica Propuesta

### Frontend (Experiencia Retro-Táctil)

- **Framework:** React / Next.js (o Vite + React) con Tailwind CSS.
- **Animaciones y Audio:**
  - Web Audio API (para efectos realistas de cinta: clics mecánicos de *Play/Stop/Rewind*, sutil *hiss* analógico opcional de cinta y ecualizador visual).
  - Framer Motion o CSS 3D Transforms para voltear el casete (Lado A $\leftrightarrow$ Lado B) y girar los carretes en sincronía con el progreso de la pista.
- **PWA y Offline-First:** Service Workers + IndexedDB para guardar localmente los casetes creados y permitir compartir metadatos vía QR incluso con mala conectividad.

### Backend y Machine Learning

- **API y Lógica:** FastAPI (Python) — ideal para servir tanto los endpoints REST como el modelo de recomendación en un mismo lugar.
- **Base de datos:** PostgreSQL o Supabase (para almacenar mixtapes creados, configuraciones visuales y estadísticas) + ChromaDB / FAISS (para búsqueda rápida de similitud vectorial musical).
- **Motor de ML (Lado B):**
  - **Enfoque 1 (Filtrado basado en contenido):** Vectorización de características acústicas (`valence`, `energy`, `tempo`, `danceability`) + distancia L2 (euclidiana) para preservar la "vibra" del Lado A. Se usa L2 porque conserva el nivel de cada característica, mientras que el coseno trata como idénticas una pista calmada y una intensa con las mismas proporciones.
  - **Enfoque 2 (Transiciones inteligentes):** Ordenar las pistas del Lado B suavizando los cambios de BPM (tempo) para que se sienta como un mix hecho por un DJ o un amigo atento.

### Compartir e Intercambio (Inspiración IrDA / Tangibilidad)

- **QR dinámico / Payload compacto:** Generación de QR de alta densidad (`qrcode.react`) apuntando a `tuapp.com/tape/{id}` o codificando una versión ligera del mixtape (IDs de pistas + tema visual) directamente en la URL mediante compresión LZ-String (¡funciona incluso sin base de datos!). Al cargar, el cliente resuelve primero los IDs desde IndexedDB local y, si no puede, los consulta al backend (`POST /tracks/resolve`). Cuando un casete compartido se carga o se reproduce con conexión, el cliente siempre resuelve URLs de reproducción nuevas mediante `POST /tracks/resolve`; IndexedDB solo guarda metadatos en caché, y la reproducción sin conexión usa únicamente el audio ya cacheado por el Service Worker.
- **Web NFC API:** En dispositivos Android compatibles (Chrome), permitir que dos teléfonos se toquen para "pasar el casete" físicamente.

### Modelo de Pista Normalizado (`Track`)

Todas las fuentes se mapean a una estructura común antes de llegar al frontend o al motor de recomendación:

```json
{
  "track_id": "sc_9847123",
  "source": "SoundCloud",
  "source_badge": "via SoundCloud",
  "title": "Midnight Tape Loop",
  "artist": "Lo-Fi Collective",
  "album_art_url": "https://...",
  "duration_sec": 184,
  "playback": {
    "type": "stream | preview | embed | external_only",
    "url": "https://..."
  },
  "tags": ["ambient", "downtempo", "instrumental"],
  "audio_features": {
    "energy": 0.42,
    "valence": 0.35,
    "tempo": 92.0
  }
}
```

`audio_features` puede ser `null` hasta que se enriquezca desde el dataset. `external_only` existe en el modelo, pero el agregador descarta esas pistas.

### Flujo del Motor de Recomendación — Lado B (Con paso de enriquecimiento)

```markdown
### Pipeline del Lado B (ML + Multi-Fuente)
1. **Extracción del perfil del Lado A:** Extraer etiquetas, géneros y características de audio de las pistas seleccionadas por el usuario (emparejando los metadatos de la API con el dataset local).
2. **Puntuación de similitud:** Un modelo ligero en Python (distancia L2 / KNN sobre características y etiquetas; L2 conserva el nivel de cada característica, que el coseno ignora) selecciona pistas candidatas que encajan con la vibra del Lado A e incorporan descubrimiento.
3. **Resolución multi-fuente:** Cada candidata se consulta en paralelo en SoundCloud, Spotify (post-MVP), Deezer, iTunes, Audius y Jamendo. Se conserva la primera versión reproducible y se adjunta su `source_badge` en el inserto/funda del Lado B.
```

---

## 4. Funcionalidades Principales (MVP)

### Fase 1: El Creador de Mixtapes (Lado A)

- [ ] Buscador de canciones conectado a la API de Deezer/iTunes.
- [ ] Límite de tiempo realista por lado (ej. C-60 = 30 min por lado, o C-90 = 45 min por lado) con una barra de capacidad restante de la cinta.
- [ ] Reordenamiento de pistas mediante *Drag & Drop* en el Lado A.

### Fase 2: El Algoritmo "Lado B" (ML)

- [ ] Botón *"Generar Lado B Mágico"*.
- [ ] Selector de "Intención del Lado B":
  - *Misma vibra* (alta similitud vectorial).
  - *Joyita oculta / Deep Cut* (misma energía/valencia, artistas menos conocidos).
  - *Giro argumental / Plot Twist* (contraste emocional controlado).
- [ ] Explicabilidad: Mostrar una pequeña etiqueta en cada pista del Lado B (ej. *"Elegida por compartir el groove nostálgico de [Pista del Lado A]"*).

### Fase 3: Personalización Física del Casete

- [ ] Selector de carcasa: Plástico transparente (90s), Negro mate, Blanco hueso, Edición Neón, Edición Dorada.
- [ ] Editor de etiquetas (*J-Card* y pegatina central): Tipografía tipo marcador Sharpie, máquina de escribir o lápiz.
- [ ] Dedicatoria personal escrita en la parte trasera de la caja.

### Fase 4: Reproductor y Compartir (QR / NFC)

- [ ] Vista del receptor: Animación de abrir la caja acrílica, sacar el casete e insertarlo en la deck.
- [ ] Controles físicos: Play, Pausa, Rebobinar, Adelantar rápido (con sonido de cinta acelerada) y botón físico **Voltear Lado (A/B)**.
- [ ] Generador de tarjeta imprimible/descargable con el código QR y arte de portada listo para enviar por WhatsApp/Instagram.

---

## 5. Roadmap de Desarrollo (4 Pasos)

- **1: Fundamentos y Audio.** Configuración del proyecto, integración con la API de Deezer/iTunes, reproductor básico con Web Audio API y diseño visual animado del casete en CSS/SVG. *Nota:* la reproducción completa con deck retro, las animaciones y el volteo se entregan en la Fase 4 del MVP (ver sección 4); la Fase 1 solo construye el creador de cintas (búsqueda, capacidad, reordenamiento).
- **2: Motor de ML (Lado B).** Limpieza del dataset musical, script en Python (Scikit-Learn / FAISS) para similitud vectorial y exposición del endpoint `/recommend-side-b`.
- **3: Estudio de Personalización.** Editor de etiquetas, selección de carcasa, y límites de minutos por cinta.
- **4: Compartir, NFC/QR y Pulido.** Persistencia local (IndexedDB), URLs comprimidas + implementación de QR, soporte experimental de Web NFC, efectos de sonido mecánicos y despliegue en producción.

---

## 6. Backlog de Valor Añadido (10 Ideas Extra)

1. **Grabadora de voz "Intro/Outro" (Estilo locutor de radio):** Permitir que los usuarios graben un clip de audio de 10–15 segundos con filtro *lo-fi* de micrófono vintage al inicio del Lado A o B para dedicar el casete con su propia voz.
2. **Desgaste analógico progresivo (Tape Wear):** Cada vez que el receptor reproduce el casete, la cinta envejece sutilmente (aumentando un 0.5% el ruido de fondo tipo *hiss* de cinta/vinilo o añadiendo una marca de uso en la etiqueta), animándolo a cuidarlo o a "rebobinarlo".
3. **Modo "Escucha Sincronizada" (Walkman Compartido):** Generar un enlace donde dos personas (como compartiendo audífonos con cable) escuchen exactamente el mismo segundo de la cinta al mismo tiempo con reacciones en vivo.
4. **Casetes colaborativos ("Pasa la cinta"):** Tú armas el Lado A, envías el QR a un amigo y tu amigo tiene 24 horas para curar el Lado B (o dejar que la IA complete el resto) antes de sellar el casete para siempre.
5. **Escáner de portada con IA (Generador de Arte Retro):** A partir de la letra y el ambiente del Lado A, generar una ilustración estilo portada de casete de los 80/90 para la caja (*J-Card*).
6. **Bloqueo "Sin Saltar Pistas" (Modo Purista):** Opción activable por el creador donde el receptor **no puede saltar pistas** directamente; para avanzar, debe mantener presionado el botón físico *Adelantar Rápido (>>)* mientras escucha el zumbido de la cinta acelerada, tal como en la vida real.
7. **Mensajes ocultos al rebobinar (Backmasking / Pista Oculta):** Permitir esconder una canción o nota secreta al final del Lado B que solo suena si dejas correr la cinta durante 10 segundos de silencio tras la última canción.
8. **Exportación de portada o "Ticket/Recibo" en PDF imprimible:** Generar un PDF a escala real (1:1) con marcas de corte para que el usuario pueda imprimir la portada en papel, doblarla y meterla en una caja física real de casete junto con el código QR.
9. **Cápsula del tiempo musical:** Programar el casete para que el QR muestre un candado en la caja y solo permita reproducir el Lado B en una fecha específica (ej. un cumpleaños, aniversario o dentro de 1 año).
10. **Medidor de compatibilidad musical:** Al abrir un casete recibido, si el receptor también tiene perfil o historial en la app, mostrar un porcentaje de afinidad (*"Su vibra musical coincide en un 84%"*) basado en los vectores de nuestro modelo de ML.
