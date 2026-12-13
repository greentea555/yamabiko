# ローカル開発と基盤の実装状況

## 起動

Node.js 26.15.0、pnpm 11.15.1を使用する。ユーザー設定の`mise.toml`と`.node-version`、package.jsonのenginesを揃えている。既存ターミナルのPATHが古い場合は`mise exec --`を付ける。

```sh
mise exec -- pnpm install --frozen-lockfile
mise exec -- pnpm dev
```

`http://127.0.0.1:3000`を開く。モック専用画面で、ログイン、Google APIへの接続、データ保存、メール送信は行わない。実データや認証情報は不要。検索、カテゴリ/確認待ちの絞り込み、受信本文の詳細表示を操作できる。

miseを使わない環境では指定バージョンのNode/pnpmをPATHに設定し、`pnpm install --frozen-lockfile`、`pnpm dev`で同じ操作ができる。

pnpm 11の`allowBuilds`でesbuildとvue-demiのインストール時ビルドのみを許可する。パッケージストアはリポジトリ内の`.pnpm-store`（Git除外）へ置く。未審査のビルド許可を一括追加しない。

## 検証コマンド

| コマンド | 現在実行する内容 |
|---|---|
| `pnpm lint` | TypeScript / Vue / 設定のlint |
| `pnpm format:check` | ソース・設定のPrettier整形。既存Markdownは対象外 |
| `pnpm typecheck` | domain、fixture、GAS、Nuxtの型検査 |
| `pnpm test` | ドメインの純粋関数とモックGAS入口の単体テスト |
| `pnpm build` | Nuxt静的出力とGAS向けIIFEバンドル |
| `pnpm check` | lint、整形、型検査、単体テスト、ビルドを順番に実行 |
| `pnpm test:e2e` | ChromiumのPC/スマホ幅で検索・詳細・空状態・横幅を検証 |

E2Eの初回は`pnpm exec playwright install chromium`が必要。CIでは`--with-deps`も付ける。テストが専用開発サーバーを起動するため、先に手動の3000番ポートのサーバーを終了する。CIは秘密情報なしで実行し、自動デプロイをしない。

Node.js 26.15.0上でlint・整形・型検査・単体27件・静的/GASビルド・PC/スマホE2E4件を確認。Nuxt関連モジュールから`css.devSourcemap`の非推奨警告が出るが、ビルドは成功する。プロジェクト自身ではこの旧オプションを設定していない。

## 成果物

- `apps/web/.output/public`：静的モック画面。
- `apps/gas/dist/Code.js`と`appsscript.json`：GAS形式のモック入口。
- `packages/domain`：分類出力スキーマ、確認待ち判定、受信予約の判断、JST日/月境界。
- `packages/test-fixtures`：架空人物とexample.comのみのサンプル。

GASの`runWorker()`は`ready=false`と`PRODUCTION_ADAPTERS_NOT_IMPLEMENTED`を返す。処理成功や本番稼働を表すものではない。トリガー作成・clasp push・デプロイは自動実行しない。

## まだ実装していない範囲

Googleログイン、Firestore接続・Rules、原子的な受信枠予約、Gmail同期、実AI、返信送信、永続化、通知・月次集計、管理者の停止解除は次段階。`pnpm test:rules`はまだ定義しない。Emulator試験や同時実行の合格を、純粋関数テストの合格で代用しない。

受信上限関数はsnapshotから判断を返すだけで、カウンタを保存しない。呼出し側は将来Firestoreトランザクション内で最新snapshotを読み、予約と件数・停止状態を原子的に適用する必要がある。分類の`needsReview=false`も自動送信許可ではなく、他の安全条件の検証が別途必要。

このブランチは`feature/development-workflow`の変更に依存する。mainへのマージは未実施。

## 参照

[Nuxt導入](https://nuxt.com/docs/4.x/getting-started/installation)、[Nuxt UI導入](https://ui.nuxt.com/docs/getting-started/installation/nuxt)、[pnpm 11移行](https://pnpm.io/blog/releases/11.0)、[GitHub checkout](https://github.com/actions/checkout)、[GitHub setup-node](https://github.com/actions/setup-node)。
