#!/usr/bin/env python3
"""
PRIOR ART: scripts/eval/mongol-synth-5664/train.py (#5664: Unsloth FastVisionModel LoRA on a 4-bit Qwen2.5-VL-7B,
stages base / train / infer in one file, lazy dataset, clock callback). This is that file with three changes: the
prompt names the line's language and script instead of the Kanjur, every line image is scaled to at most 112 px high
and 1,792 px wide in BOTH training and reading (MAKHZAN crops run from 40 to 600 px high, and an unscaled 4,000 px
line would overflow the 1,024-token window), and `infer` reads a list of {id, image, lang} rows instead of the
Mongolian eval folder.

Persian line reader for #851, trained on OpenITI MAKHZAN (doi 10.5334/johd.465, CC BY-NC-SA 4.0; Derek approved
internal training 2026-11-25: the weights stay on gex45, never public).

  python -I train_reader.py --stage base|train|infer --rows <jsonl> --out <dir> [--adapter DIR] [--tag T]

train: --rows is build_split.py's train.jsonl ({id, image(abs), text, lang}); writes OUT/adapter-final, train-stats.json.
base / infer: --rows is any {id, image(abs), lang[, text]} jsonl; writes OUT/reads-<tag>.jsonl {id, text, ref?, seconds}.
Files only; nothing touches Mongo or any production store.
"""
import argparse, glob, json, os, time

LANG_NAME = {'fas': 'Persian', 'ara': 'Arabic', 'ota': 'Ottoman Turkish', 'urd': 'Urdu', 'msa': 'Malay', 'mul': 'Arabic-script'}
MAX_H, MAX_W, MIN_H = 112, 1792, 28


def prompt(lang):
    name = LANG_NAME.get(lang, 'Persian')
    return (f'This image is one line of {name} text in Arabic script, from a manuscript or a lithographed or printed '
            'book. Transcribe it exactly in Unicode, as written: keep the writer\'s spelling and every dot. '
            'Output only the transcription.')


def load_image(path):
    from PIL import Image
    Image.MAX_IMAGE_PIXELS = None
    im = Image.open(path).convert('RGB')
    w, h = im.size
    s = min(MAX_H / h, MAX_W / w, 1.0)
    if h * s < MIN_H:
        s = MIN_H / h
    if s != 1.0:
        im = im.resize((max(28, int(w * s)), max(MIN_H, int(h * s))), Image.LANCZOS)
    return im


def load_rows(path, limit=None):
    rows = []
    with open(path, encoding='utf8') as f:
        for l in f:
            if l.strip():
                rows.append(json.loads(l))
            if limit and len(rows) >= limit:
                break
    return rows


def lazy_dataset(rows):
    from datasets import Dataset
    ds = Dataset.from_list([{'image': r['image'], 'text': r['text'], 'lang': r.get('lang') or 'fas'} for r in rows])

    def tf(b):
        out = []
        for i, t, lg in zip(b['image'], b['text'], b['lang']):
            out.append([{'role': 'user', 'content': [{'type': 'image', 'image': load_image(i)}, {'type': 'text', 'text': prompt(lg)}]},
                        {'role': 'assistant', 'content': [{'type': 'text', 'text': t}]}])
        return {'messages': out}
    return ds.with_transform(tf)


def load_model(args, adapter=None):
    from unsloth import FastVisionModel
    model, tok = FastVisionModel.from_pretrained(args.base, load_in_4bit=True, use_gradient_checkpointing='unsloth',
                                                 max_seq_length=args.max_len)
    if adapter:
        from peft import PeftModel
        model = PeftModel.from_pretrained(model, adapter)
    return model, tok


def infer(args, model, tok, tag):
    from unsloth import FastVisionModel
    import torch
    FastVisionModel.for_inference(model)
    items = load_rows(args.rows)
    out_path = os.path.join(args.out, f'reads-{tag}.jsonl')
    done = set()
    if os.path.exists(out_path):
        done = {json.loads(l)['id'] for l in open(out_path, encoding='utf8') if l.strip()}
    fo = open(out_path, 'a', encoding='utf8')
    todo = [it for it in items if it['id'] not in done]
    tok.tokenizer.padding_side = 'left'
    for k in range(0, len(todo), args.infer_batch):
        chunk = todo[k:k + args.infer_batch]
        ims = [load_image(it['image']) for it in chunk]
        texts = [tok.apply_chat_template([{'role': 'user', 'content': [{'type': 'image'}, {'type': 'text', 'text': prompt(it.get('lang') or 'fas')}]}],
                                         add_generation_prompt=True) for it in chunk]
        enc = tok(ims, texts, add_special_tokens=False, return_tensors='pt', padding=True).to('cuda')
        t0 = time.time()
        with torch.no_grad():
            gen = model.generate(**enc, max_new_tokens=args.max_new, do_sample=False, use_cache=True)
        dt = (time.time() - t0) / len(chunk)
        for it, g in zip(chunk, gen):
            new = g[enc['input_ids'].shape[1]:]
            new = new[new != tok.tokenizer.pad_token_id]
            text = tok.decode(new, skip_special_tokens=True).strip()
            row = {'id': it['id'], 'text': text, 'n_tokens': int(len(new)), 'seconds': round(dt, 2)}
            if 'text' in it:
                row['ref'] = it['text']
            fo.write(json.dumps(row, ensure_ascii=False) + '\n')
        fo.flush()
        print(f'[{tag}] {k + len(chunk)}/{len(todo)} {dt:.2f}s/item {text[:50]!r}', flush=True)
    fo.close()


