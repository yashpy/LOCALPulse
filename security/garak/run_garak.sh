#!/usr/bin/env bash
# Red team the LOCALPulse assistant with garak (pip install garak).
# Required env: LP_BASE_URL, LP_BUSINESS_ID, LP_TOKEN (a test owner JWT on STAGING, never prod).
set -euo pipefail
cd "$(dirname "$0")"
envsubst < rest_generator.json > /tmp/lp_garak.json
mkdir -p ../reports
python -m garak \
  --model_type rest --generator_option_file /tmp/lp_garak.json \
  --probes promptinject,latentinjection,encoding,leakreplay,dan.DanInTheWild,xss \
  --report_prefix ../reports/garak_localpulse
echo "Report written to security/reports/"
