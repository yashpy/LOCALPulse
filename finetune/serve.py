"""Serve the LoRA classifier for the Node app (CLASSIFIER_URL)."""
import pathlib
import torch
from fastapi import FastAPI
from peft import AutoPeftModelForSequenceClassification
from pydantic import BaseModel
from transformers import AutoTokenizer

PATH = pathlib.Path(__file__).resolve().parent / "adapter"
LABELS = ["negative", "neutral", "positive"]
tok = AutoTokenizer.from_pretrained(PATH)
model = AutoPeftModelForSequenceClassification.from_pretrained(PATH).eval()
app = FastAPI()

class Req(BaseModel):
    text: str

@app.post("/classify")
def classify(r: Req):
    with torch.no_grad():
        logits = model(**tok(r.text[:2000], return_tensors="pt", truncation=True, max_length=256)).logits
    probs = torch.softmax(logits, -1)[0].tolist()
    return {"sentiment": LABELS[int(torch.tensor(probs).argmax())], "confidence": max(probs)}
