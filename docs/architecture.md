# 構成・認証設計

## 1. 構成

Firebase HostingにNuxt 4の静的SPAを配置する。Firebase AuthenticationでGoogleログインし、Firestoreを読み書きする。GASはWebアプリ公開せず、山の会アカウントが作成した時間主導トリガーで実行する。

現行案は1つの標準Google CloudプロジェクトにFirebase・GAS連携・有料Geminiをまとめる。請求先を登録したFirebaseはBlazeとなる。インフラ固定費を持たず無料枠を使うが、Sparkのように超過課金不可となる構成ではない。[料金プラン](https://firebase.google.com/docs/projects/billing/firebase-pricing-plans)

```mermaid
flowchart TD
  People[担当者の個人Googleアカウント]
  subgraph Project[Google Cloudプロジェクト / Firebase Blaze]
    UI[Hosting / Nuxt静的SPA]
    Auth[Firebase Authentication]
    Rules[Firestore Security Rules]
    DB[(Firestore / データ・キュー・予算・監査)]
    Worker[GAS / 非公開 / 5分間隔]
    AI[Gemini有料推論]
  end
  Gmail[山の会Gmail]
  Sender[問い合わせ者]
  People --> UI
  UI --> Auth
  UI -->|ID token| Rules
  Rules --> DB
  Worker <-->|OAuth token + IAM| DB
  Worker <-->|山の会アカウントで実行| Gmail
  Worker -->|予算予約後に呼出し| AI
  Gmail <--> Sender
```

Nuxtは`ssr: false`の静的出力。Nitroサーバー、Firebase App Hosting、Cloud Functions、Cloud Run、公開GAS送信APIを初期構成に加えない。標準Hostingドメインを使う。FirestoreはNative mode / Standard edition、東京リージョンを候補とし、作成前に利用可能性を確認する。AIのGlobalエンドポイントを国内限定処理と説明しない。

## 2. 認証の境界

### ブラウザ → Firestore

- 認証済みであることに加え、Google provider、email_verified、許可リストのactive、boundUid、roleをRulesで検証する。
- 許可リストは検証済みメールと初回紐付けUIDを対応させる。未登録者が業務データを読める初回登録期間を作らない。
- ロール変更・無効化は許可文書を参照して以降のアクセスに反映する。古いcustom claimだけに依存しない。
- 無効化時は画面のデータを消し、オフライン永続キャッシュを有効化しない。既に閲覧・保存したデータは回収できない。

| データ / 操作 | 管理者 | 担当者 | 閲覧者 |
|---|---|---|---|
| 問い合わせ・メール・レポート読取 | 可 | 可 | 可 |
| 担当・カテゴリ・状態変更、内部メモ追加 | 可 | 可 | 不可 |
| 自分の下書き、手動返信依頼、文案依頼 | 可 | 可 | 不可 |
| テンプレート、設定、ユーザー管理 | 可 | 不可 | 不可 |
| 停止解除依頼、上限変更 | 可 | 不可 | 不可 |
| 受信枠、送信結果、AI結果、同期進捗の直接更新 | 不可 | 不可 | 不可 |
| 監査の更新・削除 | 不可 | 不可 | 不可 |

Rulesは型、サイズ、許容フィールド、変更差分、列挙値、server timestamp、本人UIDを検証する。最後の管理者を無効化する更新を防ぐため、管理者数管理文書と許可更新を原子的に更新する。初期管理者だけは信頼されたセットアップ操作で登録する。

一般担当者が他人の個人メール・許可リスト全件を読む必要はない。画面用の担当者名簿を分離し、表示名とUIDだけを公開する。通知先設定は管理者限定。

業務更新と監査を同一トランザクションで行い、Rulesの`getAfter()`で対象更新と監査の対応を双方から検証する。監査イベントの単独捏造も拒否する。[Rules条件](https://firebase.google.com/docs/firestore/security/rules-conditions)

### GAS → Google API

GASは山の会アカウントの`ScriptApp.getOAuthToken()`を利用し、Firestore RESTはIAM経由で実行する。Gemini分類は同じトークンでVertex AI `generateContent`を呼び出す。Vertex AI APIを有効化し、実行者へ`aiplatform.endpoints.predict`を含む`roles/aiplatform.user`を付与する。manifestの`cloud-platform` scope追加後はGAS実行者の再認可が必要。一般担当者へIAM・GAS編集権限は与えない。

IAMアクセスはブラウザのRulesとは別の権限経路であるため、GAS側で依頼者の現在の権限・bodyサイズ・元スレッド・宛先・予算を再検証する。トランザクションのコールバックにGmail送信やAI呼出しを入れない。

実行時にGmail profileのメールアドレスと団体設定を照合し、不一致なら送信停止。メールアドレス設定変更だけで別の送信元を使える仕様にしない。インストール型トリガーは作成者の権限で実行されるため、山の会アカウント本人が作成する。[GASトリガー](https://developers.google.com/apps-script/guides/triggers/installable)

OAuth scopesとIAM rolesはPoCで最小構成を確認し固定する。Gmailはreadonlyとsend（自動返信、既定無効）、Firestoreはdatastore、Geminiはcloud-platform、HTTP呼出しはexternal_requestを使う。GAS Script Propertiesの`GEMINI_ENABLED`は初期falseで、モデルID・locationも同じ場所で設定する。秘密鍵やrefresh tokenをフロントやGitへ保存しない。API設定やDRY_RUNなどの運用設定はGAS Script Properties、一般の業務設定はFirestoreに分離する。

Gmailを認可するのは山の会本人のみ。Firebaseログイン利用者全員にGmail scopeを要求しない。OAuth Testing状態のトークン有効期限、Personal mode等の適用は実プロジェクトで検証する。未検証のまま「審査不要・認証は永久」と記載しない。[OAuth制約](https://developers.google.com/identity/protocols/oauth2)

## 3. 公開設定と秘密

Firebase Web API key、projectId、authDomain等は公開識別子としてブラウザに含める。Firebase用APIに制限し、Firestore Rulesでデータを保護する。Gemini用の秘密キー、Google OAuth token、サービスアカウント秘密鍵は含めない。[Firebase API key](https://firebase.google.com/docs/projects/api-keys)

メールはtext/plainとして扱い、HTMLしかない場合も安全にテキスト化する。外部画像、スクリプト、メール中のURLへの自動アクセスをしない。AIにはツール使用権限を与えない。氏名・本文・宛先・tokenを一般ログへ書かない。

監査の改変防止はアプリ利用者に対して保証する。Cloud OwnerやGASコード編集者に対する改ざん不能性は初期構成の保証範囲外。アクセス権を持つ技術管理者は最小人数とする。

## 4. PoCの合格条件

実際のプロジェクトで次を確認してから、本番接続可能と判断する。

1. 山の会アカウントのGAS OAuth tokenでFirestore RESTの読取・書込・トランザクションを実行できる。権限不足時に拒否される。
2. ブラウザでは未登録・閲覧者・失効済み利用者の禁止操作が拒否される。
3. GeminiモデルID・ロケーション・構造化出力・請求対象が正しい。
4. 管理下テスト宛先への送信でFrom、Reply-To、Sent、threadId、Message-ID照合を確認できる。実送信は明示的に有効化した試験のみ。
5. OAuthが時間主導トリガーで継続動作する。認証失効の検出・再認可手順を確認できる。
6. 受信上限、停止、日跨ぎ、再開、送信結果不明のモック試験が合格する。

PoC不成立時は原因を記録して構成を再評価する。認証不要の公開送信APIや秘密鍵の埋め込みで回避しない。
