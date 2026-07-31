# Aero Player

初期の iTunes と Windows Media Player を混ぜたような、Frutiger Aero 風のシンプルなオーディオプレーヤー。Windows 向けの Electron アプリです。

## 特徴

- 曇りガラス（Windows 11 のアクリル）を使った Aero 調の UI
- ローカルの音楽ファイル再生（ドラッグ&ドロップ対応）
- URL から MP3 として保存（yt-dlp を利用）
- ライブラリ / プレイリスト / 最近再生した項目 / マイコンピュータ の 4 ビュー
- 周波数ビジュアライザ

対応形式: mp3 / m4a / aac / flac / wav / ogg / opus / wma

## インストール

[Releases](../../releases) から `AeroPlayer-Setup-x.y.z.exe` をダウンロードして実行してください。管理者権限は不要です。

> 署名を付けていないため、初回起動時に SmartScreen の警告が出ます。「詳細情報」→「実行」で進めてください。

### ダウンロード機能について

URL からの取り込みには **yt-dlp** と **FFmpeg** が必要です。未導入の場合はアプリ内に案内が出て、`winget` でワンクリック導入できます。同梱していないのは、yt-dlp が配信側の仕様変更で頻繁に更新されるためで、こうしておくと常に最新版が使われます。

手動で入れる場合:

```powershell
winget install --id yt-dlp.yt-dlp --exact
winget install --id Gyan.FFmpeg --exact
```

## 保存先

| 内容 | 場所 |
| --- | --- |
| ダウンロードした曲 | `%USERPROFILE%\Music\AeroPlayer\` |
| プレイリスト（★）・音量 | `%APPDATA%\aero-player\` |

アンインストールしてもこれらは残ります。

## 操作

| 操作 | 動作 |
| --- | --- |
| Space | 再生 / 一時停止 |
| ← / → | 5 秒戻す / 進める |
| Ctrl+V | クリップボードの URL を取り込む |
| ドラッグ&ドロップ | 音楽ファイルを追加 |
| ★ | プレイリストに追加 / 解除 |

## 開発

```bash
npm install
npm start
```

## ビルド

```bash
npm run dist
```

`release/AeroPlayer-Setup-x.y.z.exe` が生成されます。

> `electron-builder` を起動したシェルは実際のビルド完了前に返ります。裏で `7za` が圧縮を続けているので、`7za` プロセスの終了を待ってから成果物を確認してください。

## ライセンス

MIT License（[LICENSE](LICENSE)）

yt-dlp と FFmpeg はこのリポジトリにも配布物にも含まれていません。利用者の環境に別途インストールされたものを、外部プログラムとして呼び出しています。それぞれのライセンスは配布元をご確認ください。

- [yt-dlp](https://github.com/yt-dlp/yt-dlp) — Unlicense
- [FFmpeg](https://ffmpeg.org/) — LGPL / GPL（ビルドによる）

## 注意

ダウンロード機能は、各サービスの利用規約と著作権法の範囲内でご利用ください。
