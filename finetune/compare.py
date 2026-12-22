"""Fine tuned LoRA classifier vs GPT-4o: accuracy, macro F1, latency, cost."""
import json, os, pathlib, statistics, time
import torch
from openai import OpenAI
from peft import AutoPeftModelForSequenceClassification
from sklearn.metrics import accuracy_score, f1_score
from transformers import AutoTokenizer

ROOT = pathlib.Path(__file__).resolve().parent.parent
LABELS = ["negative", "neutral", "positive"]
GPT4O_PRICE = {"in": 2.50, "out": 10.00}  # USD per 1M tokens: verify current pricing before publishing
rows = [json.loads(l) for l in open(ROOT / "evals/data/reviews_labeled.jsonl")][140:]
gold = [r["sentiment"] for r in rows]

def run_lora():
    path = ROOT / "finetune/adapter"
    tok = AutoTokenizer.from_pretrained(path)
    model = AutoPeftModelForSequenceClassification.from_pretrained(path).eval()
    preds, lat = [], []
    for r in rows:
        t = time.perf_counter()
        with torch.no_grad():
            logits = model(**tok(r["text"], return_tensors="pt", truncation=True, max_length=256)).logits
        lat.append((time.perf_counter() - t) * 1000)
        preds.append(LABELS[int(logits.argmax())])
    return preds, lat, 0.0  # self hosted: compute cost only, ~0 marginal per call

def run_gpt4o():
    client = OpenAI()
    preds, lat, tin, tout = [], [], 0, 0
    for r in rows:
        t = time.perf_counter()
        out = client.chat.completions.create(model="gpt-4o", temperature=0, max_tokens=5, messages=[
            {"role": "system", "content": "Classify the review sentiment. Answer with one word: negative, neutral or positive."},
            {"role": "user", "content": r["text"]}])
        lat.append((time.perf_counter() - t) * 1000)
        word = out.choices[0].message.content.strip().lower()
        preds.append(word if word in LABELS else "neutral")
        tin += out.usage.prompt_tokens; tout += out.usage.completion_tokens
    cost = (tin * GPT4O_PRICE["in"] + tout * GPT4O_PRICE["out"]) / 1e6
    return preds, lat, cost

res = {}
runs = [("lora_distilroberta", run_lora)]
if os.environ.get("OPENAI_API_KEY"):
    runs.append(("gpt-4o", run_gpt4o))
else:
    res["gpt-4o"] = {"skipped": "OPENAI_API_KEY not set"}
for name, fn in runs:
    p, lat, cost = fn()
    res[name] = {"accuracy": round(accuracy_score(gold, p), 3), "macro_f1": round(f1_score(gold, p, average="macro"), 3),
                 "p50_latency_ms": round(statistics.median(lat), 1), "usd_per_1k_reviews": round(cost / len(rows) * 1000, 4), "n": len(rows)}
res["eval_set"] = "synthetic held out reviews 140 to 199 (never trained on)"
json.dump(res, open(ROOT / "finetune/results.json", "w"), indent=2)
print(json.dumps(res, indent=2))
