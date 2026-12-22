# Deploying LOCALPulse

Two supported targets. Both need Postgres 16 with the **pgvector** extension (Neon, Supabase, Cloud SQL all support it) and `npm run migrate` once per release.

**Important:** connect the app as a NON superuser role (RLS never applies to superusers). Migration 002 adds `FORCE ROW LEVEL SECURITY` so the table owner is also filtered.

## A. Vercel (current live site)
Unchanged: `vercel.json` routes `/api/*` to Express and serves `frontend/`. Add the new env vars from `backend/.env.example`, enable pgvector on the database, run `npm run migrate` against production, then deploy.

## B. GKE (Autopilot)
```bash
gcloud container clusters create-auto localpulse --region us-west1
gcloud artifacts repositories create localpulse --repository-format=docker --location us-west1
gcloud compute addresses create localpulse-ip --global
# Cloud SQL Postgres 16 (private IP) + `CREATE EXTENSION vector;`
kubectl apply -f deploy/k8s/namespace.yaml
kubectl -n localpulse create secret generic localpulse-secrets --from-env-file=backend/.env
kubectl apply -f deploy/k8s/   # after replacing PROJECT_ID / REGION / DOMAIN / TAG
```
CI/CD: `.github/workflows/deploy-gke.yml` (manual trigger) builds the image, pushes to Artifact Registry with keyless Workload Identity Federation, runs migrations and rolls out.

Costs to watch: Autopilot bills per pod resource request (2 × 100m/192Mi here), Cloud SQL smallest tier, a global static IP and load balancer. For a 3 to 5 business pilot, Vercel + Neon is cheaper; GKE is here to show production grade ops.
