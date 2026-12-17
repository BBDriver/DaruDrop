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

### 確認用スクリプト（tools/check）

単体テストでは分からないこと（音が止まらないか、動画が途切れないか、画面が揺れないか）を、開発中のアプリを起動して確かめる。`run.ps1` がアプリを起動し、スクリプトを流して、終わったら閉じる。

```powershell
powershell -ExecutionPolicy Bypass -File tools\check\run.ps1 <スクリプト名> [-Data 名前] [-Real] [引数…]
```

- `-Data`：アプリのデータフォルダ（`fixtures\.tmp\<名前>`。既定は `check`）。実データのフォルダには書かない
- `-Real`：実データ（`%APPDATA%\darudrop` の settings・tracks・playlists の JSON）を `-Data` のフォルダに写してから起動する。音源・素材は元の場所から読むだけ。写した先は Git に入らない（著作権のある素材を push しない）
- 記録や画像は `fixtures\.tmp` に書く

| スクリプト | 確かめること | 引数 | 合格の目安 |
| --- | --- | --- | --- |
| `play-stress` | 再生の連打：つなぎの少し前から・頭から・シークを繰り返す | 回数（12） | 毎回「鳴り始め」「進む ○」。メモリが増え続けない |
| `preview-stress` | 試聴の連打：TRANSITION の PREVIEW / STOP を本物のボタンで押す。途中で長さも変える | 回数（25） | 毎回「進む ○」。最後に普通に鳴らせる |
| `nan-scan` | 伸縮した音（両エンジン・曲全体）に NaN・Infinity が無いか | 組の数（3、all） | `bad` がすべて 0 |
| `nan-heal` | 鳴らしている途中で NaN をわざと流し込み、音が戻るか | — | `heals` が増え、`master` が数秒で戻る |
| `video-sync` | 動画の途切れ・ずれ：動画のレイヤーを持つシーンで MV の曲を鳴らし続け、毎フレーム記録する | 画面（LIVE）・`video` か `novideo`・分（3）・何秒ごとに飛ぶか（0） | 出力の `misses` 0・`>=2fr` 0、`LIVE vs OUT` の p99 が 1 コマ以下 |
| `video-analyze` | `video-sync` の記録を集計し直す（`node tools\check\video-analyze.mjs [記録]` でアプリなしに動く） | 記録のファイル | 同上 |
| `wheel-jitter` | 画面の揺れ：一番下までスクロールして、本物のホイール入力を送りながら画面を撮る | セレクタ（`.app-main`）・秒（1） | `patterns=1`（線の位置が動かない） |
| `screens` | 各画面を 1440×900 で撮る（見た目の確認用） | 書き先のフォルダ | — |
| `isf-render` | シェーダーを、アプリと同じ部品で組み立てて描く | ファイル…（`fixtures/isf/*.fs`） | 「すべて組み立てられました」 |

- `video-sync` の環境変数：`SCENE`（シーン名）、`SWITCH`（何秒ごとにシーンを切り替えるか）、`TRANS`（前の曲の終わりからつなぐ）、`MEM`（1分ごとにメモリ）、`CLEAR`（何秒後に動画のキャッシュを消すか）、`NOPLAY`、`FPS`
- `wheel-jitter` は実際にマウスを動かすので、終わるまで触らない。画面の拡大率は 100% を想定
- 新しいスクリプトは `lib.mjs` の `connectControl(port)` でつなぎ、`ev(式)` で画面の中の値を読む（`window.__daruDebug` に player・useLibrary などがある）

## 進み具合

