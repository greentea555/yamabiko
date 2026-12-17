# ローカル開発と実装状況

## 起動

Node.js 26.15.0、pnpm 11.15.1、Emulator用のTemurin Java 21を使用する。ユーザー設定の`mise.toml`と`.node-version`、package.jsonのenginesを揃えている。既存ターミナルのPATHが古い場合は`mise exec --`を付ける。

```sh
mise exec -- pnpm install --frozen-lockfile
mise exec -- pnpm dev
```

`http://127.0.0.1:3000`を開く。ルートはモック専用画面。`/workspace`が認証・Firestore用画面で、既定では接続を無効化している。Emulator接続時は許可済みユーザーが最大50件の問い合わせを一覧し、選択した問い合わせのメール履歴を時系列で閲覧できる。詳細画面は読み取り専用で、担当・状態変更、メモ、返信は未実装。

miseを使わない環境では指定バージョンのNode/pnpmをPATHに設定し、`pnpm install --frozen-lockfile`、`pnpm dev`で同じ操作ができる。

pnpm 11の`allowBuilds`でesbuildとvue-demiのインストール時ビルドのみを許可する。パッケージストアはリポジトリ内の`.pnpm-store`（Git除外）へ置く。未審査のビルド許可を一括追加しない。

## 検証コマンド

| コマンド | 現在実行する内容 |
|---|---|
| `pnpm lint` | TypeScript / Vue / 設定のlint |
| `pnpm format:check` | ソース・設定のPrettier整形。既存Markdownは対象外 |
| `pnpm typecheck` | domain、fixture、Firestoreサービス、GAS、Nuxtの型検査 |
| `pnpm test` | ドメインの純粋関数とモックGAS入口の単体テスト |
| `pnpm build` | Nuxt静的出力とGAS向けIIFEバンドル |
| `pnpm check` | lint、整形、型検査、単体テスト、ビルドを順番に実行 |
| `pnpm test:e2e` | ChromiumのPC/スマホ幅で検索・詳細・空状態・横幅を検証 |
| `pnpm test:rules` | Auth/Firestore Emulatorで認可・同時予約・停止/再開を検証 |
| `pnpm test:auth-e2e` | EmulatorでGoogleログイン・UID紐付け・問い合わせ履歴表示・再開依頼・失効を操作 |

E2Eの初回は`pnpm exec playwright install chromium`が必要。CIでは`--with-deps`も付ける。テストが専用開発サーバーを起動するため、先に手動の3000番ポートのサーバーを終了する。CIは秘密情報なしで実行し、自動デプロイをしない。

Node.js 26.15.0上でlint・整形・型検査・単体73件・静的/GASビルド・PC/スマホE2E4件・認証E2E1件・Firestore Emulator29件を確認。Gemini RESTはモックで検証し、実APIは未呼び出し。NuxtからCSS sourcemapの非推奨警告と500 kB超チャンク警告が出るが、ビルドは成功する。

## 成果物

- `apps/web/.output/public`：静的画面（デモと接続設定付き管理画面）。
- `firebase/firestore.rules`：Google・許可リスト・UIDによる認可。ブラウザの直接カウンタ更新は不可。
- `packages/firestore`：RESTトランザクション、受信枠予約、停止、再開依頼の適用。
- `apps/gas/dist/Code.js`と`appsscript.json`：GAS形式の入口（既定mock、明示設定で読み取り取り込み）。
- `packages/domain`：分類出力スキーマ、確認待ち判定、受信予約の判断、JST日/月境界。
- `packages/test-fixtures`：架空人物とexample.comのみのサンプル。

GASの`runWorker()`はWORKER_MODE未設定/mockなら`ready=false`・`MOCK_MODE`を返す。WORKER_MODE=ingestとDRY_RUN=true等を明示すると読み取り取り込みを実行する。Geminiは追加で`GEMINI_ENABLED=true`を明示した場合のみ呼び出し、既定は無効。初期化は`initializeStorage()`、接続確認は`checkEnvironment()`。配置とプロパティ一覧は[初回セットアップ](setup-guide.md)を参照。トリガー作成・デプロイは自動実行しない。

## まだ実装していない範囲

ユーザー報告ではGCP上で受信から管理画面表示まで確認済み。Gemini分類コードはVertex AI RESTアダプターとモック試験まで実装済みですが、`GEMINI_ENABLED`の既定値はfalseで、実API呼び出し・IAM・課金は未確認です。履歴失効時の再同期、HTML本文のテキスト化、添付解析、AI自由文案/校正、手動返信送信、内部メモの保存、ユーザー管理、通知・月次集計は未実装。

受信枠の永続化は`InboundService`を使う。`getProcessingPermission`を外部処理直前に呼び、停止と保留分の自動返信抑止を再確認する。戻り値は自動返信の許可そのものではなく、分類・送信予算・最新権限等の検証が別途必要。

現行mainには認証・受信枠制御、読み取り専用Gmail同期、問い合わせ一覧とメール履歴の表示が統合済みです。Gemini受信分類はPR #3でmainへ統合済みです。ユーザー報告では実GCP受信と画面表示は確認済みですが、Gemini実API呼び出しは未実施です。担当・状態変更、メモ、AI自由文案、手動返信送信、月次分析は未実装です。

