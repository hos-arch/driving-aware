// 学習用の画像の保存。モデルが「人かもしれない」と迷った場面（確からしさが中くらい）のタイルを、端末の中にためる。
// あわせて、「止まれ」の標識かもしれない場面（赤い逆三角の候補）の周りを切り出してためる（別の入れ物・別の上限）。
// ためた画像は、停車中に ZIP にまとめて取り出す。端末の外へは自動で送らない。位置情報は記録しない。

import { zipParts } from './zip.js';

const DB_NAME = 'drivingAwareCapture';
const STORE = 'items';
const SIGN_STORE = 'signs';

function req(r) {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

function fmt(d) {
  return { x: +d.x.toFixed(1), y: +d.y.toFixed(1), w: +d.w.toFixed(1), h: +d.h.toFixed(1), score: +d.s.toFixed(3) };
}

function pad(n, w = 2) {
  return String(n).padStart(w, '0');
}

export function stamp(d) {
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

/** この結果を保存するか。確からしさが low 以上 high 未満の枠が 1 つでもあれば保存する。 */
export function isUncertain(dets, low, high) {
  return dets.some((d) => d.s >= low && d.s < high);
}

function overlap(a, b) {
  const ix = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const iy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  if (ix <= 0 || iy <= 0) return 0;
  return (ix * iy) / (a.w * a.h + b.w * b.h - ix * iy);
}

/**
 * 前に保存した枠（prev）と比べて、新しい「迷った枠」があるか。
 * 信号待ちなどで、同じ場所の同じ物（床屋のサインポールなど）を何十枚も保存しないため。
 */
export function hasNewUncertain(dets, prev, low, high, sameIou = 0.5) {
  return dets.some((d) => d.s >= low && d.s < high && !(prev ?? []).some((p) => overlap(p, d) > sameIou));
}

export class Capture {
  constructor({ limit = 1000, signLimit = 300, minGapMs = 1000, low = 0.3, high = 0.5, onChange } = {}) {
    this.limit = limit;
    this.signLimit = signLimit;
    this.signCount = 0;
    this.signSaving = false;
    this.minGapMs = minGapMs;
    this.low = low;
    this.high = high;
    this.onChange = onChange ?? (() => {});
    this.count = 0;
    this.status = 'starting'; // starting | ready | unavailable
    this.db = null;
    this.lastAt = [];
    this.lastBoxes = []; // タイルごとの、前に保存した画像の枠
    this.saving = false;
    this.canvas = null;
  }

  async init() {
    try {
      const open = indexedDB.open(DB_NAME, 2);
      open.onupgradeneeded = () => {
        const db = open.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { autoIncrement: true });
        if (!db.objectStoreNames.contains(SIGN_STORE)) db.createObjectStore(SIGN_STORE, { autoIncrement: true });
      };
      this.db = await req(open);
      this.count = await req(this.db.transaction(STORE).objectStore(STORE).count());
      this.signCount = await req(this.db.transaction(SIGN_STORE).objectStore(SIGN_STORE).count());
      this.status = 'ready';
    } catch (err) {
      this.status = 'unavailable';
      console.error('[capture]', err);
    }
    this.onChange();
  }

  get full() {
    return this.count >= this.limit;
  }

  get signFull() {
    return this.signCount >= this.signLimit;
  }

  get total() {
    return this.count + this.signCount;
  }

  /** item: sign-collect.js の onCandidate から（crop, box, frameBox, taper, white, video） */
  offerSign(item) {
    if (this.status !== 'ready' || this.signSaving || this.signFull) return;
    this.signSaving = true;
    this.saveSign(item)
      .catch((err) => console.error('[capture]', err))
      .finally(() => {
        this.signSaving = false;
        this.onChange();
      });
  }

  async toJpeg(crop) {
    if (!this.canvas) this.canvas = document.createElement('canvas');
    this.canvas.width = crop.width;
    this.canvas.height = crop.height;
    this.canvas.getContext('2d').putImageData(new ImageData(crop.data, crop.width, crop.height), 0, 0);
    const blob = await new Promise((resolve) => this.canvas.toBlob(resolve, 'image/jpeg', 0.92));
    if (!blob) throw new Error('JPEG にできません');
    return blob.arrayBuffer();
  }

  async saveSign(item) {
    const { crop } = item;
    const jpg = await this.toJpeg(crop);
    const now = new Date();
    const file = `s_${stamp(now)}_${pad(now.getMilliseconds(), 3)}.jpg`;
    const r1 = (v) => +v.toFixed(1);
    const meta = {
      file,
      type: 'sign-candidate',
      time: now.toISOString(),
      video: item.video ?? null,
      crop: { x: +crop.x.toFixed(4), y: +crop.y.toFixed(4), w: +crop.w.toFixed(4), h: +crop.h.toFixed(4) }, // 映像全体に対する比
      size: [crop.width, crop.height],
      // 赤い逆三角の塊の外枠（画像の中の画素、左上が x, y）。正解ではない下書き。標識でないものも多い
      boxes: [{ x: r1(item.box.x), y: r1(item.box.y), w: r1(item.box.w), h: r1(item.box.h), taper: item.taper, white: item.white }],
    };
    await req(this.db.transaction(SIGN_STORE, 'readwrite').objectStore(SIGN_STORE).add({ meta, jpg }));
    this.signCount++;
  }

  /** scan: { index, crop, dets, time }（人の検出モジュールから）。info: { model, video } */
  offer(scan, info = {}) {
    if (this.status !== 'ready' || this.saving || this.full) return;
    if (!isUncertain(scan.dets, this.low, this.high)) return;
    if (scan.time - (this.lastAt[scan.index] ?? -Infinity) < this.minGapMs) return;
    if (!hasNewUncertain(scan.dets, this.lastBoxes[scan.index], this.low, this.high)) return; // 前と同じ物だけなら保存しない
    this.lastAt[scan.index] = scan.time;
    this.lastBoxes[scan.index] = scan.dets.map((d) => ({ x: d.x, y: d.y, w: d.w, h: d.h }));
    this.saving = true;
    this.save(scan, info)
      .catch((err) => console.error('[capture]', err))
      .finally(() => {
        this.saving = false;
        this.onChange();
      });
  }

  async save(scan, info) {
    const { crop } = scan;
    const jpg = await this.toJpeg(crop); // 先に読む（保存の手続きを開いたまま待つと、手続きが閉じてしまう）
    const now = new Date();
    const file = `p_${stamp(now)}_${pad(now.getMilliseconds(), 3)}_t${scan.index}.jpg`;
    const meta = {
      file,
      time: now.toISOString(),
      model: info.model ?? null,
      video: info.video ?? null,
      tile: { x: crop.x, y: crop.y, w: crop.w, h: crop.h }, // 映像全体に対する比
      size: [crop.width, crop.height],
      // 枠は画像の中の画素（x, y は左上）。score はモデルの確からしさ。正解ではない。
      boxes: scan.dets.map(fmt),
      vehicles: (scan.vehicles ?? []).map(fmt), // 車の枠
      dropped: (scan.dropped ?? []).map(fmt), // 車の中に出たので外した「人」の枠
    };
    await req(this.db.transaction(STORE, 'readwrite').objectStore(STORE).add({ meta, jpg }));
    this.count++;
  }

  async exportZip() {
    const items = await req(this.db.transaction(STORE).objectStore(STORE).getAll());
    const signs = await req(this.db.transaction(SIGN_STORE).objectStore(SIGN_STORE).getAll());
    const enc = new TextEncoder();
    const files = items.map((it) => ({ name: `images/${it.meta.file}`, data: new Uint8Array(it.jpg) }));
    files.push({ name: 'labels.json', data: enc.encode(JSON.stringify(items.map((it) => it.meta), null, 1)) });
    for (const it of signs) files.push({ name: `signs/${it.meta.file}`, data: new Uint8Array(it.jpg) });
    if (signs.length) files.push({ name: 'signs.json', data: enc.encode(JSON.stringify(signs.map((it) => it.meta), null, 1)) });
    files.push({
      name: 'README.txt',
      data: enc.encode(
        '運転環境認識（試作）の学習用データ\n' +
          'images/     モデルが「人かもしれない」と迷った場面の画像（416×416）\n' +
          'labels.json 画像ごとの枠とモデルの確からしさ。正解ではありません（人が確認して直すための下書き）\n' +
          'signs/      「止まれ」の標識かもしれない場面（赤い逆三角の塊）の周りを切り出した正方形の画像（一辺は最大 320）\n' +
          'signs.json  その赤い塊の外枠。正解ではありません。標識でないもの（赤い看板など）も多く入ります\n' +
          '通行人の顔や車のナンバーが写っていることがあります。取り扱いに注意してください。\n',
      ),
    });
    return {
      name: `driving-aware-${stamp(new Date())}.zip`,
      blob: new Blob(zipParts(files), { type: 'application/zip' }),
      count: items.length + signs.length,
    };
  }

  async clear() {
    await req(this.db.transaction(STORE, 'readwrite').objectStore(STORE).clear());
    await req(this.db.transaction(SIGN_STORE, 'readwrite').objectStore(SIGN_STORE).clear());
    this.count = 0;
    this.signCount = 0;
    this.onChange();
  }
}