- [x] ステップ1：ローカル再生＋プレイリスト（F-01, F-02, F-03）
- [x] ステップ2：解析＋シェーダー1枚（F-04, F-16, F-17, F-21）
- [x] ステップ3：トランジションの仕組み＋プリセット3種（F-09, F-10）
- [x] ステップ4：拍の自動検出＋手入力＋ビートロック（F-05〜F-08, F-23）
- [x] ステップ5：ビートマッチング＋トランジション編集（F-11〜F-14）
- [x] ステップ6：オートVJ（F-18, F-19, F-20）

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
tools/check/    アプリを実際に動かして確かめるスクリプト（下の「確認用スクリプト」）
fixtures/       テスト用の音源・シェーダー（fixtures/.tmp は作業用で Git に入らない）
```

## データの保存先

`%APPDATA%\darudrop\` に `tracks.json` / `playlists.json` / `settings.json` / `transitions.json`。
音源ファイルはコピーせず、元の場所を参照する。
環境変数 `DARUDROP_USER_DATA` を指定すると、保存先を差し替えられる（動作確認用）。

## シェーダーの書き方

シェーダーフォルダ（既定は `%APPDATA%\darudrop\shaders`、SETTINGS で変更可）に `.frag` / `.glsl` を置くと一覧に出る。
保存するとすぐ映像に反映される（ホットリロード）。
アプリの中で書くこともできる：SHADERS の詳細の EDIT（今のシェーダーを直す）か、上の ＋ NEW（新しく書く）で GLSL エディタが開く。今の音で動く映像の上にコードを重ねて書け、打つのを止めると 0.3 秒で反映される。保存（Ctrl+S）の前の版は `%APPDATA%\darudrop\shader-history\` に残る（右の VERSIONS から読み込める）。コンパイルエラーのときは直前のシェーダーを出し続け、SHADERS にエラーの行を表示する。

使える値（宣言は自動で付く。行番号はファイルの行のまま）：

| uniform | 内容 |
| --- | --- |
| `u_time` | 経過時間（秒） |
| `u_resolution` | 出力の解像度（px） |
| `u_bass` / `u_mid` / `u_high` | 低音・中音・高音の強さ（0〜1） |
| `u_level` | 全体音量（0〜1） |
| `u_beat` | 拍の頭で1になり、すぐ減っていく値 |
| `u_beatPhase` | 拍の中の位置（0〜1） |
| `u_beatTime` | 曲の最初の1拍目から数えた拍（小数。2.5 は3拍目の真ん中）。曲が変わると 0 から数え直す |
| `u_barTime` | 同じく小節（小数）。`floor(u_barTime / 8.0)` で8小節ごとの場面、`floor(u_beatTime / 4.0)` で4拍ごとのカメラ |
| `u_beatsPerBar` | 1小節の拍の数（4 など） |
| `u_keyColor[3]` | 聞こえている曲のキー（カメロット）から作った3色（vec3。0 主色・1 暗い色・2 明るい色）。となりのキーは近い色、短調は暗め。曲が変わると2秒かけて移る。キーが分からなければ白・灰・薄い青 |
| `u_bpm` | 今聞こえている曲の BPM（拍が分からなければ 0） |
| `u_energy` | 盛り上がり（0〜1、数十秒でならした値） |
| `u_hue` | 色相のずれ（0〜1 周）。オートVJが静かな区間で動かす。使うと色が変わるようになる |
| `u_timeDelta` | 前のフレームからの時間（秒） |
| `u_frame` | 描いたフレームの数（int） |
| `u_date` | 今の日時（年, 月（0〜11）, 日, 0時からの秒） |
| `u_spectrum` | 512×2 の絵（sampler2D）。`texture(u_spectrum, vec2(x, 0.25)).r` がスペクトラム（x：0＝20Hz〜1＝16kHz、対数）、`vec2(x, 0.75)` が波形（0.5 が無音） |
| `u_mouse` | マウスの位置（px、左下が 0）。プレビューの上で動かすと変わる（離れても最後の位置のまま）。出力では真ん中 |
| `u_prev` | 前のフレームの絵（sampler2D）。`texture(u_prev, gl_FragCoord.xy / u_resolution)` で読む。書いたシェーダーだけ前のフレームを残す（残像・にじみ） |
| `u_tex0`〜`u_tex3` | SCENES・OVERLAY で「シェーダーへ」に選んだ画像・文字（sampler2D）。`texture(u_tex0, uv)` で読む（uv は左下が 0、透明な所は 0）。渡していなければ黒 |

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
// 2) Shadertoy 形式：mainImage と iTime / iResolution / iTimeDelta / iFrame / iDate が使える
//    （iMouse はいつも 0、iSampleRate は 48000。iChannel0 は u_spectrum、iChannel1 は u_prev、
//      iChannel2 は u_tex0、iChannel3 は u_tex1）
void mainImage(out vec4 c, in vec2 p) {
  c = vec4(p / iResolution.xy, 0.5 + 0.5 * sin(iTime), 1.0);
}
```

