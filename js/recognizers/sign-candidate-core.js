// 「止まれ」の標識かもしれない場面を見つける、計算だけの部分（学習用の画像を集めるため）。
//
// ここでは標識を「認識」しない。画面にも警告にも使わない。
// 見つけるのは「赤くて、上が広く下がすぼまった形（逆三角）で、中に白い部分がある塊」だけ。
// 人があとで画像を見て、本当に止まれの標識かを確かめ、枠を付け直すための候補を集める。
// そのため、見落としを減らすことを優先して、条件はゆるくしている（赤い看板なども入る）。
//
// 色の基準は、以前の「色と形」の標識認識（git の履歴）で、雨と明るい曇りの映像から決めたものを使う。

export const STOP_CAND_DEFAULTS = {
  band: [0, 0.6], // 見る範囲（画像の高さに対する比）。標識がある高さを想定
  baseW: 1280, // 以下の長さの基準にする画像の幅
  minSide: 12, // 候補の最小の辺（基準幅での px）。これより遠い標識は、近づいてから拾う
  maxFrac: 0.25, // 候補の最大の辺（画像の幅に対する比）
  vMin: 0.28, // これより暗い画素は色を見ない
  redHue: [8, 325], // 赤は、この角度以下か以上（薄く写ると紫寄りになる）
  redSat: 0.28,
  gap: 4, // 赤の間のこの幅（基準幅での px）までの隙間は埋める（白い文字、雨粒）
  minAspect: 0.75, // 幅 / 高さ。逆三角は横に少し広い（正三角形で約 1.15）
  maxAspect: 1.9,
  minFill: 0.12, // 塊の画素 / 外枠の面積
  maxFill: 0.8,
  minTaper: 2.5, // 上 3 割の行の幅の平均 / 下 3 割の行の幅の平均。逆三角は上が広い（コーンは逆）。実際の止まれは 3.3〜5.5 だった
  minWhite: 0.03, // 外枠の中の白っぽい画素の割合（「止まれ」の白い文字）。尾灯やコーンの赤い塊を除く
  minLuma: 60, // 範囲の平均輝度がこれ未満なら、暗いので探さない（夜は灯りや反射を拾いやすい）
};

function isWhite(r, g, b) {
  const mx = Math.max(r, g, b);
  const mn = Math.min(r, g, b);
  return mx >= 140 && mx - mn < 0.4 * mx;
}

/** 同じ色の画素の間にある小さな隙間を、行方向と列方向に埋める */
function fillGaps(m, w, h, g) {
  for (let y = 0; y < h; y++) {
    let last = -1;
    for (let x = 0; x < w; x++) {
      if (!m[y * w + x]) continue;
      if (last >= 0 && x - last > 1 && x - last - 1 <= g) for (let k = last + 1; k < x; k++) m[y * w + k] = 1;
      last = x;
    }
  }
  for (let x = 0; x < w; x++) {
    let last = -1;
    for (let y = 0; y < h; y++) {
      if (!m[y * w + x]) continue;
      if (last >= 0 && y - last > 1 && y - last - 1 <= g) for (let k = last + 1; k < y; k++) m[k * w + x] = 1;
      last = y;
    }
  }
}

/**
 * @param rgba 画像の RGBA（範囲 band を切り出したもの）
 * @param w,h  その幅と高さ
 * @returns {{meanLuma:number, cands:Array<{x,y,w,h,taper,white}>}} x,y,w,h は rgba 内の px。大きい順
 */
