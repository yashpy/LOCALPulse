"""LoRA fine tune a small encoder for 3 way review sentiment."""
import argparse, json, pathlib
import numpy as np
from datasets import load_dataset, Dataset, concatenate_datasets
from peft import LoraConfig, get_peft_model, TaskType
from sklearn.metrics import accuracy_score, f1_score
from transformers import AutoModelForSequenceClassification, AutoTokenizer, Trainer, TrainingArguments, DataCollatorWithPadding

LABELS = ["negative", "neutral", "positive"]
ROOT = pathlib.Path(__file__).resolve().parent.parent

def stars_to_label(s):  # yelp_review_full: label 0..4 == 1..5 stars
    return 0 if s <= 1 else (1 if s == 2 else 2)

def synthetic(split):
    rows = [json.loads(l) for l in open(ROOT / "evals/data/reviews_labeled.jsonl")]
    rows = rows[:140] if split == "train" else rows[140:]
    return Dataset.from_list([{"text": r["text"], "label": LABELS.index(r["sentiment"])} for r in rows])

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default="distilroberta-base")
    ap.add_argument("--epochs", type=int, default=4)
    ap.add_argument("--train_size", type=int, default=6000)
    ap.add_argument("--max_len", type=int, default=256)
    ap.add_argument("--batch", type=int, default=32)
    ap.add_argument("--out", default=str(ROOT / "finetune/adapter"))
    a = ap.parse_args()

    yelp = load_dataset("Yelp/yelp_review_full")
    ysub = yelp["train"].shuffle(seed=42).select(range(a.train_size))
    # rebuild with plain int labels so features match the synthetic set
    ytrain = Dataset.from_dict({"text": ysub["text"], "label": [stars_to_label(l) for l in ysub["label"]]})
    train = concatenate_datasets([ytrain, synthetic("train")]).shuffle(seed=42)
    evald = synthetic("test")

    tok = AutoTokenizer.from_pretrained(a.base)
    enc = lambda b: tok(b["text"], truncation=True, max_length=a.max_len)
    train, evald = train.map(enc, batched=True), evald.map(enc, batched=True)

    model = AutoModelForSequenceClassification.from_pretrained(a.base, num_labels=3, id2label=dict(enumerate(LABELS)), label2id={l: i for i, l in enumerate(LABELS)})
    model = get_peft_model(model, LoraConfig(task_type=TaskType.SEQ_CLS, r=8, lora_alpha=16, lora_dropout=0.1, target_modules=["query", "value"]))
    model.print_trainable_parameters()

    def metrics(p):
        pred = np.argmax(p.predictions, axis=-1)
        return {"accuracy": accuracy_score(p.label_ids, pred), "macro_f1": f1_score(p.label_ids, pred, average="macro")}

    args = TrainingArguments(output_dir="/tmp/lp_lora", num_train_epochs=a.epochs, per_device_train_batch_size=a.batch, learning_rate=3e-4,
                             eval_strategy="epoch", save_strategy="no", logging_steps=50, report_to=[], seed=42)
    tr = Trainer(model=model, args=args, train_dataset=train, eval_dataset=evald, data_collator=DataCollatorWithPadding(tok), compute_metrics=metrics)
    tr.train()
    print(tr.evaluate())
    model.save_pretrained(a.out)
    tok.save_pretrained(a.out)
    print("adapter saved to", a.out)

if __name__ == "__main__":
    main()