### 複数のパス（Buffer A〜D・Common）

Shadertoy と同じように、絵を作るパス（Buffer）と仕上げのパス（Image）に分けて書ける。ファイルは同じ名前で並べる：

```
trails.frag          … Image（画面に出るパス）
trails.bufferA.frag  … Buffer A（bufferB〜bufferD も同じ）
trails.common.frag   … Common（全部のパスの頭に付く関数など）
trails.json          … "passes" に、パスごとの iChannel0〜3 のつなぎ方
```

```json
{ "passes": { "image": ["bufferA", "audio", "tex0", "tex1"], "bufferA": ["prev", "audio", "tex0", "tex1"] } }
```

- 選べるもの：`audio`（u_spectrum）・`prev`（そのパスの前のフレーム）・`bufferA`〜`bufferD`・`tex0`〜`tex3`・`none`（黒）
- 描く順は Buffer A→D→Image。自分か後のバッファを読むと前のフレーム、前のバッファを読むと今のフレーム（Shadertoy と同じ）
- バッファは 16bit 小数で、透明度も残る。書かなければ今までどおり（iChannel0＝音、iChannel1＝前のフレーム…）
- エディタではタブ（＋ パス）で足し、上の行で iChannel を選ぶ。エラーは「Buffer A L3」のようにパスと行で出る

### 描く解像度（重いシェーダー）

JSON に `"renderScale": 0.75`（0.25〜1）を書くと、そのシェーダーだけ解像度を下げて描いて引き伸ばす。`"upscale": "nearest"` でドットの見た目になる。
SETTINGS › OUTPUT の AUTO SCALE（既定 ON）は、2 秒続けて 55 FPS を下回ったら 1 段（1→0.75→0.5→0.35）下げ、余裕が続いたら戻す（下げ止まりは既定 0.5）。今の倍率はタイトルバーの OUT と LIVE のプレビューの隅に出る。

### パラメータを拍で動かす

JSON の params の float に `"mod"` を書くと、拍に合わせて値が変わる（エディタの PARAMS の「拍で」でも決められる）。

```json
{ "name": "fold", "type": "float", "min": 0, "max": 1.5, "default": 0.5,
  "mod": { "kind": "step", "values": [0.5, 0.8, 0.3, 1.1], "every": 4, "smooth": true } }
{ "name": "spin", "type": "float", "min": 0, "max": 1, "default": 0,
  "mod": { "kind": "wave", "wave": "sin", "period": 8 } }
```

段（step）は every 拍ごとに values を順に進む（smooth は最後の 1/4 で次へ）。波（wave：sin・saw・square）は period 拍で min〜max を一周する。

音で動かすこともできる（V-4。エディタの PARAMS の「音」）。初期値から、範囲（max − min）の amount 分まで動かす（マイナスで下げる）。smooth 秒でなめらかにする（上がるときは速く、下がるときはゆっくり）。

```json
{ "name": "glow", "type": "float", "min": 0, "max": 1, "default": 0.2,
  "mod": { "kind": "audio", "source": "bass", "amount": 0.6, "smooth": 0.15 } }
```

source は bass・mid・high・level・energy・beat。

