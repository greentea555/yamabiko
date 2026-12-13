# コーディング規約

この文書は開発規約。現在のバージョン・実行可能なコマンド・未実装範囲は[ローカル開発](local-development.md)を参照する。

## 1. 構成と責務

```text
apps/web/                 Nuxt 4 SPA・画面・Firebaseクライアント
apps/gas/                 トリガー・Gmail/Firestore/Geminiアダプター
packages/domain/          業務ルール・状態遷移・共有スキーマ・集計
packages/firestore/       受信枠の永続化・RESTトランザクション（ワーカー用）
packages/test-fixtures/   架空のメール・障害シナリオ・fake clock
firebase/                Rules・indexes・Hosting設定
docs/                    仕様・設計・運用
skills/yamabiko-development/  開発エージェント用スキル
```

依存方向はweb/gas → domain。domainからVue、Firebase SDK、GAS、ネットワーク、環境変数、実時計へ依存させない。Gmail、AI、DB、Clock、送信をインターフェースで分離し、本番とモックを差し替える。UIに自動返信判定・権限判定の唯一の実装を置かない。

## 2. TypeScript・命名・整形

- `strict: true`、`noUncheckedIndexedAccess: true`、`exactOptionalPropertyTypes: true`を基本とする。
- 外部入力は`unknown`で受け、実行時スキーマを通す。型アサーションだけで信用しない。`any`、非nullアサーション、`@ts-ignore`は原則使わず、必要なアダプター箇所は理由とテストを付ける。
- 状態はdiscriminated unionまたは列挙した文字列型にし、遷移を網羅チェックする。カテゴリ・対応状態・停止状態を同じenumに混ぜない。
- 値・関数はcamelCase、型・VueコンポーネントはPascalCase、設定定数はUPPER_SNAKE_CASE。通常のTSファイル名はkebab-case、composableは`useXxx.ts`、Vueコンポーネントは`Xxx.vue`。
- UTF-8、LF、スペース2、シングルクォート、セミコロンなし、末尾カンマありをPrettierで統一する。HTML/Vue属性は整形ツールに従う。手整形だけを目的とした無関係ファイルの変更を避ける。
- 関数名は`reserveInboundSlot`、`evaluateAutoReply`等、実行することが分かる名前にする。汎用的な`utils`へ業務ルールを集めない。
- ユーザー向け文言・文書・判断理由のコメントは日本語、識別子・エラーコードは英語。コメントは処理の言い換えより制約・理由を書く。
- 金額は整数の小数単位等で扱い、予算比較に浮動小数の丸め誤差を持ち込まない。単位（円、USD、token、bytes、ms）を型または名前で区別する。

ESLint・Prettier・TypeScriptのバージョンと設定をリポジトリで固定する。無意味な警告抑制、未使用コード、仮の成功応答を残さない。

## 3. Vue / Nuxt / UI

Vue 3 Composition API、`<script setup lang="ts">`、Nuxt UIを用いる。画面は表示と入力に集中し、composableは通信・画面状態の調停を行う。純粋な業務ルールはdomainに置く。

propsとemitを型定義し、propsを直接変更しない。保存中・失敗・空・停止・権限なしを区別する。連打防止はUIでも行うが、二重処理防止はDB側でも保証する。メール等の外部入力に`v-html`を使わない。

本文はテキスト表示、内部メモと返信欄を明確に分離する。ボタンにはラベルを付け、キーボード・フォーカス・拡大表示に対応する。色だけに意味を持たせない。本文や個人情報をlocalStorageへ保存せず、下書きは認可されたFirestore文書に保存する。

外向け送信にはプレビューと明示的な送信確認を必須とする。再読み込み・画面遷移・AI生成完了・確認待ち解除で勝手に送信しない。

## 4. GAS / 外部API

GASランタイム向けにバンドルし、Node専用API、ファイルシステム、ブラウザDOMを本番ワーカーに混ぜない。GASの入口を少数の明示的なグローバル関数に限定する。例：`runWorker`、`installTriggers`。具体的な公開名は実装時に固定する。

