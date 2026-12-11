# DaruDrop

ローカル音源のMIX再生とオートVJを1つにした、自分用のWindowsデスクトップアプリ。
仕様は [docs/DaruDrop_要件定義.md](docs/DaruDrop_要件定義.md) と [docs/DaruDrop_画面仕様.md](docs/DaruDrop_画面仕様.md)。

## 動かし方

Node.js 20以上が必要。

```powershell
npm install
npm run dev        # 開発モード（保存すると画面が即更新される）
```

| コマンド | 内容 |
| --- | --- |
| `npm run dev` | 開発モードで起動 |
| `npm run build` | `out/` にビルド |
| `npm start` | ビルド結果で起動 |
| `npm test` | 単体テスト（vitest） |
| `npm run typecheck` | 型チェック |

## 進み具合

- [x] ステップ1：ローカル再生＋プレイリスト（F-01, F-02, F-03）
- [x] ステップ2：解析＋シェーダー1枚（F-04, F-16, F-17, F-21）
- [x] ステップ3：トランジションの仕組み＋プリセット3種（F-09, F-10）
- [x] ステップ4：拍の自動検出＋手入力＋ビートロック（F-05〜F-08, F-23）
- [ ] ステップ5：ビートマッチング＋トランジション編集
- [ ] ステップ6：オートVJ

## フォルダ構成

```
src/
├─ main/        Electronのメインプロセス（取り込み・保存・音源配信 daru-media://）
├─ preload/     window.daru として公開するAPI
├─ shared/      両プロセス共通の型（Track / Playlist / Settings）とIPCの定義
└─ renderer/
   ├─ audio/    再生エンジン（Player・Deck A/B・再生順・波形）
   ├─ gfx/      シェーダー描画（WebGL2）
   ├─ control/  操作ウィンドウ（React＋zustand）
   └─ output/   出力ウィンドウ（映像だけ）
resources/shaders/  同梱のサンプルシェーダー（初回起動時にシェーダーフォルダへコピー）
tests/          単体テスト
```

## データの保存先

`%APPDATA%\darudrop\` に `tracks.json` / `playlists.json` / `settings.json` / `transitions.json`。
音源ファイルはコピーせず、元の場所を参照する。
環境変数 `DARUDROP_USER_DATA` を指定すると、保存先を差し替えられる（動作確認用）。

## シェーダーの書き方

シェーダーフォルダ（既定は `%APPDATA%\darudrop\shaders`、SETTINGS で変更可）に `.frag` / `.glsl` を置くと一覧に出る。
保存するとすぐ映像に反映される（ホットリロード）。コンパイルエラーのときは直前のシェーダーを出し続け、SHADERS にエラーの行を表示する。

使える値（宣言は自動で付く。行番号はファイルの行のまま）：

| uniform | 内容 |
| --- | --- |
| `u_time` | 経過時間（秒） |
| `u_resolution` | 出力の解像度（px） |
| `u_bass` / `u_mid` / `u_high` | 低音・中音・高音の強さ（0〜1） |
| `u_level` | 全体音量（0〜1） |
| `u_beat` | 拍の頭で1になり、すぐ減っていく値 |
| `u_beatPhase` | 拍の中の位置（0〜1） |
| `u_bpm` | 今聞こえている曲の BPM（拍が分からなければ 0） |
| `u_energy` | ステップ6で値が入る（今は `u_level` と同じ） |

拍の値は出力デバイスの遅延を差し引いた「耳に届いている拍」に合わせてある。ずれて見えるときは SETTINGS › AUDIO の A/V OFFSET で合わせる。

書き方は2通り。

```glsl
// 1) main 形式：fragColor に書く
void main() {
  vec2 uv = gl_FragCoord.xy / u_resolution;
  fragColor = vec4(uv, u_bass, 1.0);
}
```

```glsl
// 2) Shadertoy 形式：mainImage と iTime / iResolution が使える
void mainImage(out vec4 c, in vec2 p) {
  c = vec4(p / iResolution.xy, 0.5 + 0.5 * sin(iTime), 1.0);
}
```

同名の `.json` で名前・タグ・盛り上がりの範囲を付けられる（無くてもよい）。お気に入り・除外は画面から押すとこの JSON に書き込まれる。

```json
{ "name": "Pulse Rings", "tags": ["intense"], "energyRange": [0.4, 1.0] }
```

## 拍（BPM・1拍目・キー）

- 曲を取り込むと、裏で1曲ずつ解析して BPM・1拍目・キーの候補を入れる（essentia.js）。結果は tracks.json に保存し、解析し直さない
- 曲の途中でテンポが変わる曲は、区間に分けて持つ。拍子の切り替わり（「ここから3拍子」）は TRACKS で印を付ける
- TRACKS で直せるもの：1拍目（目盛りの帯をドラッグ・±10ms・±1ms）、BPM（入力・TAP・×2・÷2）、基本の拍子と拍子の印、キー（Am・F#・8A などで入力。空にすると自動判定に戻る）
- CLICK を押すと、拍ごとにクリックが鳴る（小節の頭は高い音）。耳で拍のずれを確かめる用で、映像の解析には入らない
- 「自動検出のやり直し」は、手で直した値も検出値に戻す
- ビートロック（L）中は、鳴っている曲の拍をタップと ×2・÷2 以外で変えられず、シェーダーの切り替えは次の小節の頭まで待つ

## つなぎ（トランジション）

曲の終わりが近づくと、次の曲をもう片方のデッキで鳴らし始め、2曲の音量・EQ（低・中・高）・フィルターを線に沿って動かしてつなぐ。

| 種類 | 動き |
| --- | --- |
| FADE | 2曲の音量を曲線で入れ替える（足した大きさがほぼ一定） |
| BASS SWAP | 入る曲は低音を消して上げていき、つなぎの真ん中の小節頭で低音だけ入れ替える |
| CUT | 曲の終わりの「長さ」小節前で一瞬で切り替える（重ねない） |
| NONE | 曲の終わりで次の曲を始める（重ねない） |

- 長さは 4 / 8 / 16 / 32 小節。曲の拍グリッドで数え、つなぎは小節の頭から始める（BPM が分からない曲は 120 として数える）
- 入る曲は最初の1拍目から鳴らす
- つなぎ方は曲の組（前の曲→次の曲）ごとに選べる：LIBRARY の NEXT MIX 列、LIVE の NEXT MIX。保存先は transitions.json
- 選んでいない組は SETTINGS › MIX の既定（初期値は FADE 8）を使う
- 曲が短いときは小節数を半分ずつ縮める。MIX NOW（Enter）は今すぐつなぎ始める
- つなぎの途中で NEXT を押すと、入ってくる曲だけを残してつなぎを終える

## ショートカット

| キー | 動作 |
| --- | --- |
| F | 出力画面の全画面切り替え（出力画面の上でも効く。Esc で解除） |
| → / ← | 次 / 前のシェーダー |
| Enter | 次の曲へ今すぐつなぎ始める（MIX NOW。次の拍の頭から） |
| スペース | タップ：聞こえている拍に合わせてたたくと、拍の位置を合わせる（4回以上で BPM も直す） |
| ] / [ | 鳴っている曲の BPM を ×2 / ÷2 |
| L | ビートロックの ON/OFF |