時間に掛けている値（`t * u_speed` のような速さ）を音で動かすと、位置が「時間 × 変わった分」だけ飛ぶ（出力は時間が大きいので、もっと飛ぶ）。音で動かすのは、明るさ・ずれ・残像など、時間に掛けない値がよい（エディタでは、時間に掛けている値を音にすると注意が出る）。

### LIVE CODE（本番中に書く）

エディタの ● LIVE CODE で入ると、オートVJが HOLD になり、Ctrl+Enter（または SEND）で書いているコードを出力に直接出す（保存しなくてよい。「止まったら自動で送る」も選べる）。
エラーのときは送らず、出力は直前の映像のまま。出力には送ったコードを薄く重ね、書き換えた行を一瞬光らせる（濃さ・文字の大きさ・重ねるかを LIVE CODE の行で変えられる）。■ LIVE CODE で抜けると HOLD は入る前に戻る。LIVE CODE 中は、エディタのプレビューの時間（u_time）とオートVJのずらしを出力に合わせるので、プレビューと出力は同じ映像になる。

### 同梱の見本

3D（トンネル・箱の街・フラクタル・8小節で場面が変わる NEON CITY）と、Buffer A を使う軌跡（trails）を同梱している。
前からシェーダーフォルダを使っている場合は、SETTINGS › SHADERS の ADD MISSING で、フォルダに無い見本だけを足せる（同じ名前のファイルは上書きしない）。

### ネットの例をそのまま貼る（互換）

読み込むときにアプリが自動で直すので、入門サイトや別のツールの例をコピーして貼るだけで動く（行番号は変わらない）。

- **The Book of Shaders・glslCanvas**：`uniform float u_time;` などの宣言は書いたままでよい（アプリが渡す名前と同じものは消す）。`gl_FragColor`・`texture2D()`（GLSL ES 1.0 の書き方）もそのまま使える
- **glslsandbox**：`uniform float time;`・`uniform vec2 resolution;`・`uniform vec2 mouse;`（0〜1）・`uniform sampler2D backbuffer;`（前のフレーム）を宣言していれば、アプリの値につなぐ
- **Shadertoy**：`mainImage` 形式。`iChannel0` は音（Shadertoy で音を入れたときと同じ 512×2）、`iChannel1` は前のフレーム。Buffer A〜D を使う作品は動かない
- **KodeLife**：`uniform vec3 spectrum;` は低音・中音・高音につなぐ。自分で書いた `out vec4 名前;` もそのまま使える
- `#version` を書いたファイルは何も直さない（宣言も全部自分で書く）

同名の `.json` で名前・タグ・盛り上がりの範囲・パラメータを付けられる（無くてもよい）。お気に入り・除外・盛り上がりの範囲は画面から変えるとこの JSON に書き込まれる。

```json
{
  "name": "Pulse Rings",
  "tags": ["intense"],
  "energyRange": [0.4, 1.0],
  "params": [
    { "name": "u_rings", "type": "float", "min": 8, "max": 60, "default": 28 },
    { "name": "u_tint", "type": "color", "default": [0.9, 0.38, 0.18] }
  ]
}
```

- `params` の `name` と同じ名前の uniform をシェーダーに書く（`uniform float u_rings;` / `uniform vec3 u_tint;`。bool は float の 0/1）
- SHADERS の詳細でスライダー（float）・色選び（color）・チェック（bool）になる。値は settings.json に保存
- `tags` に `calm` を付けると、オートVJがブレイクで選ぶ

### ISF 形式（.fs）

VDMX・Magic などで使う ISF 形式のシェーダー（頭に `/*{ "INPUTS": [...] }*/` の JSON があるもの）は、`.fs` のままシェーダーフォルダに置けば動く。元のファイルは書き換えない。確認用の見本は `fixtures/isf/`。