入口で実行者、設定、DRY_RUN、制御状態を確認する。外部呼出し前に予算を原子的に予約する。`while (true)`、全ページを無条件取得するループ、無期限再試行、長時間sleepを使用しない。各ループに件数・経過時間・ページ数の上限を持たせる。

GAS実行時間を使い切る前に進捗を保存して終了する。ScriptLockは`finally`で解放し、取得できないときは短く終了する。DBトランザクション内にAI・送信・非冪等な処理を置かない。

メールヘッダーはMIMEのルールに従い構築し、宛先や件名へのCR/LF混入を拒否する。本文の改行は通常の本文として扱う。アドレスのパースを単純な文字列分割だけで実装しない。

## 5. 日時・入力・設定

業務処理ではClockを注入する。`new Date()`や`Date.now()`は時計アダプターに閉じ込め、JSTのdayKey/monthKeyを共有関数で作る。月末を「30日前」で計算しない。範囲は開始含む・終了含まない。

設定は起動時と更新時に検証する。団体情報・モデル・処理上限・署名をソースに散在させない。未知の設定版や不正値は外部送信を止め、0・無制限・空の宛先にフォールバックしない。30通の既定値は一箇所に定義する。

署名・テンプレートは許可変数だけ置換する。未解決変数や「管理者が記入」が残るものを自動返信に使わない。実在する会費や参加条件の推測値をfixtureにも混ぜない。

## 6. エラー・ログ

エラーは安定したコード、利用者向け文言、再試行可否、内部の最小コンテキストを分離する。例：`INBOUND_LIMIT_EXCEEDED`、`AI_LOW_CONFIDENCE`、`SEND_OUTCOME_UNKNOWN`。AIの曖昧さをネットワーク例外と同じ扱いにしない。

例外を握りつぶして成功にしない。429・一時障害も有限の再試行のみ。送信結果不明は一般的なHTTPリトライに流さない。UIには再送・再開の影響が分かる文言を出す。

通常ログに本文、氏名、メールアドレス、token、AIへの完全な入力・出力を出さない。ログはjobId、attemptId、処理種別、時間、件数、エラーコードを中心にする。監査とデバッグログを分離し、監査は業務更新と整合させる。

## 7. テスト・依存関係・Git

プロジェクト名は`yamabiko`。公開GitHubリポジトリで、機能ごとのfeatureブランチを用いる。[Git・GitHub運用](git-workflow.md)に従い、mainへ直接実装しない。

重要な境界は[受入基準](testing.md)を満たすテストを作る。実装の内部構造や文書の文言をなぞるだけのテストは作らない。実メール・実AIを自動テストの標準にしない。

pnpmのみをパッケージ管理に使い、lockfileをコミットする。Node/pnpmの採用バージョンは実装開始時に動作確認して固定する。既存環境のバージョンを検証なく互換性保証としない。

依存追加は目的、GASでの互換性、保守性、サイズ、ライセンスを確認する。新しいクラウドサービスを増やすときは構成・料金・運用文書も更新する。自動でメジャーアップデートを適用しない。

コミットは目的単位。`feat:`、`fix:`、`docs:`、`test:`、`refactor:`等を目安に簡潔な説明を付ける。PRには変更後の動作、関連要件ID、検証結果、運用への影響を記載する。未実行のテストを実行済みと書かない。依頼されていないpush・公開・本番変更を行わない。

秘密情報、`.env`、clasp認証情報、実メールfixture、生成物をコミットしない。`.env.example`には変数名と安全な例だけを書く。既存のユーザー変更を上書き・巻き戻ししない。

## 8. 実装時に用意する品質コマンド

| コマンド | 目的 |
|---|---|
| `pnpm lint` / `pnpm format:check` | lint・整形確認 |
| `pnpm typecheck` | web / gas / domainの型検査 |
| `pnpm test` | モックによる業務テスト |
| `pnpm test:rules` | Firestore Emulatorで認可・原子的更新テスト |
| `pnpm test:e2e` | モック環境の主要画面操作 |
| `pnpm build` | 静的web出力とGASバンドル |

基盤で実装済みのコマンドはpackage.jsonとREADMEに記載する。未作成のRules試験や本番接続試験を実行済みと案内しない。
