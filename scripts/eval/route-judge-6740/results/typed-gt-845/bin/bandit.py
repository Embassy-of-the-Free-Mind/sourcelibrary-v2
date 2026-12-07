# Bandit OCR (dhchoi/bandit-ocr, "Built with dots.mocr") on the Korean test leaves: the model card's transformers recipe,
# greedy, the card's decode settings. One JSON array of column regions per leaf -> one column per line, in its order.
import json,sys,os,time,torch
from PIL import Image
from qwen_vl_utils import process_vision_info
from qwen_vl_utils.vision_process import smart_resize
from transformers import AutoModelForCausalLM, AutoProcessor
MODEL=sys.argv[1]; ITEMS=sys.argv[2]; OUT=sys.argv[3]
PROMPT = ("Please output the layout information from the PDF image, including each layout element's "
    "bbox, its category, and the corresponding text content within the bbox.\n\n"
    "1. Bbox format: [x1, y1, x2, y2]\n\n"
    "2. Layout Categories: The possible categories are ['Caption', 'Footnote', 'Formula', "
    "'List-item', 'Page-footer', 'Page-header', 'Picture', 'Section-header', 'Table', 'Text', "
    "'Title'].\n\n"
    "3. Text Extraction & Formatting Rules:\n"
    "    - Picture: For the 'Picture' category, the text field should be omitted.\n"
    "    - Formula: Format its text as LaTeX.\n"
    "    - Table: Format its text as HTML.\n"
    "    - All Others (Text, Title, etc.): Format their text as Markdown.\n\n"
    "4. Constraints:\n"
    "    - The output text must be the original text from the image, with no translation.\n"
    "    - All layout elements must be sorted according to human reading order.\n\n"
    "5. Final Output: The entire output must be a single JSON object.\n")
MIN_PIXELS, MAX_PIXELS = 3136, 11289600
model=AutoModelForCausalLM.from_pretrained(MODEL,trust_remote_code=True,torch_dtype=torch.bfloat16,device_map="cuda")
proc=AutoProcessor.from_pretrained(MODEL,trust_remote_code=True)
eos=proc.tokenizer.convert_tokens_to_ids("<|endofassistant|>")
for line in open(ITEMS):
    it=json.loads(line); pid=it['page_id']; o=os.path.join(OUT,pid+'.json')
    if os.path.exists(o): continue
    path=it['page']; t0=time.time()
    with Image.open(path) as im: width,height=im.size
    gh,gw=smart_resize(height,width,factor=28,min_pixels=MIN_PIXELS,max_pixels=MAX_PIXELS)
    msgs=[{"role":"user","content":[{"type":"image","image":path,"min_pixels":MIN_PIXELS,"max_pixels":MAX_PIXELS},{"type":"text","text":PROMPT}]}]
    text=proc.apply_chat_template(msgs,tokenize=False,add_generation_prompt=True)
    images,videos=process_vision_info(msgs)
    images=[im.resize((gw,gh),Image.Resampling.LANCZOS) for im in images]
    inputs=proc(text=[text],images=images,videos=videos,padding=True,return_tensors="pt").to(model.device)
    with torch.inference_mode():
        out=model.generate(**inputs,max_new_tokens=8192,do_sample=False,eos_token_id=eos,suppress_tokens=[151643,151672])
    ans=proc.batch_decode(out[:,inputs.input_ids.shape[1]:],skip_special_tokens=True)[0]
    try: regs=json.loads(ans); ok=True
    except Exception: regs=[]; ok=False
    txt='\n'.join(r.get('text','') for r in regs if isinstance(r,dict) and r.get('category')!='Picture' and r.get('text'))
    json.dump(dict(page_id=pid,image=path,grid=[gw,gh],size=[width,height],parsed=ok,regions=regs,raw=None if ok else ans,text=txt,secs=round(time.time()-t0,1)),open(o,'w'),ensure_ascii=False)
    print(pid,ok,len(regs),len(txt),round(time.time()-t0,1),flush=True)
    del inputs,out; torch.cuda.empty_cache()