- **INPUTS** はパラメータになる：`float`（スライダー）・`bool` と `event`（チェック）・`long`（選択肢の番号をスライダーで）・`color`（色選び。透明度はいつも 1）・`point2D`（`名前_x`・`名前_y` の2本のスライダー）
- `image` は重ねたレイヤーの画像（出てきた順に u_tex0〜3）、`audioFFT` はスペクトラム、`audio` は波形
- **PASSES** は、最後のパスが Image、それより前が Buffer A〜D になる。`TARGET` の名前で前のパスの絵を読める（自分のパスを読むと前のフレーム。`PERSISTENT` を付けたのと同じ）。`WIDTH`・`HEIGHT`・`FLOAT` は使わない（いつも画面の大きさ）
- 使える名前：`TIME`・`TIMEDELTA`・`RENDERSIZE`・`FRAMEINDEX`・`DATE`・`PASSINDEX`・`isf_FragNormCoord`・`IMG_PIXEL`・`IMG_NORM_PIXEL`・`IMG_THIS_PIXEL`・`IMG_THIS_NORM_PIXEL`・`IMG_SIZE`、それに u_bass など、このアプリの名前も
- 同名の `.json` に `params`・`tags` を書けば、そちらが優先する（書かなければ INPUTS と CATEGORIES から）
- 使えないもの：頂点シェーダー（`.vs`）、`IMPORTED` の画像ファイル、パスごとの大きさ

## オートVJ

LIVE の AUTO VJ（または A キー）で ON。小節の頭ちょうどに、盛り上がり・拍・つなぎ目に合わせてシェーダーを切り替える。

| 状況 | 動き |
| --- | --- |
| 次の曲へのつなぎが始まる | その小節の頭で切り替える（カットなら一瞬、フェードなら2小節かけて） |
| 急に盛り上がった（直近1小節が直近8小節の平均より30%以上大きい） | 4小節経っていれば切り替える |
| ブレイク（30%以上小さい） | 8小節経っていれば、calm のシェーダーに切り替える |
| 静かな区間（盛り上がり 0.3 未満） | 最大32小節まで延ばし、8小節ごとに色相・速さ・パラメータだけ変える |
| それ以外 | 16小節以上たった次のフレーズの頭（曲の1拍目から数えて8の倍数の小節） |
| 曲の指定に合わないシェーダーが出ている | 次の小節の頭で切り替える |

- 次のシェーダーは盛り上がりの範囲に入るものから選び、直近3回に使ったものは避ける（お気に入りは選ばれやすい、EXCLUDE は選ばない）
- 切り替えは1小節かけてクロスフェードする。手で切り替えたときは0.4秒、そこから数え直す
- 間隔や閾値は SETTINGS › AUTO VJ で変えられる
- HOLD（H）：今のシェーダーのまま、オートVJに切り替えさせない（つなぎでも）。色や速さの変化は続く
- 曲ごとのシェーダー：TRACKS の VISUAL で、曲ごとに「固定」「タグで絞る・除く」「使わないシェーダー」を決められる。プレイリストの既定は LIBRARY の VISUAL。SHADERS の THIS TRACK からも「この曲で固定」「この曲で使わない」を押せる
- SHADERS の盛り上がりのバーに今の盛り上がりの線が出て、オートVJが今選べるシェーダーに「候補」と出る
- 切り替え方（SETTINGS › AUTO VJ の TRANSITION）：AUTO は理由で選ぶ（盛り上がり・ドロップは白飛び〈強いとき〉かズーム、つなぎのカットはグリッチ、それ以外はクロスフェード）。FADE・ZOOM・GLITCH・FLASH に固定もできる。タイムラインの区間ごとにも「見せ方」で選べる
- セット（SHADERS の SET）：その日だけオートVJの候補を絞る。＋ NEW SET で作り、札の「+ SET」で入れる。LIVE の LOG からも切り替えられる。曲の指定（固定）があればそちらが先。セットの中に選べるものが無ければ全部から選ぶ
- LIVE の LOG：いつ・何に・なぜ切り替えたか（最新 200 件。保存しない）と、よく出たシェーダー
- SHADERS の小物：並べ方（名前・盛り上がりの範囲・最近使った・よく使った）、札に乗せると動く、HEAVY（1080p で 1 フレーム 12ms を超えそうなもの）、NO AUDIO（音・拍の値を使っていない）、詳細の TAGS で足す・消す、INPUTS（使っている値）、エラーの行番号を押すとエディタでその行へ

