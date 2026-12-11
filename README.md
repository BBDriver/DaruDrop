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
- [ ] ステップ2：解析＋シェーダー1枚（F-04, F-16, F-17, F-21）
- [ ] ステップ3：トランジションの仕組み＋プリセット3種（F-09, F-10）
- [ ] ステップ4：拍の自動検出＋手入力＋ビートロック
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
   └─ control/  操作ウィンドウ（React＋zustand）
tests/          単体テスト
```

## データの保存先

`%APPDATA%\darudrop\` に `tracks.json` / `playlists.json` / `settings.json`。
音源ファイルはコピーせず、元の場所を参照する。
環境変数 `DARUDROP_USER_DATA` を指定すると、保存先を差し替えられる（動作確認用）。
