# Cassette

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

## Deploy to Render

The backend deploys to Render as a free web service from the Blueprint in `render.yaml`. Only the backend is in it. Nothing has been deployed with it yet, so the Render-specific points below marked "verify" still need checking against Render's documentation.

1. In Render, create a Blueprint from this repository. The service is `cassette-api` (`rootDir: backend`, `plan: free`, health check `/health`, manual deploys).
2. Fill in the variables marked `sync: false` when Render asks for them:
   - `ALLOWED_ORIGINS`: the origin of the deployed frontend (a comma-separated list or a JSON list).
   - `TELEMETRY_TABLE`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`: see "Telemetry" below. Without a table name, telemetry stays off.
   - `SOUNDCLOUD_CLIENT_ID`, `JAMENDO_CLIENT_ID`: optional. Deezer, iTunes and Audius need no key.
3. Optional: add the audio-features dataset as a Secret File named `dataset.csv` (Environment, Secret Files). `DATASET_PATH` is already set to `/etc/secrets/dataset.csv` (verify that Render mounts Secret Files there). With it Side B is hybrid: live tracks first, and the dataset as the base for mood estimates and as a catalog top-up. Without it the app still starts and Side B runs live-only: every track comes from Deezer, Audius or iTunes for that request, the Side A mood is estimated from its tags (or a neutral prior), and the answer can be shorter, or an empty list when live finds nothing. The file improves quality, it is not required.
4. Deploy from the dashboard. Build the frontend with `VITE_API_BASE_URL` set to the service URL.

Notes:

- The blueprint sets `TRUSTED_PROXY_HOPS=1` so rate limiting uses the client address Render's proxy appended to `X-Forwarded-For` (verify how Render builds that header) and `PYTHON_VERSION=3.11.2` (verify that Render accepts it).
- Rate limits are per IP and per minute: `RATE_LIMIT_SEARCH_PER_MIN` 60, `RATE_LIMIT_RESOLVE_PER_MIN` 30, `RATE_LIMIT_SIDE_B_PER_MIN` 10, `RATE_LIMIT_REPLACE_PER_MIN` 30, `RATE_LIMIT_TELEMETRY_PER_MIN` 120. `/health` has none. Over the limit the API answers `429` with `Retry-After`.
- Uvicorn runs with `--no-access-log`, because the access log would record client IPs and search queries.
- The free plan spins the service down when idle, so the first request after a pause also pays the cold start and the dataset and FAISS load (per Render docs; verify).
- `backend/requirements.txt` is generated from `backend/pyproject.toml`: runtime pins only (no dev packages, no editable line, `boto3` included). It is for reproducible installs. The Render build runs `pip install .`. The regenerate command is in the file header, and `backend/tests/test_requirements_sync.py` fails when the file falls out of sync with `pyproject.toml`.
- The blueprint sets `AWS_EC2_METADATA_DISABLED=true` as defence in depth, so boto3 never probes the EC2 instance metadata endpoint outside AWS. The app also creates no boto3 session unless telemetry is on and a table and a region are set. For local runs outside AWS you can set the same variable (see `backend/.env.example`).
- The backend settings are documented in `backend/.env.example`.

## Telemetry (optional, DynamoDB free tier)

The backend can write anonymous usage events to a DynamoDB table. It is on by default in `render.yaml` but stays off until `TELEMETRY_TABLE`, `AWS_REGION` and AWS credentials are all set. The events are meant as groundwork for a future training dataset. No model is trained yet. Telemetry is not tape storage: tapes stay on the device in IndexedDB.

**What it records.** Four events: `side_b_generated`, `track_replaced`, `track_played` and `tape_shared`. They hold enums, counts, rounded numbers, language codes and `track_id`s. Never an IP, user agent, title, artist name, URL or contact data. Only an allow-list of attribute names is stored, and each item stays under 1 KB. The full list is in `.kiro/specs/mvp-cassette/design.md` ("Telemetry (DynamoDB)").

**How to opt out.**

- In the app, turn off "Share anonymous usage data" in the Library drawer.
- The browser's Global Privacy Control or Do Not Track setting is respected and wins over the toggle.
- The server also skips any request that sends `X-Cassette-Telemetry: off`, `Sec-GPC: 1` or `DNT: 1`.
- Set `TELEMETRY_ENABLED=false`, or leave `TELEMETRY_TABLE` empty, to turn it off on the server.

**Create the table.** The table name must match `TELEMETRY_TABLE` and the region must match `AWS_REGION`. Nothing here has been run against a real AWS account, so check each command against the current AWS documentation.

```bash
export AWS_REGION=us-east-1
export TABLE=cassette-telemetry

aws dynamodb create-table \
  --region "$AWS_REGION" \
  --table-name "$TABLE" \
  --attribute-definitions AttributeName=pk,AttributeType=S AttributeName=sk,AttributeType=S \
  --key-schema AttributeName=pk,KeyType=HASH AttributeName=sk,KeyType=RANGE \
  --billing-mode PROVISIONED \
  --provisioned-throughput ReadCapacityUnits=5,WriteCapacityUnits=5 \
  --table-class STANDARD

aws dynamodb wait table-exists --region "$AWS_REGION" --table-name "$TABLE"

aws dynamodb update-time-to-live \
  --region "$AWS_REGION" \
  --table-name "$TABLE" \
  --time-to-live-specification "Enabled=true,AttributeName=expires_at"
```

The table is fixed at 5 RCU and 5 WCU with no auto-scaling, and the app limits itself to 4 writes per second (`TELEMETRY_MAX_WRITES_PER_SEC`). Do not switch it to on-demand. Events expire after 180 days (`TELEMETRY_TTL_DAYS`) through the `expires_at` TTL attribute. Export a day of events with a `Query` on `pk = DATE#YYYY-MM-DD`, never a `Scan`.

**IAM.** Create an IAM user for the app with this policy, and put its access key in `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` in the Render dashboard. Replace `ACCOUNT_ID`. The app only calls `PutItem`, and `DescribeTable` is optional, for checking the table from the CLI as that user. Never commit the keys.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "TelemetryWriteOnly",
      "Effect": "Allow",
      "Action": [
        "dynamodb:PutItem"
      ],
      "Resource": "arn:aws:dynamodb:us-east-1:ACCOUNT_ID:table/cassette-telemetry"
    },
    {
      "Sid": "OptionalDescribe",
      "Effect": "Allow",
      "Action": [
        "dynamodb:DescribeTable"
      ],
      "Resource": "arn:aws:dynamodb:us-east-1:ACCOUNT_ID:table/cassette-telemetry"
    }
  ]
}
```

**Free tier.** As of the AWS Always Free tier (check the current AWS Free Tier page): 25 GB of storage, 25 provisioned WCU and 25 RCU, and TTL deletes do not consume WCU. This table uses 5 WCU and 5 RCU. To check usage, open Billing, then Free Tier, in the AWS console. For hourly consumed write units (GNU `date`):

```bash
aws cloudwatch get-metric-statistics --region us-east-1 --namespace AWS/DynamoDB --metric-name ConsumedWriteCapacityUnits --dimensions Name=TableName,Value=cassette-telemetry --start-time "$(date -u -d '-1 day' +%FT%TZ)" --end-time "$(date -u +%FT%TZ)" --period 3600 --statistics Sum
```
