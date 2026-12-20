// 認識モジュールの共通インターフェースと、ステップ1用のスタブ。
//
// recognizer = { id, label, process(frame) -> Result }
// Result.state は states.js の 3 つのどれか（混同しないこと）。
//
// frame = { video, width, height, timestamp, getImageData(), getRegion(), getCrop(), videoWidth, videoHeight }
//   getImageData() は必要な認識モジュールだけが呼ぶ（毎フレーム取り出さない）。
//
// 車線は実装済み。標識の認識は外した（色と形だけでは看板と区別できなかったため。コードは git の履歴に残る）。
// 歩行者（人の検出）は person.js。横断歩道（路面の白いしま模様）は crosswalk.js。
// sign-collect.js は、標識の学習用の画像を集めるだけ（認識はしない。結果は常に「未確認」）。
// 重い処理は Web Worker へ移せるよう、process は frame だけを入力に取る。

import { STATES } from './states.js';
import { createLaneRecognizer } from './lane.js';
import { createPersonRecognizer } from './person.js';
import { createCrosswalkRecognizer } from './crosswalk.js';
import { createSignCollector } from './sign-collect.js';

export { STATES };

export function createRecognizers(config = {}) {
  return [
    createLaneRecognizer(config.lane),
    createCrosswalkRecognizer(config.crosswalk),
    createPersonRecognizer(config.person),
    // 学習用に「止まれ」の候補の画像を集めるだけ。画面の一覧にも警告にも出さない
    createSignCollector(config.signCollect),
  ];
}
