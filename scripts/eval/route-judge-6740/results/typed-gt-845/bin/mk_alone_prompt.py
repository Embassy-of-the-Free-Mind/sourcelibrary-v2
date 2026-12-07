# Opus-alone read prompts: the LIVE OCR prompt with the same cell rules the GPU>Opus corrector got (cjk-gpu-opus-845
# prompts/<cell>-rules.txt, inserted the way that job's mkprompt.py did), the same images (page.jpg + four tiles), and NO draft.
import re
T=open('/root/jobs/cjk-gpu-opus-845/live-ocr-prompt.txt').read()
R='/root/worktrees/job-typed-gt-845/scripts/eval/route-judge-6740/results/cjk-gpu-opus-845/prompts/'
IMG_FULL="The page is the file ./page.jpg in your working directory: one leaf of one book, {crop}. The files ./t1.jpg, ./t2.jpg, ./t3.jpg and ./t4.jpg are the same leaf at full resolution in four overlapping tiles, for reading small characters: t1 = right half, top; t2 = right half, bottom; t3 = left half, top; t4 = left half, bottom (columns run right to left, so t1 then t2 hold the first columns). Open page.jpg first for the layout, then every tile with the Read tool before you answer."
def build(rules, head, lang, keep_handwritten, crop):
    s=T
    s=s.replace('Transcribe this historical manuscript page to Markdown.', head, 1)
    assert head in s
    s=re.sub(r'\*\*Source language:\*\*[^\n]*', f'**Source language:** {lang} Report the primary language of THIS page in the <language> tag.', s, 1)
    s=re.sub(r'\*\*Column layout:\*\*[^\n]*', '**Column layout:** see the script rules below (vertical columns, right to left). Use <column-break/> only between tiers (registers) of a divided page.', s, 1)
    a=s.index('**Handwritten manuscript rules:**'); b=s.index('**Medieval abbreviation handling:**'); c=s.index('**Untranscribable regions (CRITICAL):**')
    s=s[:a]+(s[a:b] if keep_handwritten else '')+rules.strip()+'\n\n'+s[c:]
    s=s.replace('1. Preserve original spelling, capitalization, punctuation. ALWAYS expand abbreviations (see rules above).','1. Preserve original characters, kana spelling and punctuation exactly as printed (see the script rules above).')
    assert 'Medieval' not in s
    s=s.rstrip()+'\n\n**This call:** '+IMG_FULL.format(crop=crop)+' Transcribe the page from the images. Write the transcription, in the format above, between two marker lines, <<<BEGIN>>> and <<<END>>>. Output nothing outside the markers: no preamble, no plan, no summary.\n'
    return s
open('/root/jobs/typed-gt-845/opus-alone/prompts/kor-alone.txt','w').write(build(open(R+'kor-rules.txt').read(),'Transcribe this page of an early Korean printed book to Markdown.','The page is in literary Chinese (hanmun), possibly with hangul; transcribe every script on the page.',False,'cropped to its printed text block'))
open('/root/jobs/typed-gt-845/opus-alone/prompts/jpr-alone.txt','w').write(build(open(R+'jpr-rules.txt').read(),'Transcribe this page of an early Japanese printed book to Markdown.','The page is in Japanese or in kanbun (literary Chinese with Japanese reading marks); transcribe every script on the page.',True,'cropped to its printed text block'))
open('/root/jobs/typed-gt-845/opus-alone/prompts/jms-alone.txt','w').write(build(open(R+'jms-rules.txt').read(),'Transcribe this page of an early Japanese manuscript to Markdown.','The page is in Japanese or in kanbun (literary Chinese with Japanese reading marks); transcribe every script on the page.',True,'as photographed (not cropped)'))
