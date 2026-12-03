# Diseño Técnico — MVP Mixtape Resurrection

## Objetivo

Definir la arquitectura técnica para crear cintas con **Side A** manual y **Side B** generado por ML, personalizar su estética de casete, reproducirlas con efectos táctiles y compartirlas vía QR / URL comprimida / Web NFC.

## Componentes y Responsabilidades

1. **Frontend PWA:**
   - Buscador de pistas (Deezer/iTunes y agregador), barra de capacidad por formato de cinta (C-60 = 30 min/lado; C-90 = 45 min/lado) y reordenamiento *Drag & Drop* en Side A.
   - Selector de intención del Side B (*Same Vibe*, *Deep Cut Discovery*, *Plot Twist*) y visualización de explicabilidad por pista.
   - Personalizador de carcasa, etiquetas (*J-Card* y pegatina central) y dedicatoria trasera.
   - Reproductor con Web Audio API (clics mecánicos, *hiss* opcional, ecualizador), animaciones de volteo A/B y carretes, y soporte QR / LZ-String / Web NFC.
2. **Backend FastAPI:**
   - Endpoints para gestión de cintas y `POST /recommend-side-b`.
   - Agregador paralelo con *timeout* de 1.5s–2s, ocultamiento silencioso de fallos y mapeo al modelo `Track`.
3. **Motor ML y Persistencia:**
   - Extracción de perfil del Side A contra dataset local (S3) y búsqueda vectorial (FAISS / ChromaDB) + ordenamiento por transiciones de BPM.
   - Persistencia relacional en PostgreSQL / Supabase y respaldo local en IndexedDB.

## Flujo de Datos Clave

1. El usuario arma el **Side A** respetando el límite de minutos del formato elegido.
2. Al solicitar **Side B**, FastAPI extrae características acústicas y etiquetas del Side A, calcula similitud/KNN, ordena por BPM y resuelve candidatos en paralelo hasta obtener versiones reproducibles con `source_badge`.
3. La cinta se guarda en backend/IndexedDB y se genera enlace/QR (con payload LZ-String opcional) o intercambio por Web NFC.