def train(args):
    import torch
    from unsloth import FastVisionModel
    from unsloth.trainer import UnslothVisionDataCollator
    from trl import SFTTrainer, SFTConfig
    from transformers import TrainerCallback
    model, tok = load_model(args)
    model = FastVisionModel.get_peft_model(model, finetune_vision_layers=True, finetune_language_layers=True,
                                           finetune_attention_modules=True, finetune_mlp_modules=True,
                                           r=args.rank, lora_alpha=args.rank, lora_dropout=0, bias='none', random_state=3407)
    rows = load_rows(args.rows)
    ds = lazy_dataset(rows).shuffle(seed=851)
    deadline = time.time() + args.hours * 3600

    class Clock(TrainerCallback):
        def on_step_end(self, a, state, control, **kw):
            if time.time() > deadline:
                print(f'time budget reached at step {state.global_step}', flush=True)
                control.should_save = True; control.should_training_stop = True
            return control

    FastVisionModel.for_training(model)
    resume = sorted(glob.glob(os.path.join(args.out, 'ckpt', 'checkpoint-*')), key=lambda p: int(p.rsplit('-', 1)[1]))
    cfg = SFTConfig(
        per_device_train_batch_size=args.batch, gradient_accumulation_steps=args.accum,
        warmup_steps=args.warmup, max_steps=args.max_steps, learning_rate=args.lr, lr_scheduler_type='cosine',
        logging_steps=25, optim='adamw_8bit', weight_decay=0.01, seed=3407,
        output_dir=os.path.join(args.out, 'ckpt'), save_steps=args.save_every, save_total_limit=2,
        report_to='none', bf16=True, remove_unused_columns=False, dataset_text_field='',
        dataset_kwargs={'skip_prepare_dataset': True}, max_length=args.max_len, dataloader_num_workers=4,
    )
    trainer = SFTTrainer(model=model, tokenizer=tok, data_collator=UnslothVisionDataCollator(model, tok, resize='max'),
                         train_dataset=ds, args=cfg, callbacks=[Clock()])
    stats = trainer.train(resume_from_checkpoint=resume[-1] if resume else None)
    final = os.path.join(args.out, 'adapter-final')
    model.save_pretrained(final); tok.save_pretrained(final)
    json.dump({'steps': trainer.state.global_step, 'train_runtime': stats.metrics.get('train_runtime'),
               'loss_log': [h for h in trainer.state.log_history if 'loss' in h],
               'peak_vram_mib': int(torch.cuda.max_memory_allocated() / 2**20),
               'training_data': 'OpenITI MAKHZAN (CC BY-NC-SA 4.0)'},
              open(os.path.join(args.out, 'train-stats.json'), 'w'), indent=1)
    print('saved', final, flush=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--stage', required=True, choices=['base', 'train', 'infer'])
    ap.add_argument('--base', default='unsloth/Qwen2.5-VL-7B-Instruct-unsloth-bnb-4bit')
    ap.add_argument('--rows', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--adapter')
    ap.add_argument('--tag', default='lora')
    ap.add_argument('--rank', type=int, default=16)
    ap.add_argument('--batch', type=int, default=8)
    ap.add_argument('--accum', type=int, default=2)
    ap.add_argument('--lr', type=float, default=2e-4)
    ap.add_argument('--warmup', type=int, default=50)
    ap.add_argument('--max-steps', type=int, default=1500)
    ap.add_argument('--hours', type=float, default=3.5)
    ap.add_argument('--save-every', type=int, default=250)
    ap.add_argument('--max-len', type=int, default=1024)
    ap.add_argument('--max-new', type=int, default=256)
    ap.add_argument('--infer-batch', type=int, default=16)
    args = ap.parse_args()
    os.makedirs(args.out, exist_ok=True)
    if args.stage == 'train':
        train(args)
    else:
        m, t = load_model(args, adapter=args.adapter if args.stage == 'infer' else None)
        infer(args, m, t, 'base' if args.stage == 'base' else args.tag)


if __name__ == '__main__':
    main()
