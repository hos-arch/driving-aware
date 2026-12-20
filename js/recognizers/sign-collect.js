// 学習用に「止まれ」の標識かもしれない場面を集めるモジュール。
//
// 標識を認識するものではない。画面の一覧にも出さず、警告にも使わない（結果は常に「未確認」）。
// 候補を見つけたら、その周りを映像の元の解像度で正方形に切り出し、onCandidate に渡す（保存は capture.js）。
// 人が後で画像を見て、本当に止まれの標識かを確かめ、枠を付ける。

import { STATES } from './states.js';
import { STOP_CAND_DEFAULTS, SignDedup, findStopCandidates } from './sign-candidate-core.js';

const REGION_WIDTH = 960; // 探すときの幅。標識は小さく写るので、車線（640）より細かく見る
const INTERVAL_MS = 500; // 約 2 回/秒。電池への負担を抑える
export const CROP_OUT = 320; // 保存する画像の一辺（px）
const CROP_FACTOR = 4; // 候補の大きさの何倍を切り出すか（周りの様子も残す）
const CROP_MIN_FRAC = 0.12; // 切り出す一辺の最小（映像の幅に対する比）。遠い小さな標識でも周りが分かるように

/**
 * 候補の外枠（映像全体に対する比）から、切り出す正方形（映像全体に対する比）を決める。
 * 映像の外にはみ出すときは、内側へずらす。
 */
export function cropSquare(box, videoW, videoH) {
  const sidePx = Math.min(videoW, videoH, Math.max(Math.max(box.w * videoW, box.h * videoH) * CROP_FACTOR, CROP_MIN_FRAC * videoW));
  const cx = (box.x + box.w / 2) * videoW;
  const cy = (box.y + box.h / 2) * videoH;
  const x0 = Math.min(Math.max(0, cx - sidePx / 2), videoW - sidePx);
  const y0 = Math.min(Math.max(0, cy - sidePx / 2), videoH - sidePx);
  return { x: x0 / videoW, y: y0 / videoH, w: sidePx / videoW, h: sidePx / videoH };
}

export function createSignCollector({ onCandidate, ...options } = {}) {
  const o = { ...STOP_CAND_DEFAULTS, ...options };
  const band = o.band;
  const dedup = new SignDedup(options.dedup);
  let lastAt = -Infinity;
  const result = { state: STATES.UNCHECKED, detail: '学習用の収集のみ' };

  return {
    id: 'signcollect',
    label: '標識の候補（学習用）',
    process(frame) {
      if (!onCandidate) return result;
      if (frame.timestamp - lastAt < INTERVAL_MS) return result;
      lastAt = frame.timestamp;
      if (typeof frame.getRegion !== 'function' || typeof frame.getCrop !== 'function' || !frame.videoWidth) return result;
      const reg = frame.getRegion(band[0], band[1], REGION_WIDTH);
      const res = findStopCandidates(reg.data, reg.width, reg.height, o);
      if (!res.cands.length) return result;
      const span = band[1] - band[0];
      const now = Date.now();
      // 1 回に保存するのは 1 枚だけ（いちばん大きい、まだ保存していない候補）
      for (const c of res.cands) {
        const box = { x: c.x / reg.width, y: band[0] + (c.y / reg.height) * span, w: c.w / reg.width, h: (c.h / reg.height) * span };
        if (!dedup.isNew(box, now)) continue;
        const sq = cropSquare(box, frame.videoWidth, frame.videoHeight);
        const crop = frame.getCrop(sq.x, sq.y, sq.w, sq.h, CROP_OUT);
        // 切り出し画像の中の候補の枠（px）。正解ではない下書き
        const kx = crop.width / crop.w;
        const ky = crop.height / crop.h;
        const draft = { x: (box.x - crop.x) * kx, y: (box.y - crop.y) * ky, w: box.w * kx, h: box.h * ky };
        dedup.remember(box, now);
        onCandidate({
          crop,
          box: draft,
          frameBox: box,
          taper: c.taper,
          white: c.white,
          video: [frame.videoWidth, frame.videoHeight],
        });
        break;
      }
      return result;
    },
  };
}