## Emulatorで管理画面を動かす

初回は`mise install`で指定のNode/Javaを用意する。次のコマンドを別々のターミナルで実行する。

```sh
mise exec -- pnpm emulators
```

```sh
FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 mise exec -- pnpm seed:emulator
NUXT_PUBLIC_FIREBASE_MODE=emulator mise exec -- pnpm dev
```

`http://127.0.0.1:3000/workspace`で「Googleでログイン」を押し、Emulatorの「Add new account」から`admin@example.com`を入力する。架空のアカウントであり実Google認証は発生しない。seedはローカルdemo文書を上書きするので、新規起動後の初期化専用。保存データを保持する運用や本番データ移行には使わない。テスト中は手動起動したEmulatorと3000番サーバーを止める。

ログイン状態とFirestoreキャッシュはメモリのみ。許可リストの失効・UID不一致ではデータ表示を消す。初回UID紐付けと監査を同時に保存する。管理者によるユーザー追加/変更は未実装のためRulesでも拒否する。

本番接続用の設定キーは`NUXT_PUBLIC_FIREBASE_MODE=firebase`、`NUXT_PUBLIC_FIREBASE_API_KEY`、`NUXT_PUBLIC_FIREBASE_AUTH_DOMAIN`、`NUXT_PUBLIC_FIREBASE_PROJECT_ID`。静的ビルド前に設定する。本番のGoogle provider・許可ドメイン・Rules・IAM・初期管理者のセットアップは別途必要で、今回実行していない。秘密鍵やサービスアカウントtokenをpublic設定へ入れない。

Emulatorは`demo-yamabiko`・127.0.0.1に固定。Java 21で動作確認している。firebase-tools 16ではJava 25以降が必要になる旨の警告が出るため、CLIの更新時にJavaも再確認する。`@firebase/util`、`protobufjs`、`re2`のインストール時スクリプトは実行せず、この開発・試験構成で確認している。

## 参照

[Nuxt導入](https://nuxt.com/docs/4.x/getting-started/installation)、[Nuxt UI導入](https://ui.nuxt.com/docs/getting-started/installation/nuxt)、[pnpm 11移行](https://pnpm.io/blog/releases/11.0)、[GitHub checkout](https://github.com/actions/checkout)、[GitHub setup-node](https://github.com/actions/setup-node)。


## 受信ワーカーの現在の範囲

Gmail historyのmessageAddedを1実行2ページ・各最大25候補まで読み、metadataでID・ラベル・受信時刻を取得する。Spam/Trashも30通枠に含め、本文は取得せずEXCLUDEDを保存する。一般受信は予約・停止再確認後にplain textを保存し、Gemini有効時はVertex AIで分類する。無効、曖昧、入力上限超過、API失敗は理由付き確認待ちにする。受信アダプターは読み取り専用。自動返信は別アダプターでgmail.sendを使用し、既定無効です。

ページのIDと途中位置をFirestoreへ保存し、全件処理後にhistoryIdを更新する。本文取得失敗は枠を保持して最大2回まで、以降は確認待ち。候補照合は1日1000回、historyは最大25イベント分をページ取得前に予約して2000イベント/日まで。成功時は実件数へ精算し、失敗時は予約を保持する。APIページ呼出し自体は空結果・失敗も含め576回/日まで。1回約4分で進捗を残して終了する。ScriptLockとDB版数の照合を併用する。

history 404・巨大ページ・削除済み候補は位置を飛ばさずPAUSED。復旧用の全件再走査はまだ行わない。受信本文を保存するため、ingestのDRY_RUNは「副作用なし」ではない。実環境での利用はsetup-guideの手動PoCから始める。

## 返信下書きと管理画面

管理画面はデモと同じヘッダー・カード・検索・詳細ダイアログを使用する。検索対象は取得済み最大50件。件数・確認待ち件数もその範囲内であり、全件統計ではない。

ADMIN/OPERATORで問い合わせ詳細を開くと本人用の下書きを取得する。「下書きを保存」でFirestoreへ保存し、「本文をプレビュー」でテキストを確認する。新着・別タブとの競合は保存を止める。未保存のまま詳細を閉じる場合は破棄確認を表示する。権限失効時は下書きも画面から除去する。ブラウザの永続ストレージは使用しない。

`pnpm test:auth-e2e`は保存・復元・新着競合・破棄確認・本文のテキスト表示・PC/スマホ幅を検証し、`test-results/workspace-*.png`へ架空データの画面を保存する。送信依頼・実メール送信はまだ行わない。送信前の宛先・送信元・署名を含む確認は後続の送信実装で追加する。


例会案内のテンプレート選択・毎月の日程更新・自動返信・復旧の現行仕様は[自動返信仕様](auto-reply.md)を参照してください。

自動返信は`feature/template-auto-reply`で実装。テンプレートの管理画面・判定・差し込み・送信とSent照合を追加。GASの送信ゲートは初期falseで、実接続は未検証。`initializeReplyStorage`は既存環境への送信予算追加用で、実送信を有効化しない。モックの障害注入とEmulatorの並行予約で検証する。
