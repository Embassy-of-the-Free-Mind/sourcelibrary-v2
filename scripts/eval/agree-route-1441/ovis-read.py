#!/usr/bin/env python3
"""ovis-read.py — OvisOCR3 plain-OCR reads of a folder of page images (#1441, arm C).

PRIOR ART: the model card's own inference example (ATH-MaaS/OvisOCR3 README, "Inference"), followed setting for
setting: vLLM LLM(..., gdn_prefill_backend="triton", limit_mm_per_prompt={"image": 2}), the chat template with
enable_thinking=False, min_pixels 448*448 / max_pixels 2880*2880, prompts/plain_ocr.txt, temperature 0. Changed, as
the #1441 pre-registration fixes: max_tokens 8192 (not 16384) and gpu_memory_utilization 0.6 (the card is shared).
scripts/batch/pero-draft.py is the other draft engine; it runs PERO, not a VLM, and has no vLLM path.

  ovis-read.py <model dir> <image dir> <out.jsonl>     images are <page_id>.jpg; a page already in out.jsonl is skipped
Writes {"page_id", "text", "finish_reason", "tokens", "revision"} per line. Run with -I (the model folder is
downloaded data; nothing from it is imported, document_crosspage.py is never run).
"""
import json, os, sys, time
from pathlib import Path
from PIL import Image
from vllm import LLM, SamplingParams


def main():
    model_dir, img_dir, out = Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3])
    rev = (model_dir / 'REVISION').read_text().strip() if (model_dir / 'REVISION').exists() else None
    done = set()
    if out.exists():
        for l in out.read_text().splitlines():
            try: done.add(json.loads(l)['page_id'])
            except Exception: pass
    todo = sorted(f for f in os.listdir(img_dir) if f.endswith('.jpg') and f[:-4] not in done)
    print(f'{len(todo)} to read, {len(done)} done', flush=True)
    if not todo: return
    llm = LLM(model=str(model_dir.resolve()), tensor_parallel_size=1, gpu_memory_utilization=float(os.environ.get('GPU_UTIL', '0.6')),
              gdn_prefill_backend='triton', limit_mm_per_prompt={'image': 2}, max_model_len=16384)
    tok = llm.get_tokenizer()
    sp = SamplingParams(max_tokens=8192, temperature=0.0)
    task = (model_dir / 'prompts' / 'plain_ocr.txt').read_text(encoding='utf-8')
    prompt = tok.apply_chat_template([{'role': 'user', 'content': [{'type': 'image'}, {'type': 'text', 'text': task}]}],
                                     tokenize=False, add_generation_prompt=True, enable_thinking=False)
    B = 16
    with out.open('a') as fo:
        for i in range(0, len(todo), B):
            chunk = todo[i:i + B]
            reqs = [{'prompt': prompt, 'multi_modal_data': {'image': [Image.open(img_dir / f).convert('RGB')]},
                     'mm_processor_kwargs': {'images_kwargs': {'min_pixels': 448 * 448, 'max_pixels': 2880 * 2880}}} for f in chunk]
            t0 = time.time()
            res = llm.generate(reqs, sp, use_tqdm=False)
            for f, r in zip(chunk, res):
                o = r.outputs[0]
                fo.write(json.dumps({'page_id': f[:-4], 'text': o.text, 'finish_reason': o.finish_reason, 'tokens': len(o.token_ids), 'revision': rev}, ensure_ascii=False) + '\n')
            fo.flush()
            print(f'{i + len(chunk)}/{len(todo)} {time.time() - t0:.1f}s', flush=True)


# vLLM's engine starts in a spawned process, which re-imports this file: without the guard it fails at start-up.
if __name__ == '__main__':
    main()
