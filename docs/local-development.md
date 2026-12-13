# ローカル開発と実装状況

## 起動

Node.js 26.15.0、pnpm 11.15.1、Emulator用のTemurin Java 21を使用する。ユーザー設定の`mise.toml`と`.node-version`、package.jsonのenginesを揃えている。既存ターミナルのPATHが古い場合は`mise exec --`を付ける。

```sh
mise exec -- pnpm install --frozen-lockfile
mise exec -- pnpm dev
```

`http://127.0.0.1:3000`を開く。ルートはモック専用画面。`/workspace`が認証・Firestore用画面で、既定では接続を無効化している。実データや認証情報は不要。検索、カテゴリ/確認待ちの絞り込み、受信本文の詳細表示を操作できる。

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
| `pnpm test:auth-e2e` | EmulatorでGoogleログイン・UID紐付け・再開依頼・失効を操作 |

E2Eの初回は`pnpm exec playwright install chromium`が必要。CIでは`--with-deps`も付ける。テストが専用開発サーバーを起動するため、先に手動の3000番ポートのサーバーを終了する。CIは秘密情報なしで実行し、自動デプロイをしない。

Node.js 26.15.0上でlint・整形・型検査・単体30件・静的/GASビルド・PC/スマホE2E4件・認証E2E1件・Firestore Emulator18件を確認。Nuxt関連モジュールから`css.devSourcemap`の非推奨警告が出るが、ビルドは成功する。プロジェクト自身ではこの旧オプションを設定していない。Firebase SDK追加により500 kB超のチャンク警告も出る（ビルド成功）。

## 成果物

- `apps/web/.output/public`：静的画面（デモと接続設定付き管理画面）。
- `firebase/firestore.rules`：Google・許可リスト・UIDによる認可。ブラウザの直接カウンタ更新は不可。
- `packages/firestore`：RESTトランザクション、受信枠予約、停止、再開依頼の適用。
- `apps/gas/dist/Code.js`と`appsscript.json`：GAS形式のモック入口。
- `packages/domain`：分類出力スキーマ、確認待ち判定、受信予約の判断、JST日/月境界。
- `packages/test-fixtures`：架空人物とexample.comのみのサンプル。

GASの`runWorker()`は`ready=false`と`PRODUCTION_ADAPTERS_NOT_IMPLEMENTED`を返す。処理成功や本番稼働を表すものではない。トリガー作成・clasp push・デプロイは自動実行しない。

## まだ実装していない範囲

Gmail候補探索・本文同期、GASへのFirestore通信接続、実AI、返信送信、メモ/下書きの保存、ユーザー管理、設定変更、通知・月次集計は未実装。再開依頼はFirestoreへ保存できるが、定期ワーカーによる自動適用はまだない。サービスの適用処理はEmulatorで検証する。

受信枠の永続化は`InboundService`を使う。`getProcessingPermission`を外部処理直前に呼び、停止と保留分の自動返信抑止を再確認する。戻り値は自動返信の許可そのものではなく、分類・送信予算・最新権限等の検証が別途必要。

このブランチは`feature/project-foundation`の変更に依存する。mainへのマージ、本番設定、デプロイ、実メール送信は未実施。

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