## プレイリストと音

- LIBRARY の + ADD FOLDER は、選んだフォルダごとにフォルダ名のプレイリストを作る（同じ名前のプレイリストがあればそこへ足す）
- 開いているプレイリストに足したいときは、下の枠へドロップする
- 名前は、プレイリスト名をクリックするか RENAME で変えられる（Enter で確定、Esc で戻す）。+ NEW で作るとすぐ入力できる
- LIBRARY の AUTO ORDER：キーの相性（カメロットで同じ・となり・同じ番号の A/B）と BPM の近さ（倍・半分も近いとみなす）で、つなぎやすい順に並べ替える。先頭の曲は動かさない。UNDO ORDER で戻せる（手で動かすと消える）
- 録音（LIVE の REC）：スピーカーに出している音を WAV（既定 24bit）に書き、曲が変わった時刻の .cue も残す。保存先は SETTINGS › RECORD（既定はミュージック\DaruDrop）。空きが 2GB を切るか、4GB に近づいたら止める
- 続きから：鳴らしている曲と位置を3秒ごとに覚え、次に起動したとき止めた状態で用意する（LIVE に「続きから · 曲名 時間」）。▶ PLAY でそこから鳴る。曲の最後の15秒以内なら次の曲の頭から
- SETTINGS の EQUALIZER：6つの点（60Hz〜15kHz）を上下にドラッグして ±12dB。プリセットを選ぶ・今の形を SAVE PRESET で保存する・RESET で平らに戻す。持ち上げた分だけ全体を下げて音割れを防ぐ。映像の反応には影響しない

## 拍（BPM・1拍目・キー）

- 曲を取り込むと、裏で1曲ずつ解析して BPM・1拍目・キーの候補を入れる（essentia.js）。結果は tracks.json に保存し、解析し直さない
- 曲の途中でテンポが変わる曲は、区間に分けて持つ。拍子の切り替わり（「ここから3拍子」）は TRACKS で印を付ける
- TRACKS で直せるもの：1拍目（目盛りの帯をドラッグ・±10ms・±1ms）、BPM（入力・TAP・×2・÷2）、基本の拍子と拍子の印、キー（Am・F#・8A などで入力。空にすると自動判定に戻る）
- CLICK を押すと、拍ごとにクリックが鳴る（小節の頭は高い音）。耳で拍のずれを確かめる用で、映像の解析には入らない
- 「自動検出のやり直し」は、手で直した値も検出値に戻す
- ビートロック（L）中は、鳴っている曲の拍をタップと ×2・÷2 以外で変えられず、シェーダーの切り替えは次の小節の頭まで待つ

## つなぎ（トランジション）

曲の終わりが近づくと、次の曲をもう片方のデッキで鳴らし始め、2曲の音量・EQ（低・中・高）・フィルター・エコー・リバーブを線に沿って動かしてつなぐ。

| 種類 | 動き |
| --- | --- |
| FADE | 2曲の音量を曲線で入れ替える（足した大きさがほぼ一定） |
| BASS SWAP | 入る曲は低音を消して上げていき、つなぎの真ん中の小節頭で低音だけ入れ替える |
| FILTER RISE | 抜ける曲のハイパスを上げて軽くしていき、入る曲はローパスで籠った音から開く |
| ECHO OUT | 最後の1小節でエコーを送って抜ける曲を切る（響きだけ残る） |
| CUT | 曲の終わりの「長さ」小節前で一瞬で切り替える（重ねない） |
| LOOP OUT | 抜ける曲のつなぎの頭の1小節をくり返しながらフェードする |
| NONE | 曲の終わりで次の曲を始める（重ねない） |