export function findStopCandidates(rgba, w, h, opts = {}) {
  const o = { ...STOP_CAND_DEFAULTS, ...opts };
  const s = w / o.baseW;
  const n = w * h;
  const red = new Uint8Array(n);
  let lumaSum = 0;
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const r = rgba[p];
    const g = rgba[p + 1];
    const b = rgba[p + 2];
    lumaSum += (r * 77 + g * 150 + b * 29) >> 8;
    const mx = r > g ? (r > b ? r : b) : g > b ? g : b;
    if (mx !== r) continue; // 赤（色相 300〜360°、0〜60°）は、赤が最も強い
    if (mx < o.vMin * 255) continue;
    const mn = r < g ? (r < b ? r : b) : g < b ? g : b;
    const d = mx - mn;
    if (!d || d / mx < o.redSat) continue;
    let hue = (((g - b) / d) % 6) * 60;
    if (hue < 0) hue += 360;
    if (hue <= o.redHue[0] || hue >= o.redHue[1]) red[i] = 1;
  }
  const meanLuma = n ? lumaSum / n : 0;
  if (meanLuma < o.minLuma) return { meanLuma, cands: [] };

  fillGaps(red, w, h, Math.max(1, Math.round(o.gap * s)));

  const minSide = Math.max(4, Math.round(o.minSide * s));
  const maxSide = Math.round(o.maxFrac * w);
  const seen = new Uint8Array(n);
  const stack = new Int32Array(n);
  const cands = [];
  for (let start = 0; start < n; start++) {
    if (!red[start] || seen[start]) continue;
    let sp = 0;
    let count = 0;
    stack[sp++] = start;
    seen[start] = 1;
    let minx = w;
    let maxx = 0;
    let miny = h;
    let maxy = 0;
    const pts = [];
    while (sp) {
      const i = stack[--sp];
      count++;
      pts.push(i);
      const x = i % w;
      const y = (i - x) / w;
      if (x < minx) minx = x;
      if (x > maxx) maxx = x;
      if (y < miny) miny = y;
      if (y > maxy) maxy = y;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          const j = yy * w + xx;
          if (red[j] && !seen[j]) {
            seen[j] = 1;
            stack[sp++] = j;
          }
        }
      }
    }
    const bw = maxx - minx + 1;
    const bh = maxy - miny + 1;
    if (bw < minSide || bh < minSide || bw > maxSide || bh > maxSide) continue;
    // 左右・下の端で切れている塊は、形を判断できない（上端は画像の上端なので許す）
    if (minx === 0 || maxx === w - 1 || maxy === h - 1) continue;
    const aspect = bw / bh;
    if (aspect < o.minAspect || aspect > o.maxAspect) continue;
    const fill = count / (bw * bh);
    if (fill < o.minFill || fill > o.maxFill) continue;
    // 行ごとの幅（赤の左端〜右端）
    const rowMin = new Int32Array(bh).fill(1 << 30);
    const rowMax = new Int32Array(bh).fill(-1);
    for (const i of pts) {
      const x = (i % w) - minx;
      const y = Math.floor(i / w) - miny;
      if (x < rowMin[y]) rowMin[y] = x;
      if (x > rowMax[y]) rowMax[y] = x;
    }
    const band3 = Math.max(1, Math.round(bh * 0.3));
    const avgW = (y0, y1) => {
      let sum = 0;
      for (let y = y0; y < y1; y++) sum += rowMax[y] >= 0 ? rowMax[y] - rowMin[y] + 1 : 0;
      return sum / (y1 - y0);
    };
    const top = avgW(0, band3);
    const bottom = avgW(bh - band3, bh);
    const taper = top / Math.max(1, bottom);
    if (taper < o.minTaper) continue;
    let white = 0;
    for (let y = miny; y <= maxy; y++) {
      for (let x = minx; x <= maxx; x++) {
        const p = (y * w + x) * 4;
        if (isWhite(rgba[p], rgba[p + 1], rgba[p + 2])) white++;
      }
    }
    const wf = white / (bw * bh);
    if (wf < o.minWhite) continue;
    cands.push({ x: minx, y: miny, w: bw, h: bh, taper: +taper.toFixed(2), white: +wf.toFixed(2) });
  }
  cands.sort((a, b) => b.w * b.h - a.w * a.h);
  return { meanLuma, cands };
}

function iou(a, b) {
  const ix = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const iy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  if (ix <= 0 || iy <= 0) return 0;
  return (ix * iy) / (a.w * a.h + b.w * b.h - ix * iy);
}

/**
 * 同じ標識を何枚も保存しないための判定。
 * 前に保存した候補（映像全体に対する比）と、ほぼ同じ場所・同じ大きさなら、keepMs の間は保存しない。
 * 走っていれば標識は近づいて大きくなり、場所も変わるので、近づく途中の数枚は保存される。
 */
export class SignDedup {
  constructor({ keepMs = 20000, sameIou = 0.3, minGapMs = 1500 } = {}) {
    this.keepMs = keepMs;
    this.sameIou = sameIou;
    this.minGapMs = minGapMs;
    this.saved = [];
    this.lastAt = -Infinity;
  }

  isNew(box, now) {
    if (now - this.lastAt < this.minGapMs) return false;
    this.saved = this.saved.filter((e) => now - e.t <= this.keepMs);
    return !this.saved.some((e) => iou(e.box, box) > this.sameIou);
  }

  remember(box, now) {
    this.saved.push({ box, t: now });
    this.lastAt = now;
  }
}
