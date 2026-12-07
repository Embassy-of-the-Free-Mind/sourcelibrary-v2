# Build the GPU>Opus correction prompts from the live GPU correction template (euro-gpu-correct-7567 agy-0601ef30e816f7a7):
# drop the Latin/medieval abbreviation rules, set the column rule for vertical CJK, insert the script rules, and name the
# images (page.jpg = the text-block crop, t1..t4 = full-resolution tiles) instead of "the image attached at the end".
import sys,re
T=open('/root/worktrees/job-cjk-gpu-opus-845/scripts/eval/euro-gpu-correct-7567/prompts/agy-0601ef30e816f7a7.txt').read()
def build(rules, head, lang, keep_handwritten):
    s=T
    s=s.replace('Transcribe this historical manuscript page to Markdown.', head, 1)
    s=re.sub(r'\*\*Source language:\*\*[^\n]*', f'**Source language:** {lang} Report the primary language of THIS page in the <language> tag.', s, 1)
    s=re.sub(r'\*\*Column layout:\*\*[^\n]*', '**Column layout:** see the script rules below (vertical columns, right to left). Use <column-break/> only between tiers (registers) of a divided page.', s, 1)
    a=s.index('**Handwritten manuscript rules:**'); b=s.index('**Medieval abbreviation handling:**'); c=s.index('**Untranscribable regions (CRITICAL):**')
    hw=s[a:b] if keep_handwritten else ''
    s=s[:a]+hw+rules.strip()+'\n\n'+s[c:]
    s=s.replace('1. Preserve original spelling, capitalization, punctuation. ALWAYS expand abbreviations (see rules above).','1. Preserve original characters, kana spelling and punctuation exactly as printed (see the script rules above).')
    s=s.replace('The image, attached at the end of this message, is a page of one book.','The page is the file ./page.jpg in your working directory: one leaf of one book, cropped to its printed text block. The files ./t1.jpg, ./t2.jpg, ./t3.jpg and ./t4.jpg are the same leaf at full resolution in four overlapping tiles, for reading small characters: t1 = right half, top; t2 = right half, bottom; t3 = left half, top; t4 = left half, bottom (columns run right to left, so t1 then t2 hold the first columns). Open page.jpg first for the layout, then every tile with the Read tool before you answer.')
    s=re.sub(r'\n+The page image:\s*$','\n',s)
    assert 'Medieval' not in s and 'DRAFT START' in s and '{draft}' in s
    return s
open('/root/jobs/cjk-gpu-opus-845/prompts/kor-opus.txt','w').write(build(open('/root/jobs/cjk-gpu-opus-845/prompts/kor-rules.txt').read(),'Transcribe this page of an early Korean printed book to Markdown.','The page is in literary Chinese (hanmun), possibly with hangul; transcribe every script on the page.',False))
open('/root/jobs/cjk-gpu-opus-845/prompts/jpr-opus.txt','w').write(build(open('/root/jobs/cjk-gpu-opus-845/prompts/jpr-rules.txt').read(),'Transcribe this page of an early Japanese printed book to Markdown.','The page is in Japanese or in kanbun (literary Chinese with Japanese reading marks); transcribe every script on the page.',True))
open('/root/jobs/cjk-gpu-opus-845/prompts/jms-opus.txt','w').write(build(open('/root/jobs/cjk-gpu-opus-845/prompts/jms-rules.txt').read(),'Transcribe this page of an early Japanese manuscript to Markdown.','The page is in Japanese or in kanbun (literary Chinese with Japanese reading marks); transcribe every script on the page.',True).replace('cropped to its printed text block','as photographed (not cropped)'))