- 長さは 4 / 8 / 16 / 32 小節。曲の拍グリッドで数え、つなぎは小節の頭から始める（BPM が分からない曲は 120 として数える）
- 入る曲は最初の1拍目から鳴らす
- つなぎ方は曲の組（前の曲→次の曲）ごとに選べる：LIBRARY の曲と曲のあいだ（つなぎのボタンの横の欄）、LIVE の NEXT MIX。保存先は transitions.json
- 選んでいない組は SETTINGS › MIX の既定を使う。既定の AUTO は、2曲の BPM・キー・曲尾と曲頭の大きさから種類・長さ・位置を選ぶ（LIVE の NEXT MIX の AUTO にマウスを乗せると理由が出る）
- 曲が短いときは小節数を半分ずつ縮める。MIX NOW（Enter）は今すぐつなぎ始める
- つなぎの途中で NEXT を押すと、入ってくる曲だけを残してつなぎを終える

### ビートマッチング

- 重ねるつなぎで、2曲のテンポ差が上限（SETTINGS › MIX、初期値 ±8%）以内・拍子が同じなら、入る曲を音程を変えずに伸縮して拍をそろえる
- 重なっている間は出る曲のテンポで鳴らし、つなぎが終わってから 8 小節かけて元のテンポへ戻す
- 伸縮は前もって裏で作る。間に合わないときは伸縮せずにつなぐ（LIVE の NEXT MIX の SYNC に状態が出る）
- 曲の組ごとに OFF にできる（NEXT MIX・TRANSITION の BEAT MATCH）
- 伸縮のエンジンは SoundTouch と Rubber Band の2つ（未決事項）。SETTINGS › TEMPO STRETCH で同じ8小節を鳴らし分けて聞き比べ、よい方を選ぶ

### 編集（TRANSITION）

- LIBRARY のプレイリストで、曲と曲のあいだにあるつなぎのボタン（∿ FADE 8 など）を押して開く。LIVE の NEXT MIX の EDIT からも開ける
- 「← プレイリスト名」（Esc）で戻る。SAVE & BACK で保存して戻る（Ctrl+S は保存だけ）
- ◀ ▶ で、開いたプレイリストの今の曲順でとなりの組へ移る
- 上に抜ける曲（A）、下に入る曲（B）の波形を、つなぎの拍でそろえて並べる
- 波形を左右にドラッグすると位置が変わる。A は抜け始め、B はどこから鳴らすか。A OUT / B IN の − / + / 0 でも動かせる
- SNAP で吸着の細かさ（既定は 1 BEAT。OFF で吸着なし。Alt を押している間も吸着なし）
- 波形の下に線が1本ずつ並ぶ（VOLUME・EQ LOW/MID/HIGH・FILTER・ECHO・REVERB、それぞれ A と B の2段）。線にマウスを乗せると「+」が出て、クリックで点を足し、そのままドラッグで動かす。右クリック・Delete で削除。同じ拍に2点置くと縦に跳ぶ。CURVE で選んだ点から次の点までのつなぎ方
- TYPE はプリセットから選ぶ。線を編集すると CUSTOM になり、別のプリセットを選ぶとプリセットの線に戻る
- 目盛りの ■ をドラッグすると長さが変わる
- LOOP で抜ける曲を 1・2・4 小節くり返す。ECHO・REVERB の線で響きの量を動かす
- ▶ PREVIEW でつなぎの2小節前から鳴らす（本物の再生エンジンで、編集中の線を使う）。SAVE（Ctrl+S）で保存、UNDO / REDO（Ctrl+Z / Ctrl+Y）

## シーン・既定の重ね・タイムライン

画面のタブは LIVE・MUSIC（LIBRARY・TRACKS）・VISUAL（SHADERS・SCENES・OVERLAY）・SETTINGS。

