# Fine tuned sentiment classifier (LoRA) vs GPT-4o

Goal: replace the per review LLM classification call (the highest volume call) with a small fine tuned model, and measure accuracy, latency and cost against GPT-4o.

| Step | Command |
|---|---|
| Install (GPU or Colab T4) | `pip install -r requirements.txt` |
| Train LoRA adapter | `python train_lora.py --base distilroberta-base --epochs 4` |
| Compare vs GPT-4o | `OPENAI_API_KEY=... python compare.py` |
| Serve for the app | `uvicorn serve:app --port 8088` then set `CLASSIFIER_URL=http://localhost:8088/classify` |

Data: `yelp_review_full` (public, 1 to 5 stars mapped to negative/neutral/positive), 6k train sample, plus the synthetic dev reviews (`evals/data/reviews_labeled.jsonl` ids 000 to 139). Evaluation uses the remaining synthetic reviews (140 to 199) and a held out Yelp test sample, never seen in training. No LOCALPulse customer data is used.

LoRA config: r=8, alpha=16, dropout=0.1 on attention query/value projections. Only ~0.7% of parameters train, so it fits a free Colab T4 in minutes and the adapter is a few MB.

`compare.py` writes `finetune/results.json` with accuracy, macro F1, p50 latency and USD per 1k reviews for both models. **Results are not yet recorded in this repo**: run it and commit the json; the README eval table picks it up from there.
