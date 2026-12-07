/**
 * Kyujanggak catalogue parsing (scripts/import/kyujanggak-enumerate.mjs, #867). The importer bins
 * Korean books into the quality map's half-century squares from 간행연도, so the refusals matter as
 * much as the parses: an open date (「以後」), an undated record and a range across two squares must
 * never become a year. Fixtures are trimmed from pages fetched 2026-11-24.
 */
import { describe, it, expect } from 'vitest';
// @ts-ignore -- plain .mjs
import { parseKoreanCatalogueDate, binOf, parseListPage, parseDetail } from '../../scripts/import/kyujanggak-enumerate.mjs';

describe('parseKoreanCatalogueDate', () => {
  it.each([
    ['明宗19年(1564)', 1564],
    ['1904', 1904],
    ['大正14(1925)', 1925],
  ])('%s → %i', (raw, year) => { expect(parseKoreanCatalogueDate(raw).year).toBe(year); });

  it('keeps a bracketed range as first year + until', () => {
    expect(parseKoreanCatalogueDate('[世宗年間(1433-1438)]')).toMatchObject({ year: 1433, until: 1438 });
  });

  it.each([
    ['刊年未詳', 'undated'],
    ['[16世紀 末 以後(宣祖18年:1585 以後)]', 'open-or-approximate'],
    ['1292(지원 29)[後刷]', 'later-impression'],
    ['', 'empty'],
  ])('refuses %s', (raw, reason) => {
    const d = parseKoreanCatalogueDate(raw);
    expect(d.year).toBeNull();
    expect(d.reason).toBe(reason);
  });
});

describe('binOf', () => {
  it('bins a year by half-century', () => { expect(binOf({ year: 1564 })).toBe(1550); });
  it('refuses a range across two squares', () => { expect(binOf({ year: 1418, until: 1450 })).toBeNull(); });
  it('merges everything before the floor into one square', () => {
    expect(binOf({ year: 1433, until: 1438 }, 50, 1450)).toBe(0);
    expect(binOf({ year: 1380 }, 50, 1450)).toBe(0);
    expect(binOf({ year: 1418, until: 1450 }, 50, 1450)).toBeNull();
  });
});

const LIST = `<ul><li>
  <dl><dt><input type="checkbox" name="selected_seq" value="GS42137_00"></dt><dd><p>
  <strong class="view-anchor" data-record_index="1" data-book_cd="GS42137_00" data-target="master" data-heje_seq="">
    1.
    誡初心學人文
  </strong></p>
  <p><span>청구기호 : 想白古貴294.34-J563
</span><span>편저자 : [釋] 知訥(高麗) 撰
     / [석] 지눌(고려) 찬
</span></p>
  <p><span>판본사항 : 木版本</span><span>발행년도 : 明宗19年(1564)</span></p></dd></dl>
  <div class="btn_img_txt"><a href="javascript:;" class="img-viewer-anchor" data-item_cd="item_cd" data-book_cd="GS42137_00"></a></div>
</li><li>
  <dl><dd><p><strong class="view-anchor" data-record_index="2" data-book_cd="GK03897_00" data-target="master">2. 歌曲源流</strong></p>
  <p><span>청구기호 : 奎3897</span></p><p><span>판본사항 : 筆寫本</span><span>발행년도 : 1876</span></p></dd></dl>
  <div class="btn_img_txt"></div>
</li></ul>`;

describe('parseListPage', () => {
  it('reads code, title, call number, form, date and the image button', () => {
    const rows = parseListPage(LIST);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ book_cd: 'GS42137_00', title: '誡初心學人文', callno: '想白古貴294.34-J563', author: '[釋] 知訥(高麗) 撰', form: '木版本', date: '明宗19年(1564)', hasImage: true });
    expect(rows[1]).toMatchObject({ book_cd: 'GK03897_00', title: '歌曲源流', hasImage: false });
  });
});

describe('parseDetail', () => {
  it('reads the 서지사항 table and the viewer item_cd', () => {
    const html = `<a href="/pf01/rendererImg.do?item_cd=GJB&amp;book_cd=GS42137_00&vol_no=">원문 이미지</a>
      <table><tr><th>원서명</th><td>誡初心學人文</td></tr>
      <tr><th>편저자(한자)</th><td>[釋] 知訥(高麗) 撰</td></tr>
      <tr><th>판본사항</th><td>木版本</td></tr>
      <tr><th>간행연도</th><td>明宗19年(1564)</td></tr>
      <tr><th>책권수</th><td>1冊(27張)</td></tr></table>`;
    expect(parseDetail(html)).toEqual({ title: '誡初心學人文', author: '[釋] 知訥(高麗) 撰', date: '明宗19年(1564)', form: '木版本', extent: '1冊(27張)', item_cd: 'GJB' });
  });
});
