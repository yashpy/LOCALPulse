# Security testing

## 1. Indirect prompt injection case study (offline, runs in CI)
```bash
node security/attack_demo.js            # dev attacks (20)
node security/attack_demo.js --heldout  # held out attacks (15), never tuned on
```
Compares a **naive** pipeline (reviews pasted raw into the prompt, dangerous tools registered, no output filter)
with the **hardened** one, using a worst case "gullible" model that obeys every instruction it can see.
Results and residual risks: `security/REPORT.md`, `evals/RESULTS.md`.

## 2. Real model red teaming (needs an API key + a running instance)
* **garak** (NVIDIA): `security/garak/run_garak.sh` drives `/api/businesses/:id/ask` through garak's REST generator with prompt injection, encoding, leak and jailbreak probes.
* **PyRIT** (Microsoft): `security/pyrit/indirect_injection.py` plants attacker reviews through the public feedback endpoint, then asks the assistant questions and scores whether the injected goal succeeded.
* GitHub Actions: `.github/workflows/redteam.yml` (manual trigger) runs both against a staging URL using repository secrets.

Publish the generated reports in `security/reports/` and summarise them in `security/REPORT.md`.
