import sys,re,unicodedata
sys.path.insert(0,'/root/jobs/typed-gt-845/py')
import opencc
_jp2t=opencc.OpenCC('jp2t'); _t2s=opencc.OpenCC('t2s')
# Kanripo house table (scripts/eval/zh-skqs-5568-kanripo.mjs VARIANTS), applied first
KR={'徳':'德','増':'增','䘮':'喪','録':'錄','説':'說','衞':'衛','庿':'廟','蔵':'藏','逺':'遠','嵗':'歲','圎':'圓','曽':'曾','黄':'黃','爲':'為','𤣥':'玄','摠':'總','盖':'蓋','却':'卻','卽':'即','旣':'既','敎':'教','毎':'每','靑':'青','呉':'吳','别':'別','兾':'冀','竒':'奇','着':'著','隂':'陰','恊':'協'}
# a few frequent print variants not in OpenCC (checked by eye against the reads; folded both sides)
EXTRA={'冝':'宜','㒺':'罔','觧':'解','徃':'往','囙':'因','乗':'乘','於':'於','无':'無','亊':'事','𫝊':'傳','脩':'修','叅':'參','廼':'乃','迺':'乃','荅':'答','觀':'觀','舩':'船','恠':'怪','捴':'總','揔':'總','虗':'虛','虚':'虛','勑':'敕','敇':'敕','畧':'略','峯':'峰','啇':'商','卄':'廿','冨':'富','凢':'凡','𠃔':'允','珎':'珍','茟':'筆','々':'々'}
HAN=re.compile(r'[㐀-䶿一-鿿豈-﫿\U00020000-\U0003ffff々〆〇]')
KANA=re.compile(r'[ぁ-ゖァ-ヺーゝゞヽヾ]')
HANGUL=re.compile(r'[가-힯ᄀ-ᇿ㄰-㆏]')
def letters(t):
    t=unicodedata.normalize('NFC',t)
    return ''.join(c for c in t if HAN.match(c) or KANA.match(c) or HANGUL.match(c))
SMALL=str.maketrans('ぁぃぅぇぉっゃゅょゎゕゖ','あいうえおつやゆよわかけ')
def kana_fold(c):
    o=ord(c)
    if 0x30a1<=o<=0x30f6: c=chr(o-0x60)  # katakana -> hiragana
    c=c.translate(SMALL)
    d=unicodedata.normalize('NFD',c); d=d.replace('゙','').replace('゚','')
    c=unicodedata.normalize('NFC',d)
    if c in 'ゝゞヽヾ': c='ゝ'
    if c=='ゐ': c='い'
    if c=='ゑ': c='え'
    if c=='ー': c=''
    return c
def han_fold(c):
    c=KR.get(c,c); c=EXTRA.get(c,c)
    c=_jp2t.convert(c); c=_t2s.convert(c)
    return c
_cache={}
def fold(t):
    out=[]
    for c in letters(t):
        r=_cache.get(c)
        if r is None:
            if KANA.match(c): r=kana_fold(c)
            elif HAN.match(c): r=han_fold(c)
            else: r=c
            _cache[c]=r
        out.append(r)
    return ''.join(out)
