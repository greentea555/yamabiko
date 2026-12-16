# Git・GitHubの開発運用

プロジェクト名は`yamabiko`。接続先は[greentea555/yamabiko](https://github.com/greentea555/yamabiko)、公開リポジトリとして扱う。アプリの公開・本番デプロイとソースコードの公開は別の操作。

## ブランチ

`main`を統合先とし、機能・修正ごとに`feature/<目的>`を作る。例：`feature/project-foundation`、`feature/inbound-safety-controls`。修正や文書を含め、レビュー可能な一つの目的に範囲を絞る。

実装開始前に`git status`、現在ブランチ、remote、既存差分を確認する。未コミットの他作業を新しい機能へ混ぜない。既存の作業ブランチで同じ目的を進めている場合は、そのブランチを継続する。

通常は最新の`main`から分岐する。取得は`git fetch origin`、mainの更新は作業ツリーと分岐状態を確認したうえでfast-forwardのみを使う。履歴が分岐しているときにresetや強制pushで合わせない。

```sh
git switch main
git merge --ff-only origin/main
git switch -c feature/project-foundation
```

この例は現在の作業を保存し、`origin/main`を取得した後に実行する。前のfeatureが未統合で、その変更に依存する場合は、無断でmainへ取り込まず依存関係を明示する。

## 実装から統合まで

1. featureブランチで目的を絞って実装する。関連仕様・試験も同じ変更に含める。
2. 対象に応じて型検査、lint、テスト、ビルドを実行する。現時点で存在しないコマンドを実行済みとしない。
3. `git diff --check`と差分を確認し、追加するファイルを明示してstageする。機密情報・実メール・不要な生成物がないことを確認する。
4. コミットは目的単位にする。例：`feat: add inbound processing limits`、`docs: define feature branch workflow`。
5. GitHubへのpushとPR作成が依頼された範囲で、featureをpushしmain向けのPRを作る。PRには変更後の動作、検証、運用への影響を書く。
6. レビュー・チェックを経て、マージが許可された時点でmainへ統合する。マージ・force push・リモートブランチ削除を暗黙に実行しない。

各ローカルの編集やブランチ作成に、繰り返し確認を求める運用にはしない。GitHubへの公開操作は会話で与えられた許可範囲に従う。継続的なpush・PR作成が許可された場合は、以後同じ範囲で確認を繰り返さない。

## 公開リポジトリに含めるもの

ソース、共有設定、Rules、indexes、lockfile、仕様書、架空データによるfixture、秘密のない設定例を含める。公開予定の団体連絡先と、担当者・問い合わせ者の個人情報を区別する。

`.gitignore`で依存・生成物、`.env`、clasp認証・環境別設定、秘密鍵、ローカルの原本データ・バックアップを除外する。安全な`.env.example`、`.clasp.example.json`は追跡可能にする。実メールのエクスポートや手動バックアップは`local-data/`、`backups/`等の除外先に置く。

`.gitignore`は既に追跡されたファイルの秘密を消す機能でも、すべての機密ファイル名を検出する機能でもない。送信前に差分を確認する。万一秘密をコミットしたら公開を止め、該当認証情報の無効化・再発行と履歴対応を検討する。本文をログやPRへ再掲しない。

ライセンスは未選定。公開であることだけを根拠にMIT等を付与しない。

## 統合状況

2026-12-16時点で、PR #1（Gmail読み取りワーカー・セットアップ）とPR #2（問い合わせ履歴の読み取り画面）がmainへ統合済みです。mainを作業ブランチとして使わず、以後も目的別のfeatureブランチからPRを作成します。GitHubのbranch protectionは未設定・未検証で、本書だけで強制されるものではありません。push・PRで品質チェックを実行しますが、自動マージ・デプロイはしません。