- **VISUAL › SCENES**：シェーダー＋重ねるレイヤー（最大8枚、上ほど手前）＋パラメータを「シーン」として保存する。編集中のものは出力に出ない。SAVE で保存、ON AIR で保存して出力に出す。保存したシーンは SHADERS の一覧に並び、オートVJの候補になる
- **VISUAL › OVERLAY**：シェーダーだけのときにいつも重ねるもの（テロップ・ロゴ）。シーンでも「既定の重ね」を ON にすると重なる
- **タイムライン**：TRACKS の TIMELINE（LIBRARY・LIVE の曲名の後ろの TL）から開く。曲の小節を左右にドラッグして区間を作り、シーンかシェーダーを割り当てる。区間の頭で切り替わり、割り当てていない所はオートVJが選ぶ

### レイヤー

- 動画（MP4・WebM）も素材フォルダに置ける。音は出さず、繰り返し流す。動画と同じ名前の .json に `{ "bpm": 128 }` か `{ "bars": 4 }` と書くと、今の曲の拍に合わせた速さで流す（足し直すと読む）。「出たとき」で頭から／続きから。1080p の動画を3本以上流すと重くなることがある。MP4・MOV はシーン・MV で使い始めると裏で「VJ 用」に作り直し（2 分の 1080p で約 2 分半、ディスクは元の約 3 倍。アプリのデータフォルダの video-cache/）、そのあとは頭に戻る・飛ぶ・つなぎでも途切れずに流れる。進み具合は SCENES の素材の一覧と TRACKS の MV に出る。作り直した分は SETTINGS › LAYERS の VIDEO CACHE で大きさを見て、CLEAR で消せる（元の動画は消えない。使っている動画はまた作り直す）。WebM はそのまま流す（MP4 を勧める）
- 曲の MV：TRACKS の曲の MV で素材フォルダの動画を選び、OFFSET で頭出し（曲の 0 秒のときの MV の位置）を合わせる。SCENES（または OVERLAY）に「＋ MV」のレイヤーを置くと、その曲を鳴らしている間、曲の再生位置に合わせて流れる。BPM を変えた曲・ビートマッチング中も、曲の位置に合わせるのでずれない。つなぎの間は2曲の MV が音と同じく入れ替わる。シーンの動画のレイヤーに MV と同じファイルを置いても、同じく曲の位置に合わせて流れる
- 画像・動画の「入れ替え」：オートVJの切り替えごと、または盛り上がり・ドロップのときに、選んだ素材を順に入れ替える

- 画像は素材フォルダ（既定は `%APPDATA%\darudrop\media`、SETTINGS › LAYERS で変更）に PNG・JPG・WebP を置いて RELOAD。フォントも TTF・OTF・WOFF を置くと文字のフォントに出る。アプリは素材フォルダに書かない
- 文字に `{title}` `{artist}` `{bpm}` `{key}` `{playlist}` と書くと、鳴っている曲の情報になる。出し方を「曲が変わったら」にするとテロップ（4秒）
- 「シェーダーへ」で u_tex0〜3 を選ぶと、その絵をシェーダーで読める（重ねたくなければ ● で隠す）
- FX パッド（LIVE。キー 1〜5）は押している間だけ全体にかかる。AUTO は、ドロップでフラッシュとグリッチ、拍で少し RGB、つなぎのカットでグリッチ

## ショートカット

| キー | 動作 |
| --- | --- |
| F | 出力画面の全画面切り替え（出力画面の上でも効く。Esc で解除） |
| → / ← | 次 / 前のシェーダー |
| Enter | 次の曲へ今すぐつなぎ始める（MIX NOW。次の拍の頭から） |
| スペース | タップ：聞こえている拍に合わせてたたくと、拍の位置を合わせる（4回以上で BPM も直す） |
| ] / [ | 鳴っている曲の BPM を ×2 / ÷2 |
| L | ビートロックの ON/OFF |
| A | オートVJ の ON/OFF |
| H | HOLD（オートVJに切り替えさせない） |
| 1〜5 | 仕上げ：FLASH・RGB・GLITCH・INVERT・STROBE（押している間だけ。FLASH は1回） |
| ? | キー操作の一覧（Esc で閉じる） |
