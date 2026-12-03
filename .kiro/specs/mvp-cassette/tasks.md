# Tareas de Implementación — MVP Mixtape Resurrection

## Fase 1: Fundamentos, Agregador y Side A

- [ ] Configurar estructura base del proyecto (Frontend PWA + Backend FastAPI).
- [ ] Implementar el modelo normalizado `Track` y el agregador paralelo con *timeout* (1.5s–2s), ocultamiento de errores y `source_badge`.
- [ ] Construir buscador de canciones, control de capacidad por lado (C-60 / C-90) y *Drag & Drop* en Side A.

## Fase 2: Motor ML — Side B

- [ ] Preparar dataset local de características de audio (`tempo`, `energy`, `valence`, `danceability`, `tags`) e índice vectorial (FAISS / ChromaDB).
- [ ] Implementar estrategia de similitud/KNN para *Same Vibe*, *Deep Cut Discovery* y *Plot Twist*, junto con suavizado de transiciones BPM y nota de explicabilidad.
- [ ] Exponer el endpoint `POST /recommend-side-b` y conectarlo con la resolución multi-fuente.

## Fase 3: Personalización Física de la Cinta

- [ ] Crear selector de carcasas (*Clear plastic 90s*, *Matte black*, *Bone white*, *Neon Edition*, *Gold Edition*).
- [ ] Implementar editor de *J-Card*, pegatina central (tipografías tipo Sharpie, máquina de escribir o lápiz) y dedicatoria trasera.

## Fase 4: Reproductor Retro, Compartir y Persistencia

- [ ] Implementar reproductor con Web Audio API (clics mecánicos, *hiss* opcional, ecualizador), animación de volteo A/B y giro de carretes.
- [ ] Añadir persistencia en PostgreSQL/Supabase + IndexedDB y compartir vía QR / payload LZ-String / Web NFC.
