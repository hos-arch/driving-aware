import test from 'node:test';
import assert from 'node:assert/strict';
import { findStopCandidates, SignDedup } from '../js/recognizers/sign-candidate-core.js';
import { cropSquare } from '../js/recognizers/sign-collect.js';

const W = 960;
const H = 432;

function canvas(bg = [120, 125, 130]) {
  const d = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) d.set([...bg, 255], i * 4);
  return d;
}
const put = (d, x, y, c) => {
  if (x >= 0 && x < W && y >= 0 && y < H) d.set([...c, 255], (y * W + x) * 4);
};
const RED = [200, 35, 45];
const WHITE = [235, 235, 235];

/** 逆三角（止まれ）: 上の辺の幅 tw、高さ th。中に白い文字の帯 */
function stopSign(d, x0, y0, tw, th, { text = true, color = RED } = {}) {
  for (let y = 0; y < th; y++) {
    const wy = Math.round(tw * (1 - y / th));
    const xs = x0 + Math.round((tw - wy) / 2);
    for (let x = xs; x < xs + wy; x++) put(d, x, y0 + y, color);
  }
  if (text) {
    for (let y = Math.round(th * 0.2); y < Math.round(th * 0.35); y++) {
      for (let x = x0 + Math.round(tw * 0.3); x < x0 + Math.round(tw * 0.7); x++) if ((x >> 1) % 2 === 0) put(d, x, y0 + y, WHITE);
    }
  }
}
/** 上向きの三角（コーンなど） */
function upTriangle(d, x0, y0, tw, th) {
  for (let y = 0; y < th; y++) {
    const wy = Math.round(tw * (y / th));
    const xs = x0 + Math.round((tw - wy) / 2);
    for (let x = xs; x < xs + wy; x++) put(d, x, y0 + y, RED);
  }
  for (let y = Math.round(th * 0.5); y < Math.round(th * 0.6); y++) for (let x = x0 + Math.round(tw * 0.35); x < x0 + Math.round(tw * 0.65); x++) put(d, x, y0 + y, WHITE);
}
function rect(d, x0, y0, w, h, c) {
  for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) put(d, x, y, c);
}

test('止まれの候補: 赤い逆三角（白い文字あり）を見つける。遠い小さいものも', () => {
  const d = canvas();
  stopSign(d, 600, 100, 60, 52);
  stopSign(d, 200, 150, 18, 16);
  const r = findStopCandidates(d, W, H);
  assert.equal(r.cands.length, 2);
  assert.ok(Math.abs(r.cands[0].x - 600) <= 2 && Math.abs(r.cands[0].w - 60) <= 3);
  assert.ok(r.cands[0].taper > 2.5);
});

test('止まれの候補: 上向きの三角（コーン）、赤い四角（看板）、白のない赤い逆三角は候補にしない', () => {
  const d = canvas();
  upTriangle(d, 100, 100, 50, 50);
  rect(d, 300, 100, 80, 50, RED);
  rect(d, 310, 115, 40, 10, WHITE);
  stopSign(d, 600, 100, 50, 44, { text: false });
  assert.equal(findStopCandidates(d, W, H).cands.length, 0);
});

test('止まれの候補: 青や緑の逆三角は候補にしない。暗いときは探さない', () => {
  const d = canvas();
  stopSign(d, 600, 100, 60, 52, { color: [40, 60, 200] });
  assert.equal(findStopCandidates(d, W, H).cands.length, 0);
  const dark = canvas([20, 20, 25]);
  stopSign(dark, 600, 100, 60, 52);
  const r = findStopCandidates(dark, W, H);
  assert.ok(r.meanLuma < 60);
  assert.equal(r.cands.length, 0);
});

test('止まれの候補: 範囲の左右・下の端で切れている塊は候補にしない', () => {
  const d = canvas();
  stopSign(d, W - 30, 100, 60, 52);
  assert.equal(findStopCandidates(d, W, H).cands.length, 0);
});

test('SignDedup: 同じ場所の同じ大きさは保存しない。近づいて大きくなれば保存する。時間がたてばまた保存する', () => {
  const dd = new SignDedup({ keepMs: 20000, minGapMs: 1500 });
  const a = { x: 0.6, y: 0.2, w: 0.03, h: 0.03 };
  assert.equal(dd.isNew(a, 0), true);
  dd.remember(a, 0);
  assert.equal(dd.isNew(a, 1000), false); // 間隔が短い
  assert.equal(dd.isNew({ ...a, x: 0.601 }, 3000), false); // ほぼ同じ（信号待ちなど）
  assert.equal(dd.isNew({ x: 0.65, y: 0.18, w: 0.06, h: 0.06 }, 3000), true); // 近づいた
  assert.equal(dd.isNew(a, 25000), true); // 時間がたった
});

test('cropSquare: 候補の 4 倍の正方形。映像の端では内側へずらす。小さい候補でも最小の大きさを保つ', () => {
  const s = cropSquare({ x: 0.5, y: 0.3, w: 0.05, h: 0.05 * (16 / 9) }, 1920, 1080);
  assert.ok(Math.abs(s.w * 1920 - 384) < 1 && Math.abs(s.h * 1080 - 384) < 1);
  const e = cropSquare({ x: 0.98, y: 0.0, w: 0.02, h: 0.03 }, 1920, 1080);
  assert.ok(e.x + e.w <= 1 + 1e-9 && e.y >= 0);
  assert.ok(Math.abs(e.w * 1920 - 0.12 * 1920) < 1);
});
