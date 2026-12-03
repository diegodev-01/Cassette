# Mixtape Resurrection

## Development

### Backend (Python 3.11+)

```bash
cd backend
python3 -m venv .venv && source .venv/bin/activate
pip install -e ".[dev]"
cp .env.example .env          # optional; all values may stay empty
uvicorn app.main:app --reload # http://localhost:8000/health
pytest
```

#### Local dataset

To enrich search results and feed Side B with audio features, use a local dataset:

- Put a CSV at `backend/local/dataset.csv`. The `backend/local/` folder is gitignored.
- Set `DATASET_PATH` in `backend/.env` to that file's absolute path.
- Start uvicorn from `backend/`, so `.env` is found.

The feature values in the starter file are hand-estimated approximations for manual testing only.

### Frontend (Node 20.19+ or 22.12+)

```bash
cd frontend
npm install
cp .env.example .env          # optional; set VITE_API_BASE_URL (default http://localhost:8000)
npm run dev                   # http://localhost:5173
npm test -- --run
npm run build
```
