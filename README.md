# シフト連動・就寝前ルーティンチェックPWA

Google Pixel の Google カレンダーと連携し、直近の勤務形態（早番・日勤・遅番・夜勤）に合わせて「就寝目標時刻」と「就寝前チェックリスト」を自動表示するスマホ向け PWA です。

## ディレクトリ構成

```text
shift-sleep-pwa/
├── index.html          # アプリ本体（ホーム／設定タブ）
├── style.css           # ダークモード基調・モバイルファーストCSS
├── app.js              # 全ロジック（カレンダー取得・時刻計算・タスク管理・UI描画）
├── manifest.json       # PWA設定
├── sw.js               # Service Worker（キャッシュ & 更新検知）
├── icons/
│   ├── icon-192.png    # ホーム画面アイコン (192x192)
│   └── icon-512.png    # ホーム画面アイコン (512x512)
└── gas/
    └── Code.gs         # Googleカレンダー取得用 Google Apps Script
```

## 1. GitHub Pages での公開手順

1. GitHub で新しいリポジトリを作成（例: `shift-sleep-pwa`）
2. このフォルダの中身一式をリポジトリへアップロード（push）
3. リポジトリの **Settings → Pages** を開く
4. **Build and deployment** の Source を `Deploy from a branch` にし、Branch を `main` / `/ (root)` に設定して **Save**
5. 1〜2分後に表示される `https://<ユーザー名>.github.io/<リポジトリ名>/` を Pixel の Chrome で開く
6. Chrome 右上メニュー（⋮）→ **「ホーム画面に追加」** でアプリとしてインストール完了

## 2. GAS（Googleカレンダー連携）のデプロイ手順

1. [Google Apps Script](https://script.google.com/) を開き「新しいプロジェクト」を作成
2. `gas/Code.gs` の内容を貼り付けて保存（特定カレンダーを使う場合は `CALENDAR_ID` を変更）
3. 右上 **「デプロイ」→「新しいデプロイ」** をクリック
4. 種類の歯車アイコンから **「ウェブアプリ」** を選択
   - **実行するユーザー**: 自分
   - **アクセスできるユーザー**: 全員
5. 承認画面を進み、発行された **ウェブアプリURL**（末尾が `/exec`）をコピー
6. アプリの **「設定」タブ → GASウェブアプリURL** に貼り付けて **「接続テスト」** → **「保存」**

## 3. スマホから継続的に修正・反映する手順

1. スマホの Gemini や Antigravity に修正したいファイル（例：`app.js` の該当関数や `style.css`）を貼って修正案を作成
   - 更新時は `sw.js` の `CACHE_NAME` と `app.js` の `APP_VERSION` の番号を上げると確実に更新通知が出ます
2. GitHub アプリ（またはスマホブラウザの GitHub 画面）で該当ファイルを開き、鉛筆アイコンから内容を置き換えて **Commit changes**
3. GitHub Pages が自動再デプロイ（約1分）
4. Pixel のホーム画面からアプリを開くと、上部に **「新しいバージョンがあります → 更新する」** バナーが表示され、タップで最新化されます（`localStorage` の設定・タスク・チェック履歴は消えません）
