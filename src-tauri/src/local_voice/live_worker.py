# 話している間の文字を作る裏方。Rust（live.rs）から標準入力で音を受け取り、1件ごとに JSON を1行返す。
# 受け取り：種類1バイト（a＝続きの音、f＝止めた後の全体）＋長さ4バイト（リトルエンディアン）＋16kHz・モノラルの s16le
# 使い方：python -c <この文> <モデルの絶対パス> <ja / en / auto / translate>
import json
import sys
import time

import numpy as np
import torch
import whisper

RATE = 16_000
# 途中の変換に渡す長さ（秒）と、1回にかけてよい時間（秒）。どちらかを超えたら、前の方は出した文字のまま決めて、
# 次から渡さない。実測（CPU 2スレッド・日本語）は base で20秒の音に2.7秒、60秒に9秒。small は10秒の音に6秒
WINDOW = 20
SLOW = 4

out, sys.stdout = sys.stdout, sys.stderr  # 道具が画面に書く文字を、返事に混ぜない
torch.set_num_threads(2)
model = whisper.load_model(sys.argv[1], device="cpu")
language = sys.argv[2]
draft = dict(
    language=language if language in ("ja", "en") else None,
    task="translate" if language == "translate" else "transcribe",
    temperature=0,
    condition_on_previous_text=False,
    fp16=False,
)
# 🚨 whisper のコマンドは既定で5を使うが、Python から呼ぶと付かない。外すと、途中の表示を使う人だけ精度が落ちる
final = dict(draft, beam_size=5, best_of=5)


def say(value):
    out.write(json.dumps(value) + "\n")
    out.flush()


def read():
    head = sys.stdin.buffer.read(5)
    size = int.from_bytes(head[1:], "little")
    body = sys.stdin.buffer.read(size) if len(head) == 5 else b""
    if len(head) < 5 or len(body) < size:
        sys.exit()  # アプリが閉じた
    return head[:1], np.frombuffer(body, "<i2").astype(np.float32) / 32768


say({"ready": True})
done, rest = "", np.zeros(0, np.float32)
while True:
    kind, pcm = read()
    if kind == b"f":
        parts = model.transcribe(pcm, **final)["segments"]
        say({"text": "\n".join(p["text"].strip() for p in parts)})
        continue
    rest = np.concatenate([rest, pcm])
    # 声の無い音を渡すと、言っていない文が返ることがある
    if not len(rest) or np.abs(rest).max() < 0.003:
        say({"text": done.strip()})
        continue
    start = time.monotonic()
    parts = model.transcribe(rest, **draft)["segments"]
    say({"text": (done + "".join(p["text"] for p in parts)).strip()})
    long = len(rest) > WINDOW * RATE
    if long or time.monotonic() - start > SLOW:
        keep = parts[:-1] or (parts if long else [])  # 最後の区切りは、まだ話の途中のことが多い
        done += "".join(p["text"] for p in keep)
        if keep:
            rest = rest[int(keep[-1]["end"] * RATE) :]
        elif long:
            rest = rest[-RATE:]
